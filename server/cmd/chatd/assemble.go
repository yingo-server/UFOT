package main

// assemble.go: the embedded assembly. The great majority of this file is
// wiring — construct, attach, inject. A small number of integration rules
// (dual-delivery protection, policy→limiter convergence, push notify hook)
// necessarily live at the assembly boundary; none of them branch on message
// payload semantics — that stays in the component layers.
//
// Layer graph (docs/architecture.md, embedded form):
//
//	HTTP/WS :listen ──► usergw(acceptor→router→forwarder) ──► userPeer ┐
//	     └─ /api/auth/* ──► authsvc (same port)                        │
//	                                                                   ▼
//	                       embedded.Bridge (fan-in ⇄ SendTo fan-out) ──┐
//	                                                                   │
//	                     dataPeer ◄── pipe.Run ◄───────────────────────┘
//	                          └──► SQLite (hot DB, WAL)
//	admin :admin_listen ──► AdminAPI(/admin/inject) + /api/admin/* REST
//
// and on SIGTERM: usergw.Drain → pipe.Drain → pipeline.Drain → close.

import (
	"context"
	"crypto/ed25519"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/yingo-server/UFOT/server/internal/admin"
	adminstore "github.com/yingo-server/UFOT/server/internal/admin/store"
	"github.com/yingo-server/UFOT/server/internal/authsvc"
	"github.com/yingo-server/UFOT/server/internal/bridge"
	"github.com/yingo-server/UFOT/server/internal/bridge/adminapi"
	"github.com/yingo-server/UFOT/server/internal/bus/delivery"
	"github.com/yingo-server/UFOT/server/internal/data/pipe"
	"github.com/yingo-server/UFOT/server/internal/data/policy"
	"github.com/yingo-server/UFOT/server/internal/data/store/pg"
	"github.com/yingo-server/UFOT/server/internal/data/store/sqlite"
	"github.com/yingo-server/UFOT/server/internal/mediasvc"
	"github.com/yingo-server/UFOT/server/internal/pkg/featureflags"
	"github.com/yingo-server/UFOT/server/internal/pkg/log"
	"github.com/yingo-server/UFOT/server/internal/pkg/metrics"
	"github.com/yingo-server/UFOT/server/internal/pushsvc"
	"github.com/yingo-server/UFOT/server/internal/transport/embedded"
	"github.com/yingo-server/UFOT/server/internal/user/app"
	"github.com/yingo-server/UFOT/server/internal/user/core/authn"
	"github.com/yingo-server/UFOT/server/internal/user/net/ws"
)

type assembly struct {
	cfg *config
	lg  *log.Logger

	hot     *sqlite.DB
	adminDB *adminstore.DB
	cold    *pg.ColdDB
	policy  *policy.Store
	flags   *featureflags.Flags

	bridge   *embedded.Bridge
	userPeer *layerPeer
	dataPeer *layerPeer

	pipeline  *bridge.Pipeline
	pipe      *pipe.Pipe
	user      *app.Server
	auth      *authsvc.Service
	media     *mediasvc.Service
	verifier  *authn.Verifier
	admin     *adminPlane
	adminREST *admin.Server
	jobs      *jobPlane
	adminKey  []byte
	v3        *WireV3 // P3c：v3 总线句柄（构造但不接线，§9 中间态）
	// v3Hooks 是 P3d-2 接线的双投递保护判定（唯一路径真相源），由
	// AttachV3Deliver 在 newAssembly 末尾构造；runCtx 是 run() 的根 ctx。
	v3Hooks *v3ConnLifecycle
	runCtx  context.Context
	// adaptiveStore 是 CORE-1 控制循环的 effective[cid] 表；仅在
	// adaptive_control_enabled=true 时由 startAdaptiveControl 创建并注入。
	adaptiveStore *pipe.AdaptiveStoreHandle

	// push 是 Web Push（系统推送）服务端句柄：订阅登记 + Notify。订阅端点、
	// Notify API 与 flusher 的 SetPushNotify 钩子均已接线（见下方 v1.5 注释
	// 与 docs/push-setup.md §5）。
	push *pushsvc.Service

	// metricsSrv 是 Prometheus 抓取监听（metrics_listen；罪 7.3）。nil 或
	// 未启动 = 未配置，指标端点不存在。
	metricsSrv *metrics.Server
	reg        *metrics.Registry

	started time.Time
}

// newAssembly builds every component and wires them. Nothing starts running
// here (no listener, no goroutine): run() is the only place that does.
func newAssembly(cfg *config, lg *log.Logger) (*assembly, error) {
	a := &assembly{cfg: cfg, lg: lg, started: time.Now()}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	// 0. Prometheus 抓取监听（罪 7.3：metrics_listen 不再是幽灵配置）。
	reg, metricsSrv, err := newMetricsServer(cfg)
	if err != nil {
		return nil, err
	}
	a.metricsSrv = metricsSrv
	a.reg = reg
	registerBaseMetrics(reg, a)
	registerDegradationMetrics(reg, a)

	// 1. hot database (+ migrations).
	if err := os.MkdirAll(filepath.Dir(cfg.HotDB), 0o750); err != nil {
		return nil, fmt.Errorf("chatd: create hot db dir: %w", err)
	}
	hot, err := sqlite.Open(cfg.HotDB)
	if err != nil {
		return nil, fmt.Errorf("chatd: open hot db: %w", err)
	}
	if err := hot.Migrate(ctx); err != nil {
		_ = hot.Close()
		return nil, fmt.Errorf("chatd: migrate hot db: %w", err)
	}
	a.hot = hot

	// 2. admin database (+ migrations), a separate file with its own schema.
	if err := os.MkdirAll(filepath.Dir(cfg.AdminDB), 0o750); err != nil {
		return nil, fmt.Errorf("chatd: create admin db dir: %w", err)
	}
	adb, err := adminstore.Open(cfg.AdminDB)
	if err != nil {
		return nil, fmt.Errorf("chatd: open admin db: %w", err)
	}
	if err := adb.Migrate(ctx); err != nil {
		return nil, fmt.Errorf("chatd: migrate admin db: %w", err)
	}
	a.adminDB = adb

	// 3. policy (mechanism/policy separation: the data layer reads snapshots).
	// A *missing* file degrades to policy.Default() with a warning (first run);
	// an existing but invalid file is a hard config error (exit 1) — a
	// half-understood policy must never be silently replaced.
	switch {
	case cfg.PolicyPath == "":
		lg.Warn("no policy_path configured; using built-in policy defaults")
		a.policy = policy.NewDefault()
	default:
		if _, statErr := os.Stat(cfg.PolicyPath); errors.Is(statErr, os.ErrNotExist) {
			lg.Warn("policy file not found; using built-in defaults", "path", cfg.PolicyPath)
			a.policy = policy.NewDefault()
			break
		}
		pol, perr := policy.New(cfg.PolicyPath)
		if perr != nil {
			return nil, fmt.Errorf("chatd: load policy: %w", perr)
		}
		a.policy = pol
	}

	// 4. media directory (LUKS mount point in production; unused this batch).
	if cfg.MediaDir != "" {
		if err := os.MkdirAll(cfg.MediaDir, 0o750); err != nil {
			return nil, fmt.Errorf("chatd: create media dir: %w", err)
		}
	}

	// 5. keys + crypto primitives (single owner: this assembly).
	// In production missing keys are fatal (exit 1): a running deployment must
	// never silently mint new secrets. dev keeps the first-boot convenience.
	prod := isProduction(cfg)
	priv, err := loadOrCreateSigningKey(cfg.JWTKeyPath, lg, prod)
	if err != nil {
		return nil, err
	}
	hmacKey, err := loadOrCreateHMACKey(cfg.PIIKeyPath, lg, prod)
	if err != nil {
		return nil, err
	}
	// The admin plane's injector and the REST layer's outbound proxy share one
	// HMAC key: without it any local process could inject management frames.
	adminKey, err := loadOrCreateHMACKey(adminKeyPath(cfg), lg, prod)
	if err != nil {
		return nil, err
	}
	a.adminKey = adminKey
	// Production must never run without rate limiting: the switch exists for
	// capacity measurements, and a production profile with it off would expose
	// the gateway to the abuse surface the limiter exists to stop.
	if isProduction(cfg) && !cfg.RateLimitEnabled {
		return nil, fmt.Errorf("chatd: rate_limit_enabled=false is not allowed in production " +
			"(APP_ENV=prod/production); it exists only for capacity testing")
	}

	// kid（罪 12.8）：不再硬编码，也不在默认路径强制校验（存量签发器不带
	// kid）。配置 jwt_kid 后：签发端写入该 kid，验签端精确匹配（旧 kid 的
	// token fail-closed 拒绝）——即显式声明才启用轮换闸。
	kid := cfg.JWTKid
	signer := authn.NewSigner(priv).WithKID(kid)
	pub, ok := priv.Public().(ed25519.PublicKey)
	if !ok {
		return nil, fmt.Errorf("chatd: signing key is not Ed25519")
	}
	verifier := authn.NewVerifier(pub).WithKID(kid)
	a.verifier = verifier
	hasher := authn.NewHasher(authn.DefaultArgon2Params())

	// 6. feature flags: seed missing keys, then load the effective set.
	if err := a.bootstrapFlags(ctx); err != nil {
		return nil, err
	}

	// 7. embedded transport + bridge pipeline.
	a.userPeer = newLayerPeer("user")
	a.dataPeer = newLayerPeer("data")
	br := embedded.NewBridge(nil)
	br.Attach(a.userPeer)
	br.Attach(a.dataPeer)
	a.bridge = br

	pl, err := bridge.Assemble(bridge.Config{
		RouteTable:    buildRoutes(),
		RouteFromData: buildRoutesFromData(),
		Sender:        br.SendTo,
		Signals:       neverFires(), // chatd owns signal handling (cross-layer drain order)
		// Loopback is not an authorization boundary: the injector verifies the
		// same HMAC the REST layer signs (docs/security-spec.md §3.2).
		AdminAuth: adminapi.NewHMACAuthorizer([][]byte{adminKey}).BindNonce(true),
	}, br.Peer())
	if err != nil {
		return nil, fmt.Errorf("chatd: assemble bridge: %w", err)
	}
	a.pipeline = pl

	// 8. data layer: cold store (optional, graceful) + pipe + wire adapters.
	//
	// Cold store wiring: the DRIVER is injected by the deployment layer. This
	// binary deliberately imports NO postgres driver (architecture red line:
	// driver 由部署层注入). If the DSN is configured but no driver named
	// "postgres" is registered, we log a loud ERROR and continue hot-only —
	// skeleton deployments must start, not panic (docs/deploy.md 附录 A).
	// env 覆盖 toml：部署密钥不入配置文件，DSN 由 UFOT_COLD_DSN 注入（install.sh
	// 把它写进 /etc/ufot/env，0600）。toml 里的 cold_dsn 仅作占位/文档用途。
	// 注入值先做格式校验（罪 12.19）：env 是纯文本，一个抄错的 DSN 此前会静默
	// 覆盖合法配置，然后在冷库连接处炸出难排查的错误。格式非法 = 启动失败。
	if dsn := os.Getenv("UFOT_COLD_DSN"); dsn != "" {
		if err := validateColdDSN(dsn); err != nil {
			return nil, fmt.Errorf("chatd: UFOT_COLD_DSN: %w", err)
		}
		cfg.ColdDSN = dsn
	}
	// 依次尝试已注册的 PostgreSQL driver 名：
	//   - "postgres"  : lib/pq 或某些 pgx 集成注册的名
	//   - "pgx"       : pgx/v5/stdlib 实际注册的名（chatd-pg 变体使用）
	// 主二进制按架构红线不 import 任何 driver；冷库变体 chatd-pg 通过 blank
	// import 注入 pgx/v5/stdlib，本段即可打开真正的冷库连接。
	var coldDB *pg.ColdDB
	if cfg.ColdDSN != "" {
		for _, drv := range []string{"postgres", "pgx"} {
			has := false
			for _, name := range sql.Drivers() {
				if name == drv {
					has = true
					break
				}
			}
			if !has {
				continue
			}
			coldDB, err = pg.OpenDriver(drv, cfg.ColdDSN)
			if err != nil {
				lg.Error("cold store driver open failed", "driver", drv, "err", err.Error())
				continue
			}
			// 冷库开句柄后必须建 schema（审计/归档表），否则 cold:true 但
			// 审计写不进 PG（实测：sys.audit_log 不存在）。迁移幂等且失败
			// 即 fail-fast：生产冷库不可用时不该假装可用。
			if merr := coldDB.Migrate(context.Background()); merr != nil {
				lg.Error("cold store migration FAILED — audit/archive disabled", "driver", drv, "err", merr.Error())
				_ = coldDB.Close()
				coldDB = nil
				continue
			}
			lg.Info("cold store migrated (audit + archive schema ready)", "driver", drv)
			break
		}
		if coldDB == nil {
			lg.Error("cold store disabled: no postgres driver registered — 需在部署层用 chatd-pg 变体（内含 pgx/stdlib）或注册 lib/pq，本二进制按架构约定不携带 driver")
		}
	}
	a.cold = coldDB

	// Audit store fail-fast switch. coldDB == nil means the archive + audit
	// journal have nowhere to persist. require_audit_store decides whether that
	// is a startup failure (fail-fast) or a loud degradation (fail-open with an
	// ERROR so operators see it, matching the audit red line).
	if coldDB == nil {
		if cfg.RequireAuditStore {
			return nil, fmt.Errorf("chatd: audit store required (require_audit_store=true) but cold DB unavailable: configure cold_dsn and register a postgres driver in the deployment layer")
		}
		lg.Error("audit store degraded: cold DB unavailable, audit events will not persist")
	}

	p := pipe.New(a.dataPeer, hot, pipe.ColdDeps{Cold: coldDB, Audit: coldDB}, a.policy, log.For("data"))
	// 拉取模式（v1.2 §3.3）：pipe 读 pull_mode_threshold / watermark_* 三个
	// flag。共享同一个 *featureflags.Flags，SIGHUP 热重载原地生效；默认
	// threshold=0 时行为与主干逐字节一致。
	p.SetFeatureFlags(a.flags)
	p.FrameSource = newFrameSource(func(connID uint64) int64 {
		// Late binding: the gateway exists only after step 9.
		if a.user == nil {
			return 0
		}
		if c := a.user.Session().Lookup(connID); c != nil {
			return c.UserID()
		}
		return 0
	}, log.For("chatd"))
	a.pipe = p
	// v3 分流指标必须在 a.pipe 赋值后注册（否则闭包里的 nil 检查直接 return）。
	registerV3SplitMetrics(a.reg, a)
	// The emitter is per-instance now, so it must be installed on the pipe
	// that was just built (it used to be a package-level global set earlier).
	installEmit(p)

	// 9. auth service (same HTTP port as the gateway).
	// Provider webhooks (OPS-2): a missing/empty providers file keeps all
	// Deps nil — the service keeps its existing fail-closed behavior. A
	// malformed file aborts startup (loud, never silently ignored).
	sms, mailer, captcha, perr := authsvc.LoadProviders(cfg.ProvidersPath)
	if perr != nil {
		return nil, fmt.Errorf("chatd: providers config: %w", perr)
	}
	if sms == nil && mailer == nil && captcha == nil && cfg.ProvidersPath != "" {
		lg.Info("providers: no channel URLs configured, sms/mail/captcha stay fail-closed")
	}
	// CORS / WS-Origin consistency: the two knobs can contradict each other
	// (HTTP tightened to a list while the WS handshake still accepts any
	// origin). That is a legitimate posture, but it is rarely intended —
	// say so loudly at startup instead of letting an operator wonder why a
	// browser client connects but its XHRs fail.
	if cfg.CORSMode != "" && cfg.CORSMode != "allow_any" && cfg.AllowAnyOrigin {
		lg.Warn("cors/origins: cors_mode is not allow_any but allow_any_origin is true — the WS handshake accepts any origin while HTTP is restricted",
			"cors_mode", cfg.CORSMode, "allow_any_origin", true)
	}

	// SameSite cookie policy: "none" is only legal over HTTPS (browsers
	// reject SameSite=None without Secure). Invalid values fail fast at
	// startup as an error — never a panic/stack trace in production.
	cookieSameSite, cerr := parseCookieSameSite(cfg.CookieSameSite, cfg.PublicOrigin)
	if cerr != nil {
		return nil, cerr
	}

	authSvc, err := authsvc.New(authsvc.Deps{
		DB:       hot.DB,
		Identity: hot,
		Sys:      hot,
		Signer:   signer,
		Verifier: verifier,
		Hasher:   hasher,
		HMACKey:  hmacKey,
		SMS:      sms,
		Mailer:   mailer,
		Captcha:  captcha,
	}, authsvc.Config{
		PublicOrigin:   cfg.PublicOrigin,
		CORSMode:       cfg.CORSMode,
		CORSOrigins:    cfg.CORSOrigins,
		AccessTTL:      time.Duration(cfg.AccessTTLSec) * time.Second,
		RefreshTTL:     time.Duration(cfg.RefreshTTLSec) * time.Second,
		DevOTP:         cfg.DevOTP,
		SecureCookies:  strings.HasPrefix(cfg.PublicOrigin, "https://"),
		CookieSameSite: cookieSameSite,
		Logger:         log.For("authsvc"),
		// The login-method switches live in policy.json ("auth.methods").
		// The closure reads the LIVE snapshot, so a policy reload (SIGHUP)
		// flips a login method without a restart.
		RegisterIPHourlyCap: a.policy.Current().Policy.Auth.RegisterIPHourlyCap,
		RegisterIPDailyCap:  a.policy.Current().Policy.Auth.RegisterIPDailyCap,
		Methods: func() authsvc.MethodFlags {
			m := a.policy.Current().Policy.Auth.Methods
			return authsvc.MethodFlags{
				Phone:    m.Phone,
				Email:    m.Email,
				Password: m.Password,
				Guest:    m.Guest,
			}
		},
		// The discovery endpoint's per-IP budget is policy (not a code
		// constant): it is read per request, so a SIGHUP reload applies
		// immediately.
		MethodsProbeBudget: func() int {
			return a.policy.Current().Policy.Auth.MethodsProbePerIPPerMin
		},
	})
	if err != nil {
		return nil, fmt.Errorf("chatd: auth service: %w", err)
	}
	a.auth = authSvc

	// 9.5 push service (Web Push 服务端): the VAPID sender comes from the
	// environment and degrades to a no-op when VAPID is not configured
	// (fail-closed: subscriptions are still registered, nothing is delivered).
	//
	// Subscriptions are persisted into the hot DB (sys_push_subscriptions)
	// and restored at startup: an in-memory-only registry silently lost
	// every subscription on restart while the browser still believed it was
	// subscribed (review B-14).
	pushSvc, err := pushsvc.New(pushsvc.Deps{
		Verifier: verifier,
		Sender:   pushsvc.SenderFromEnv(log.For("push")),
		Logger:   log.For("push"),
		Store:    pushsvc.NewStore(hot.DB),
	})
	if err != nil {
		return nil, fmt.Errorf("chatd: push service: %w", err)
	}
	// Restore is best-effort: a store failure must not block startup (push
	// is best-effort), but it must be loud — a silent loss would look
	// exactly like the B-14 bug this store fixes.
	if err := pushSvc.Restore(ctx); err != nil {
		lg.Error("push subscription restore failed; push delivery starts empty", "err", err.Error())
	}
	a.push = pushSvc
	// v1.5: wire the push notification hook into the data-plane flusher so
	// every committed message notifies offline/background recipients. The
	// hook is fail-closed inside pushsvc (no subscriptions / no VAPID = no-op),
	// so this never blocks or changes the existing delivery path.
	p.SetPushNotify(func(uid int64, payload []byte) {
		// 异步投递：慢/挂死的 push 服务不得阻塞消息投递热路径
		// （原先串行 HTTP 调用会拖住整条 flusher fan-out）。
		pushSvc.NotifyAsync(uid, payload)
	})

	// 10. user layer gateway: /ws + /api/auth/* + /healthz + SPA on one port.
	userCfg := app.DefaultConfig()
	userCfg.ListenAddr = cfg.Listen
	// 可选 TLS：listen 指向 0.0.0.0/公网地址 + 配置证书对时，后端直接 https。
	userCfg.TLSCertFile = cfg.TLSCertFile
	userCfg.TLSKeyFile = cfg.TLSKeyFile
	userCfg.PublicOrigin = cfg.PublicOrigin
	userCfg.AllowAnyOrigin = cfg.AllowAnyOrigin
	userCfg.CORSOrigins = cfg.CORSOrigins
	userCfg.BridgeAddr = "embedded"
	userCfg.LogLevel = cfg.LogLevel
	userCfg.EnableRateLimit = cfg.RateLimitEnabled
	httpFace, herr := a.buildHTTP(authSvc.Routes())
	if herr != nil {
		return nil, herr
	}
	userCfg.ExtraRoutes = httpFace
	userCfg.Flags = a.flags

	srv, err := app.New(userCfg, func(token string) (*ws.Identity, error) {
		id, verr := verifier.Verify(token)
		if verr != nil {
			return nil, verr
		}
		return &ws.Identity{UserID: id.UserID, DeviceID: id.DeviceID}, nil
	}, a.userPeer)
	if err != nil {
		return nil, fmt.Errorf("chatd: user gateway: %w", err)
	}
	a.user = srv

	// 旧客户端能力协商（lts-1.4-acceptance §B）：客户端在 HELLO(1) 或
	// CLIENT_CAPS(18) 里上报 pull_capable，user 层 Router 把能力记进连接
	// 注册表；数据层在 universal_pull_enabled=true 时按收件人能力分流：
	// 有能力 → 水位线（kind 14），无能力 → 保持 inline 逐成员推（不漏消息）。
	// universal_pull_enabled=false 时数据层根本不调用探针 ⇒ flag-off 逐字节
	// 不变（S-7 回滚基线）。
	if r := a.user.Router(); r != nil {
		r.CapSink = func(connID uint64, pullCapable bool) {
			a.user.Session().SetPullCapable(connID, pullCapable)
		}
	}
	a.pipe.SetPullCapability(func(uid int64) bool {
		return a.user.Session().PullCapableUID(uid)
	})

	// P0-2 wiring: the policy.json rate_limit section is the user-level
	// aggregate budget; converge the limiter's MSG_SEND rule onto it
	// (never looser — see limitwire.go). Applied post-construction via the
	// same atomic-swap path that SIGHUP reload() uses.
	// Only converge policy limits when rate limiting is actually enabled: the
	// disabled path scales every rule to 1e9 in app.Config.Policy(), and
	// re-applying the policy numbers here silently undid that — a flag that
	// says "off" but behaves "on" (measured: 2 MSG_SEND kills per connection
	// in a capacity test that asked for no limits).
	if a.policy != nil && a.cfg.RateLimitEnabled {
		snap := a.user.Policy().Snapshot()
		snap.Limits = limitFromPolicy(a.policy.Current().Policy, snap.Limits)
		a.user.ReloadPolicy(snap)
	}

	// 11. management surfaces: frame injector (:admin_listen) and the RBAC REST
	// layer (:admin_rest_listen) that reaches the bus through the injector.
	plane, err := newAdminPlane(cfg.AdminListen, pl.AdminAPI().Handler(), log.For("admin"))
	if err != nil {
		return nil, err
	}
	a.admin = plane

	rest, err := newAdminREST(cfg, hot, adb, coldDB, a.policy, adminKey, log.For("admin-rest"))
	if err != nil {
		return nil, err
	}
	a.adminREST = rest

	// 12. job plane: archiver + jobber (cron from policy; 980 → jobber).
	a.jobs = newJobPlane(hot, coldDB, a.policy, log.For("jobs"), a.cfg.MediaDir)
	p.SetTrunkee(a.jobs)
	if coldDB == nil {
		lg.Info("job plane wired in degraded mode (no cold store): archive dry-run only, real runs fail with a clear error")
	}

	// 13. v3 bus wire (P3c) + P3d-1 fanout 灰度分流（双写旁路，仅构造/挂载）：
	// 同一热库上构造 mailbox hub + delivery plane；把 hub.Offer 适配成
	// pipe.V3Offer 注入 fanout 产出点。旧直投路径仍是唯一投递路径，连接写
	// 循环一行不动（P3d-2）；flag 默认 false / percent=0 时 adapter 与
	// Hub.Offer 双层 no-op，旧路径行为逐字节一致（§9）。nil 结果只记 WARN，
	// 不阻断启动——旁路设施故障不得影响旧路径。
	if w := newV3Wire(hot.DB, a.flags.Snapshot, delivery.Config{}); w != nil {
		a.v3 = w
		w.AttachV3Split(p)
		// P3d-2 接线（docs/lts-1.4-remaining.md §1）：把 v3 投递循环接进
		// 连接生命周期（OnConnect → Subscribe + deliverLoop；OnDisconnect →
		// cleanup），并把双投递保护判定 / kind 15 ACK sink 注入 user 层
		// Router。句柄不齐时 no-op（旁路设施故障不阻断启动，§9）。
		// v3_bus_enabled=false（默认）时：钩子全部零成本 no-op，旧直投路径
		// 逐字节不变（T-SV-5）。
		AttachV3Deliver(a)
	} else {
		lg.Warn("v3 bus wire unavailable; continuing on legacy delivery path (P3d split not attached)")
	}
	return a, nil
}

// neverFires is a signal channel that never receives: the bridge supervisor is
// told "someone else owns signals", so SIGTERM reaches the ordered drain above
// instead of racing a partial bridge-only drain.
func neverFires() <-chan os.Signal { return make(chan os.Signal) }
