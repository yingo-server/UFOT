// Package pushsvc implements the server half of mobile system push (Web Push
// / VAPID, RFC 8291 + RFC 8188).
//
// A browser client already speaks this
// contract:
//
//	POST /api/push/subscribe
//	  Cookie: access_token=...          (same auth contract as authsvc/media)
//	  body:   {"subscription": PushSubscriptionJSON}
//	  → 204  subscription registered
//	  → 401/400/500  fail-closed on the client (it only logs, never retries)
//
// The service keeps registered subscriptions in memory (map[uid][]Subscription
// behind a mutex) — no DB, no schema change: push state is best-effort and
// losing it on restart only means the browser re-subscribes.
//
// Fail-closed rules (server side):
//   - every handler is total: no panic escapes, malformed input is a 400;
//   - a push delivery failure never breaks the caller's flow: it is logged
//     and the dead subscription is dropped;
//   - without VAPID_PRIVATE_KEY / VAPID_SUBJECT the Sender degrades to a
//     no-op (subscriptions are still registered).
package pushsvc

import (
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
}

// Service is the push HTTP handler + subscription store.
type Service struct {
	deps Deps

	mu   sync.Mutex
	subs map[int64][]Subscription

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
		notifyCh: make(chan notifyTask, notifyQueueCap),
	}, nil
}

// Routes mounts on the shared user mux: `mux.Handle("/api/push/", svc.Routes())`.
func (s *Service) Routes() http.Handler {
	m := http.NewServeMux()
	m.HandleFunc("POST /api/push/subscribe", s.handleSubscribe)
	m.HandleFunc("POST /api/push/test", s.handleTest)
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
	if err := s.Add(id.UserID, sub); err != nil {
		s.deps.Logger.Error("push subscribe store failed", "err", err.Error())
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "internal error", "code": "INTERNAL"})
		return
	}
	s.deps.Logger.Info("push subscription registered", "uid", id.UserID)
	w.WriteHeader(http.StatusNoContent)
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
	n := s.Notify(id.UserID, payload)
	writeJSON(w, http.StatusOK, map[string]any{"sent": n})
}

// Add registers (or refreshes) one subscription for a user. It is
// idempotent: re-subscribing with the same endpoint replaces the stored entry
// instead of duplicating it.
func (s *Service) Add(uid int64, sub Subscription) error {
	if uid <= 0 {
		return errors.New("pushsvc: invalid uid")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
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

// Clear drops every subscription of a user (logout / device revoke).
func (s *Service) Clear(uid int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.subs, uid)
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
func (s *Service) remove(uid int64, endpoint string) {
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

// writeJSON mirrors the mediasvc response helper.
func writeJSON(w http.ResponseWriter, status int, v any) {
	body, err := json.Marshal(v)
	if err != nil {
		body = []byte(`{"error":"internal error","code":"INTERNAL"}`)
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_, _ = w.Write(body)
}
