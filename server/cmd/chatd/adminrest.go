package main

// adminrest.go: the management REST surface (docs/admin-data-design.md §8).
//
// Two loopback-only listeners, intentionally separate:
//
//	admin_listen      :7780  bridge AdminAPI  (POST /admin/inject)  ← frames
//	admin_rest_listen :7781  admin REST       (/api/v1/*)           ← HTTP+RBAC
//
// The REST layer never touches the frame bus directly: it goes through
// bridgeproxy → POST /admin/inject → bus, which keeps one injection path and
// one audit trail for every management action.
//
// Authentication between the two is HMAC (bridge/adminapi): the same key file
// authorises the injector and the REST layer's outbound proxy. Without it any
// local process could inject management frames.

import (
	"fmt"
	"path/filepath"

	"github.com/yingo-server/UFOT/server/internal/admin"
	"github.com/yingo-server/UFOT/server/internal/admin/bridgeproxy"
	adminprod "github.com/yingo-server/UFOT/server/internal/admin/prod"
	adminstore "github.com/yingo-server/UFOT/server/internal/admin/store"
	"github.com/yingo-server/UFOT/server/internal/bridge/adminapi"
	"github.com/yingo-server/UFOT/server/internal/data/policy"
	"github.com/yingo-server/UFOT/server/internal/data/store/pg"
	"github.com/yingo-server/UFOT/server/internal/data/store/sqlite"
	"github.com/yingo-server/UFOT/server/internal/pkg/log"
)

// adminKeyPath derives the layer-to-admin HMAC key location from the signing
// key directory, so a deployment only manages one keys directory.
func adminKeyPath(cfg *config) string {
	dir := filepath.Dir(cfg.JWTKeyPath)
	return filepath.Join(dir, "ipc_admin.key")
}

// newAdminREST builds the RBAC REST server. The dispatcher is the same
// bridgeproxy used by production admin code; cold may be nil (degraded mode is
// explicit and logged, never silently faked).
func newAdminREST(cfg *config, hot *sqlite.DB, adminDB *adminstore.DB, cold *pg.ColdDB,
	pol *policy.Store, key []byte, lg *log.Logger) (*admin.Server, error) {

	signer := adminapi.NewHMACSigner(key)
	// Bind the nonce into the MAC (hardened canonical form); the loopback
	// verifier below uses the same setting.
	signer.BindNonce = true
	proxy, err := bridgeproxy.New(bridgeproxy.Config{
		BaseURL:    "http://" + cfg.AdminListen,
		Authorizer: signer,
	})
	if err != nil {
		return nil, fmt.Errorf("chatd: admin bridge proxy: %w", err)
	}

	srv, err := adminprod.NewAdminServer(
		func() admin.Config {
			// 从安全默认出发，只覆盖部署方显式给出的字段。此前直接构造
			// admin.Config{ListenAddr, TurnURL} 让 RequireTOTP/SecureCookies/
			// TrustProxy 意外取零值 false —— 空 TOTP 的管理员可仅凭密码
			// 登录，Cookie 也丢了 Secure。这是 CRITICAL 安全回归。
			//
			// 例外：生产 Caddy 在 TLS 终结后以 http:// 回环访问本监听地址；
			// Secure Cookie 在这种回环上不会被 http client 带回，CSRF 双提交
			// 随之失效。因此只在回环监听时显式关闭 SecureCookies，管理面
			// 自身的公网入口仍由 Caddy 的 HTTPS 保证传输安全。
			c := admin.DefaultConfig()
			c.ListenAddr = cfg.AdminRESTListen
			c.TurnURL = cfg.TurnURL
			c.SecureCookies = false // loopback behind TLS-terminating reverse proxy
			return c
		}(),
		hot.DB,
		adminDB.DB,
		cold,
		proxy,
		pol,
		lg,
	)
	if err != nil {
		return nil, fmt.Errorf("chatd: admin REST: %w", err)
	}
	return srv, nil
}
