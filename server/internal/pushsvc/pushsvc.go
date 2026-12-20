// Package pushsvc implements the server half of mobile system push (Web Push
// / VAPID, RFC 8291 + RFC 8188).
//
// A browser client already speaks this
// contract:
//
//	POST /api/push/subscribe
//	  Cookie: access_token=...          (same auth contract as authsvc/media)
//	  body:   {"subscription": PushSubscriptionJSON}
//	  → 204  subscription registered (persisted)
//	  → 401/400/500  fail-closed on the client (it only logs, never retries)
//
//	POST /api/push/unsubscribe
//	  Cookie: access_token=...
//	  body:   {"subscription": PushSubscriptionJSON}
//	  → 204  subscription removed (persisted)
//
//	GET /api/push/status
//	  Cookie: access_token=...
//	  → 200  {"vapid_configured":bool,"subscribed":bool}
//
// The service keeps registered subscriptions in memory (map[uid][]Subscription
// behind a mutex) AND persists them into the hot DB (table
// sys_push_subscriptions, see store.go + the hot/sys migration tree).
// Persistence exists because an in-memory-only registry silently loses every
// subscription on restart: the browser believes it is subscribed (the
// subscribe endpoint answered 204) while the server forgot every endpoint —
// and nothing ever re-subscribes it.
//
// Fail-closed rules (server side):
//   - every handler is total: no panic escapes, malformed input is a 400;
//   - a push delivery failure never breaks the caller's flow: it is logged
//     and the dead subscription is dropped;
//   - without VAPID_PRIVATE_KEY / VAPID_SUBJECT the Sender degrades to a
//     no-op (subscriptions are still registered). GET /api/push/status
//     reports vapid_configured=false so the client can tell "push is on"
//     from "push is a no-op".
package pushsvc

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/yingo-server/UFOT/server/internal/pkg/httputil"
	"github.com/yingo-server/UFOT/server/internal/pkg/log"
	"github.com/yingo-server/UFOT/server/internal/user/core/authn"
)

// Subscription is one registered push subscription (PushSubscriptionJSON).
type Subscription struct {
	// Endpoint is the browser push service URL (https only).
	Endpoint string
	// P256DH is the base64url encoded uncompressed P-256 public key (65 bytes).
	P256DH string
	// Auth is the base64url encoded auth secret (16 bytes).
	Auth string
}

// TokenVerifier is the access-token check surface (satisfied by
// *authn.Verifier; an interface so tests can fake it).
type TokenVerifier interface {
	Verify(token string) (*authn.Identity, error)
}

// Sender delivers a payload to one subscription. Injected so the service can
// be tested without touching the network.
type Sender interface {
	Send(sub Subscription, payload []byte) error
}

// Deps is the injected dependency set.
type Deps struct {
	Verifier TokenVerifier
	// Sender is optional: nil means "no VAPID configured" → no-op delivery.
	Sender Sender
	Logger *log.Logger
	// Now is overridable in tests.
	Now func() time.Time
	// Store persists subscriptions into the hot DB. Nil means "in-memory
	// only" (degraded: subscriptions are lost on restart). The assembly
	// always injects the real store.
	Store SubscriptionStore
}

// Service is the push HTTP handler + subscription store.
type Service struct {
	deps Deps

	mu   sync.Mutex
	subs map[int64][]Subscription

	// store 是落库门面（nil = 仅内存，降级模式）。
	store SubscriptionStore

	// 异步通知队列（worker pool）：消息投递热路径上不能被慢 push 服务
	// 阻塞——Notify 逐个订阅串行发 HTTP，慢服务会拖住整条投递链路。
	notifyOnce sync.Once
	notifyCh   chan notifyTask
}

// notifyTask 一次异步通知请求。
type notifyTask struct {
	uid     int64
	payload []byte
}

// notifyQueueCap 是异步通知队列容量（满即丢弃并计数，绝不阻塞热路径）。
const notifyQueueCap = 1024

// notifyWorkers 是异步通知 worker 数量。
const notifyWorkers = 4

// New validates deps and returns the service.
func New(d Deps) (*Service, error) {
	if d.Verifier == nil {
		return nil, errors.New("pushsvc: verifier is required")
	}
	if d.Logger == nil {
		d.Logger = log.For("pushsvc")
	}
	if d.Now == nil {
		d.Now = time.Now
	}
	if d.Sender == nil {
		d.Sender = NewNoopSender(d.Logger)
	}
	return &Service{
		deps:     d,
		subs:     map[int64][]Subscription{},
		store:    d.Store,
		notifyCh: make(chan notifyTask, notifyQueueCap),
	}, nil
}

// Routes mounts on the shared user mux: `mux.Handle("/api/push/", svc.Routes())`.
func (s *Service) Routes() http.Handler {
	m := http.NewServeMux()
	m.HandleFunc("POST /api/push/subscribe", s.handleSubscribe)
	m.HandleFunc("POST /api/push/unsubscribe", s.handleUnsubscribe)
	m.HandleFunc("POST /api/push/test", s.handleTest)
	m.HandleFunc("GET /api/push/status", s.handleStatus)
	return m
}

// authenticate shares the mediasvc/authsvc contract: access_token HttpOnly
// cookie only (never the URL — security-spec §2.3).
func (s *Service) authenticate(r *http.Request) (*authn.Identity, bool) {
	c, err := r.Cookie("access_token")
	if err != nil || c.Value == "" {
		return nil, false
	}
	id, err := s.deps.Verifier.Verify(c.Value)
	if err != nil || id == nil || id.UserID <= 0 {
		return nil, false
	}
	return id, true
}

// subscribeBody is the wire shape the client posts.
type subscribeBody struct {
	Subscription struct {
		Endpoint string `json:"endpoint"`
		Keys     struct {
			P256DH string `json:"p256dh"`
			Auth   string `json:"auth"`
		} `json:"keys"`
	} `json:"subscription"`
}

// maxSubscribeBody caps the request body (a subscription is ~300 bytes).
const maxSubscribeBody = 8 << 10

// @authz: checked — the subscription is bound to the cookie uid.
func (s *Service) handleSubscribe(w http.ResponseWriter, r *http.Request) {
	defer recoverHandler(w, s.deps.Logger)
	id, ok := s.authenticate(r)
	if !ok {
		s.unauthorized(w)
		return
	}
	var body subscribeBody
	dec := json.NewDecoder(io.LimitReader(r.Body, maxSubscribeBody))
	if err := dec.Decode(&body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid body", "code": "BAD_REQUEST"})
		return
	}
	sub, err := validateSubscription(body.Subscription.Endpoint, body.Subscription.Keys.P256DH, body.Subscription.Keys.Auth)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error(), "code": "BAD_REQUEST"})
		return
	}
	if err := s.Add(r.Context(), id.UserID, sub); err != nil {
		if errors.Is(err, ErrTooManySubscriptions) {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "too many subscriptions", "code": "TOO_MANY_SUBSCRIPTIONS"})
			return
		}
		s.deps.Logger.Error("push subscribe store failed", "err", err.Error())
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "internal error", "code": "INTERNAL"})
		return
	}
	s.deps.Logger.Info("push subscription registered", "uid", id.UserID)
	w.WriteHeader(http.StatusNoContent)
}

// handleUnsubscribe removes one subscription of the caller. The browser
// fires this when the user revokes the push permission (or the SW's
// `pushsubscriptionchange` event fires) — without it the server would keep
// delivering to an endpoint the browser no longer owns.
//
// @authz: checked — the subscription is bound to the cookie uid.
func (s *Service) handleUnsubscribe(w http.ResponseWriter, r *http.Request) {
	defer recoverHandler(w, s.deps.Logger)
	id, ok := s.authenticate(r)
	if !ok {
		s.unauthorized(w)
		return
	}
	var body subscribeBody
	dec := json.NewDecoder(io.LimitReader(r.Body, maxSubscribeBody))
	if err := dec.Decode(&body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid body", "code": "BAD_REQUEST"})
		return
	}
	endpoint := strings.TrimSpace(body.Subscription.Endpoint)
	if endpoint == "" || len(endpoint) > 2048 {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "missing endpoint", "code": "BAD_REQUEST"})
		return
	}
	if err := s.Unsubscribe(r.Context(), id.UserID, endpoint); err != nil {
		s.deps.Logger.Error("push unsubscribe store failed", "err", err.Error())
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "internal error", "code": "INTERNAL"})
		return
	}
	s.deps.Logger.Info("push subscription removed", "uid", id.UserID)
	w.WriteHeader(http.StatusNoContent)
}

// handleStatus reports whether push can actually deliver plus whether the
// caller has a live subscription.
//
// Why it exists (review B-15): SenderFromEnv degrades to a no-op when VAPID
// is not configured, but the subscribe endpoint still answered 204 — the
// user was told "push enabled" while nothing could ever be delivered. This
// endpoint lets the client (and the operator) tell the two apart.
//
// @authz: checked — `subscribed` is the caller's own state.
func (s *Service) handleStatus(w http.ResponseWriter, r *http.Request) {
	defer recoverHandler(w, s.deps.Logger)
	id, ok := s.authenticate(r)
	if !ok {
		s.unauthorized(w)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"vapid_configured": s.VAPIDConfigured(),
		"subscribed":       len(s.Subscriptions(id.UserID)) > 0,
	})
}

// handleTest is the manual trigger entry point: it sends a test payload to
// the caller's own subscriptions. It is the operator/QA surface for the
// "subscribe works but nothing is delivered" case; it never touches other
// users and never affects the message path.
func (s *Service) handleTest(w http.ResponseWriter, r *http.Request) {
	defer recoverHandler(w, s.deps.Logger)
	id, ok := s.authenticate(r)
	if !ok {
		s.unauthorized(w)
		return
	}
	payload := []byte(`{"type":"test","title":"UFOT","body":"push test"}`)
	// 异步扇出：同步 Notify 串行等每个订阅的 HTTP endpoint，挂死端点会让
	// /api/push/test 阻塞数十秒并占满 notify worker。
	s.NotifyAsync(id.UserID, payload)
	writeJSON(w, http.StatusOK, map[string]any{"queued": true})
}

// Add registers (or refreshes) one subscription for a user. It is
// idempotent: re-subscribing with the same endpoint replaces the stored entry
// instead of duplicating it.
//
// The subscription is persisted FIRST: an in-memory-only registration would
// silently vanish on the next restart (review B-14), which is exactly the
// failure this store exists to remove. A store failure is returned to the
// caller (the handler turns it into a 500) — the client then knows the
// subscription did NOT stick, instead of believing in a 204 that the server
// will forget.
// maxSubsPerUser caps stored push endpoints per account so a user cannot
// register unlimited (unresponsive) endpoints and starve notify workers.
const maxSubsPerUser = 10

// ErrTooManySubscriptions is returned when a user exceeds maxSubsPerUser.
var ErrTooManySubscriptions = errors.New("pushsvc: too many subscriptions")

func (s *Service) Add(ctx context.Context, uid int64, sub Subscription) error {
	if uid <= 0 {
		return errors.New("pushsvc: invalid uid")
	}
	s.mu.Lock()
	existing := s.subs[uid]
	replace := false
	for _, x := range existing {
		if x.Endpoint == sub.Endpoint {
			replace = true
			break
		}
	}
	if !replace && len(existing) >= maxSubsPerUser {
		s.mu.Unlock()
		return ErrTooManySubscriptions
	}
	s.mu.Unlock()
	if s.store != nil {
		if err := s.store.Upsert(ctx, uid, sub); err != nil {
			return err
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	// DB Upsert 将 endpoint_hash 唯一行重认领到新 uid；内存索引必须同步清理
	// 其它账号持有的同一 endpoint，否则旧账号仍会向已切号的浏览器推送。
	for other, list := range s.subs {
		if other == uid {
			continue
		}
		kept := list[:0]
		for _, x := range list {
			if x.Endpoint != sub.Endpoint {
				kept = append(kept, x)
			}
		}
		if len(kept) == 0 {
			delete(s.subs, other)
		} else {
			s.subs[other] = kept
		}
	}
	list := s.subs[uid]
	for i := range list {
		if list[i].Endpoint == sub.Endpoint {
			list[i] = sub
			s.subs[uid] = list
			return nil
		}
	}
	s.subs[uid] = append(list, sub)
	return nil
}

// Unsubscribe removes one subscription of a user (browser revoked the
// permission). It is idempotent: removing an unknown endpoint succeeds.
//
// The DB row is removed too — otherwise a revoked endpoint would come back
// from the DB on the next restart.
func (s *Service) Unsubscribe(ctx context.Context, uid int64, endpoint string) error {
	if uid <= 0 {
		return errors.New("pushsvc: invalid uid")
	}
	if s.store != nil {
		if err := s.store.Delete(ctx, uid, endpoint); err != nil {
			return err
		}
	}
	s.remove(uid, endpoint)
	return nil
}

// Clear drops every subscription of a user (logout / device revoke) and
// removes the persisted rows as well.
func (s *Service) Clear(uid int64) {
	if s.store != nil {
		if err := s.store.DeleteAll(context.Background(), uid); err != nil {
			// A failed cleanup must not wedge the caller (logout path): the
			// in-memory state is still cleared, and the stale row is
			// overwritten by the next subscribe of the same endpoint.
			s.deps.Logger.Warn("push subscription cleanup failed", "uid", uid, "err", err.Error())
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.subs, uid)
}

// Restore reloads every persisted subscription into the in-memory index.
//
// Called once at startup: without it a restart silently drops every push
// subscription while the browser still believes it is subscribed (B-14).
//
// A store failure is logged and NOT fatal: the server keeps running with an
// empty subscription set (push is best-effort and must never block startup).
func (s *Service) Restore(ctx context.Context) error {
	if s.store == nil {
		return nil
	}
	stored, err := s.store.List(ctx)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, row := range stored {
		if row.UID <= 0 || row.Endpoint == "" {
			continue
		}
		sub := Subscription{Endpoint: row.Endpoint, P256DH: row.P256DH, Auth: row.Auth}
		list := s.subs[row.UID]
		dup := false
		for i := range list {
			if list[i].Endpoint == sub.Endpoint {
				list[i] = sub
				dup = true
				break
			}
		}
		if !dup {
			list = append(list, sub)
		}
		s.subs[row.UID] = list
	}
	return nil
}

// VAPIDConfigured reports whether the sender can really deliver.
//
// It is false when VAPID_PRIVATE_KEY / VAPID_SUBJECT are missing or invalid
// (the Sender degraded to the no-op sender) — the operator and the client
// need that distinction (review B-15). Senders that do not implement the
// capability are treated as configured (an injected sender delivers).
func (s *Service) VAPIDConfigured() bool {
	type configurable interface{ VAPIDConfigured() bool }
	if c, ok := s.deps.Sender.(configurable); ok {
		return c.VAPIDConfigured()
	}
	return true
}

// Subscriptions returns a copy of a user's registered subscriptions.
func (s *Service) Subscriptions(uid int64) []Subscription {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]Subscription, len(s.subs[uid]))
	copy(out, s.subs[uid])
	return out
}

// Notify delivers a payload to every subscription of a user. It never
// panics and never blocks the caller on a push service outage: failures are
// logged and dead (404/410) subscriptions are dropped.
//
// The returned count is the number of subscriptions the payload was handed
// to; the error is informational only (callers should ignore it — push is
// best-effort by design).
func (s *Service) Notify(uid int64, payload []byte) int {
	subs := s.Subscriptions(uid)
	if len(subs) == 0 {
		return 0
	}
	sent := 0
	for _, sub := range subs {
		err := s.deps.Sender.Send(sub, payload)
		if err == nil {
			sent++
			continue
		}
		s.deps.Logger.Warn("push send failed", "uid", uid, "err", err.Error())
		var se *StatusError
		if errors.As(err, &se) && isGone(se.Status) {
			s.remove(uid, sub.Endpoint)
		}
	}
	return sent
}

// NotifyAsync 把一次通知排入异步 worker pool（非阻塞）。投递失败只记日志。
// 用于消息投递热路径：慢/挂死的 push 服务不得阻塞消息投递。
func (s *Service) NotifyAsync(uid int64, payload []byte) {
	s.startNotifyWorkers()
	select {
	case s.notifyCh <- notifyTask{uid: uid, payload: payload}:
	default:
		s.deps.Logger.Warn("push notify queue full, dropped", "uid", uid)
	}
}

// startNotifyWorkers 惰性启动 worker pool（幂等）。
func (s *Service) startNotifyWorkers() {
	s.notifyOnce.Do(func() {
		for i := 0; i < notifyWorkers; i++ {
			go s.notifyWorker()
		}
	})
}

// notifyWorker 从队列取任务并执行同步投递。
func (s *Service) notifyWorker() {
	for task := range s.notifyCh {
		s.Notify(task.uid, task.payload)
	}
}

// remove drops one endpoint of a user.
//
// A dead subscription (the push service answered 404/410) must also leave
// the DB: otherwise it would come back from the store on the next restart
// and be tried again forever.
func (s *Service) remove(uid int64, endpoint string) {
	if s.store != nil {
		if err := s.store.Delete(context.Background(), uid, endpoint); err != nil {
			s.deps.Logger.Warn("push dead subscription cleanup failed", "uid", uid, "err", err.Error())
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	list := s.subs[uid]
	out := list[:0]
	for _, sub := range list {
		if sub.Endpoint == endpoint {
			continue
		}
		out = append(out, sub)
	}
	if len(out) == 0 {
		delete(s.subs, uid)
		return
	}
	s.subs[uid] = out
}

// isGone reports whether a push service status means "subscription is dead".
func isGone(status int) bool {
	switch status {
	case http.StatusNotFound, http.StatusGone:
		return true
	default:
		return false
	}
}

func (s *Service) unauthorized(w http.ResponseWriter) {
	writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized", "code": "UNAUTHORIZED"})
}

// validateSubscription checks the browser-supplied subscription. Everything
// that is not usable is a 400 — a broken subscription must never be stored.
func validateSubscription(endpoint, p256dh, auth string) (Subscription, error) {
	endpoint = strings.TrimSpace(endpoint)
	p256dh = strings.TrimSpace(p256dh)
	auth = strings.TrimSpace(auth)
	if endpoint == "" {
		return Subscription{}, errors.New("missing endpoint")
	}
	if len(endpoint) > 2048 {
		return Subscription{}, errors.New("endpoint too long")
	}
	u, err := url.Parse(endpoint)
	if err != nil || u.Host == "" {
		return Subscription{}, errors.New("invalid endpoint")
	}
	if u.Scheme != "https" {
		return Subscription{}, errors.New("endpoint must be https")
	}
	// SSRF 防线（校验 1/2，字面量层）：Web Push endpoint 由用户提供，绝不
	// 能指向内网/环回/元数据服务。字面 IP 直接判定；域名端点的 DNS 解析
	// 结果在发送时由 transport 的 DialContext 逐 IP 再校验（校验 2/2，防
	// DNS rebinding）——两道校验都看 isPublicIP。
	host := u.Hostname()
	if host == "" || strings.EqualFold(host, "localhost") {
		return Subscription{}, errors.New("endpoint host not allowed")
	}
	if ip := net.ParseIP(host); ip != nil {
		if !isPublicIP(ip) {
			return Subscription{}, errors.New("endpoint IP not allowed")
		}
	} else if strings.HasSuffix(strings.ToLower(host), ".localhost") {
		return Subscription{}, errors.New("endpoint host not allowed")
	}
	if p256dh == "" || auth == "" {
		return Subscription{}, errors.New("missing keys")
	}
	if len(p256dh) > 512 || len(auth) > 256 {
		return Subscription{}, errors.New("keys too long")
	}
	raw, err := decodeB64URL(p256dh)
	if err != nil {
		return Subscription{}, errors.New("invalid p256dh")
	}
	if len(raw) != 65 || raw[0] != 0x04 {
		return Subscription{}, errors.New("invalid p256dh")
	}
	sec, err := decodeB64URL(auth)
	if err != nil {
		return Subscription{}, errors.New("invalid auth")
	}
	if len(sec) != 16 {
		return Subscription{}, errors.New("invalid auth")
	}
	return Subscription{Endpoint: endpoint, P256DH: p256dh, Auth: auth}, nil
}

// isPublicIP 判定向公网推送端点的目标 IP 是否可安全连接。
// 拒绝 loopback / 私有段 / link-local（含 169.254.169.254 云元数据）/ IPv6 ULA
// 与 unspecified，另显式拒绝 Go net 标准库不覆盖的保留/共享段：
//   - 100.64.0.0/10   CGNAT（运营商级 NAT，非公网）
//   - 192.0.0.0/24    IETF 协议分配（非公网）
//   - 198.18.0.0/15   基准测试保留（RFC 2544）
//   - 240.0.0.0/4     保留（含 255.255.255.255 广播）
//
// 避免用户通过订阅接口把服务端变成内网 SSRF 跳板。
func isPublicIP(ip net.IP) bool {
	if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() ||
		ip.IsLinkLocalMulticast() || ip.IsUnspecified() || ip.IsMulticast() {
		return false
	}
	if v4 := ip.To4(); v4 != nil {
		for _, c := range reservedCIDRs {
			if c.Contains(v4) {
				return false
			}
		}
		return true
	}
	// IPv6：仅全局单播（2000::/3）可连；ULA fc00::/7 由 IsPrivate 覆盖，
	// 此处兜底拒绝其余一切（含 6to4/mapped 包装形式之外的保留段）。
	return ip.IsGlobalUnicast() && isPublicV6(ip)
}

// reservedCIDRs 是 IsPrivate/IsLoopback 不覆盖但同样非公网的 IPv4 段。
var reservedCIDRs = func() []*net.IPNet {
	specs := []string{"100.64.0.0/10", "192.0.0.0/24", "198.18.0.0/15", "240.0.0.0/4"}
	out := make([]*net.IPNet, 0, len(specs))
	for _, s := range specs {
		_, n, err := net.ParseCIDR(s)
		if err != nil {
			panic(err) // 编译期常量，不可达
		}
		out = append(out, n)
	}
	return out
}()

// isPublicV6 只放行全局单播 2000::/3（GUA）；其馀（保留、文档、Teredo
// 之外的一切非常规段）视为不可连。
func isPublicV6(ip net.IP) bool {
	if ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsPrivate() {
		return false
	}
	// 2000::/3：首字节 0x20-0x3f。
	b := ip.To16()
	if b == nil || len(b) != 16 {
		return false
	}
	return b[0] >= 0x20 && b[0] <= 0x3f
}

// decodeB64URL decodes base64url with or without padding.
func decodeB64URL(s string) ([]byte, error) {
	if b, err := base64.RawURLEncoding.DecodeString(s); err == nil {
		return b, nil
	}
	return base64.URLEncoding.DecodeString(s)
}

// recoverHandler turns a panic into a 500 instead of killing the request
// goroutine (fail-closed: a broken push must never take the server down).
func recoverHandler(w http.ResponseWriter, lg *log.Logger) {
	if rec := recover(); rec != nil {
		if lg != nil {
			lg.Error("push handler panic recovered", "err", fmt.Sprint(rec))
		}
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "internal error", "code": "INTERNAL"})
	}
}

// writeJSON mirrors the mediasvc response helper (both delegate to httputil).
func writeJSON(w http.ResponseWriter, status int, v any) {
	httputil.WriteJSON(w, status, v)
}
