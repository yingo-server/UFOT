package main

// api_contract_admin_test.go — API contract suite: admin-plane REST section.
//
// Split out of api_contract_test.go so each contract surface lives in its own
// reviewable file. Admin login (password + TOTP), RBAC and the admin REST
// endpoints are covered here.
import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/cookiejar"
	"strings"
	"testing"
	"time"

	"github.com/yingo-server/UFOT/server/internal/admin/totp"
	"github.com/yingo-server/UFOT/server/internal/user/core/authn"
)

// ---------------------------------------------------------------- admin

type adminSess struct {
	t     *testing.T // 断言归属当前测试：失败走 t.Fatalf，不再 panic 崩掉整个测试二进制
	base  string
	cli   *http.Client
	token string
	csrf  string
}

func (as *adminSess) do(method, path string, body []byte, ct string) (int, []byte) {
	as.t.Helper()
	req, err := http.NewRequest(method, as.base+path, bytes.NewReader(body))
	if err != nil {
		as.t.Fatalf("admin %s %s: new request: %v", method, path, err)
	}
	if ct != "" {
		req.Header.Set("Content-Type", ct)
	}
	req.Header.Set("Authorization", "Bearer "+as.token)
	if method != http.MethodGet && method != http.MethodHead {
		req.Header.Set("X-CSRF-Token", as.csrf)
	}
	resp, err := as.cli.Do(req)
	if err != nil {
		as.t.Fatalf("admin %s %s: %v", method, path, err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		as.t.Fatalf("admin %s %s: read body: %v", method, path, err)
	}
	return resp.StatusCode, raw
}

// totpFromBase32 computes the current 6-digit code for a stored base32 secret.
func totpFromBase32(secret string) string {
	b, err := totp.DecodeSecret(secret)
	if err != nil {
		return ""
	}
	return totp.Generate(b, time.Now())
}

// adminLogin authenticates against the REST surface and returns a session with
// a cookie jar (so the CSRF cookie rides along) plus the bearer/csrf values.
func adminLogin(t *testing.T, base, user, pass, secretBase32 string) *adminSess {
	t.Helper()
	jar, _ := cookiejar.New(nil)
	cli := &http.Client{Jar: jar, Timeout: testTimeout()}
	body := fmt.Sprintf(`{"username":%q,"password":%q,"totp":%q}`, user, pass, totpFromBase32(secretBase32))
	req, _ := http.NewRequest(http.MethodPost, base+"/api/v1/login", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	resp, err := cli.Do(req)
	if err != nil {
		t.Fatalf("admin login %s: %v", user, err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("admin login %s: read body: %v", user, err)
	}
	var out struct {
		Token string `json:"token"`
		CSRF  string `json:"csrf_token"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("admin login %s: decode: %v (body=%s)", user, err, snippet(raw))
	}
	if resp.StatusCode != http.StatusOK || out.Token == "" {
		t.Fatalf("admin login %s failed: status=%d body=%s", user, resp.StatusCode, snippet(raw))
	}
	return &adminSess{t: t, base: base, cli: cli, token: out.Token, csrf: out.CSRF}
}

func contractAdmin(s *suite, u contractUsers) {
	t := s.t
	base := "http://" + waitAddr(t, s.a.adminREST.Addr)

	// --- bootstrap super admin: read its (once-only logged) TOTP secret from
	// the admin DB so the test can actually log in. ---
	var superSecret string
	if err := s.a.adminDB.DB.QueryRow("SELECT totp_secret FROM adm_admins WHERE username = ?", "rootadmin").Scan(&superSecret); err != nil {
		t.Fatalf("read bootstrap totp secret: %v", err)
	}
	super := adminLogin(t, base, "rootadmin", "root-admin-pass-1234567", superSecret)

	// --- insert a review-role admin to prove RBAC least privilege (403). ---
	const reviewPass = "review-pass-1234567"
	reviewSecret := totp.SecretFromASCII("12345678901234567890")
	hash, herr := authn.NewHasher(authn.DefaultArgon2Params()).Hash(reviewPass)
	if herr != nil {
		t.Fatalf("hash review password: %v", herr)
	}
	if _, err := s.a.adminDB.DB.Exec(
		"INSERT INTO adm_admins (username, pw_hash, totp_secret, role, created_at) VALUES (?,?,?,?,?)",
		"reviewer", hash, reviewSecret, 2, time.Now().Unix()); err != nil {
		t.Fatalf("insert review admin: %v", err)
	}
	review := adminLogin(t, base, "reviewer", reviewPass, reviewSecret)

	// ---- unauthenticated → 401 ----
	{
		resp, err := http.Get(base + "/api/v1/whoami")
		if err != nil {
			t.Fatalf("unauth whoami: %v", err)
		}
		raw, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		s.expect(http.MethodGet, "/api/v1/whoami (no auth)", resp.StatusCode, raw, http.StatusUnauthorized, "401")
	}

	// ---- super: read endpoints ----
	get := func(path string) {
		code, body := super.do(http.MethodGet, path, nil, "")
		s.expect(http.MethodGet, path, code, body, http.StatusOK, "200")
	}
	get("/api/v1/whoami")
	get("/api/v1/users")
	get(fmt.Sprintf("/api/v1/users/%d", u.A.ID))
	get("/api/v1/reports")
	// messages/search requires q or conv_id; query with q:
	{
		code, body := super.do(http.MethodGet, "/api/v1/messages/search?q=hello", nil, "")
		s.expect(http.MethodGet, "/api/v1/messages/search", code, body, http.StatusOK, "200")
	}
	get("/api/v1/flags")
	get("/api/v1/audit")
	get("/api/v1/archive/status")
	{
		code, body := super.do(http.MethodGet, "/api/v1/metrics", nil, "")
		if code == http.StatusOK && strings.Contains(string(body), "ufot_admin_build_info") {
			s.add(http.MethodGet, "/api/v1/metrics", code, "200", "PASS", "")
		} else {
			s.add(http.MethodGet, "/api/v1/metrics", code, "200", "FAIL", snippet(body))
		}
	}

	// ---- super: not-found semantics ----
	{
		code, body := super.do(http.MethodGet, "/api/v1/reports/99999999", nil, "")
		s.expect(http.MethodGet, "/api/v1/reports/{id} (missing)", code, body, http.StatusNotFound, "404")
	}

	// ---- super: high-risk mutations ----
	mut := func(method, path, body string, want int, mustContain ...string) {
		got, raw := super.do(method, path, []byte(body), "application/json")
		s.expect(method, path, got, raw, want, fmt.Sprintf("%d", want), mustContain...)
	}
	mut(http.MethodPost, fmt.Sprintf("/api/v1/users/%d/ban", u.Ban.ID), `{"level":1,"reason":"contract"}`, http.StatusOK, "banned")
	mut(http.MethodPost, fmt.Sprintf("/api/v1/users/%d/unban", u.Ban.ID), `{"reason":"contract"}`, http.StatusOK)
	mut(http.MethodPost, fmt.Sprintf("/api/v1/users/%d/kick", u.Ban.ID), `{"reason":"contract"}`, http.StatusOK)
	mut(http.MethodPost, "/api/v1/reports/99999999/handle", `{"action":"dismiss"}`, http.StatusNotFound)
	// recall always injects a 960 frame → 200 regardless of message existence.
	mut(http.MethodPost, "/api/v1/messages/99999999/recall", `{"reason":"contract"}`, http.StatusOK, "recalled")

	// flags PUT: set a benign flag.
	{
		code, body := super.do(http.MethodPut, "/api/v1/flags", []byte(`{"key":"contract_probe","value":"true"}`), "application/json")
		s.expect(http.MethodPut, "/api/v1/flags", code, body, http.StatusOK, "200", "items")
	}

	// ---- dry_run broadcast: no dispatch (frame injector count unchanged) ----
	{
		before := s.a.pipeline.AdminAPI().Injected()
		code, body := super.do(http.MethodPost, "/api/v1/broadcast?dry_run=true",
			[]byte(`{"text":"hi","conv_ids":[1]}`), "application/json")
		s.expect(http.MethodPost, "/api/v1/broadcast?dry_run=true", code, body, http.StatusOK, "200", `"dry_run":true`)
		after := s.a.pipeline.AdminAPI().Injected()
		if before == after {
			s.add(http.MethodPost, "/api/v1/broadcast (no side effect)", int(after-before), "0 dispatch", "PASS", "")
		} else {
			s.add(http.MethodPost, "/api/v1/broadcast (no side effect)", int(after-before), "0 dispatch", "FAIL",
				fmt.Sprintf("dry_run injected %d frame(s)", after-before))
		}
	}

	// ---- idempotency: same Idempotency-Key replays the same response ----
	{
		key := "contract-idem-1"
		send := func() (int, []byte) {
			req, _ := http.NewRequest(http.MethodPost, base+"/api/v1/broadcast?dry_run=true",
				strings.NewReader(`{"text":"idem","conv_ids":[1]}`))
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Authorization", "Bearer "+super.token)
			req.Header.Set("X-CSRF-Token", super.csrf)
			req.Header.Set("Idempotency-Key", key)
			resp, err := super.cli.Do(req)
			if err != nil {
				t.Fatalf("idem request: %v", err)
			}
			defer resp.Body.Close()
			raw, _ := io.ReadAll(resp.Body)
			return resp.StatusCode, raw
		}
		c1, b1 := send()
		c2, b2 := send()
		if c1 == c2 && bytes.Equal(bytes.TrimSpace(b1), bytes.TrimSpace(b2)) {
			s.add(http.MethodPost, "/api/v1/broadcast (idempotent replay)", c2, fmt.Sprintf("%d + same body", c1), "PASS", "")
		} else {
			s.add(http.MethodPost, "/api/v1/broadcast (idempotent replay)", c2, fmt.Sprintf("%d + same body", c1), "FAIL",
				fmt.Sprintf("c1=%d c2=%d body1=%s body2=%s", c1, c2, snippet(b1), snippet(b2)))
		}
	}

	// ---- archive/run dry_run (degraded: no cold store may → 503) ----
	{
		code, body := super.do(http.MethodPost, "/api/v1/archive/run", []byte(`{"dry_run":true}`), "application/json")
		switch code {
		case http.StatusOK:
			s.add(http.MethodPost, "/api/v1/archive/run (dry_run)", code, "200", "PASS", "")
		case http.StatusServiceUnavailable:
			s.add(http.MethodPost, "/api/v1/archive/run (dry_run)", code, "200", "SKIP",
				"degraded: no cold store configured (503 not_configured) — body="+snippet(body))
		default:
			s.add(http.MethodPost, "/api/v1/archive/run (dry_run)", code, "200", "FAIL", snippet(body))
		}
	}

	// ---- review role: least privilege → 403 on elevated surfaces ----
	rget := func(path string) {
		code, body := review.do(http.MethodGet, path, nil, "")
		s.expect(http.MethodGet, path+" (review)", code, body, http.StatusForbidden, "403")
	}
	rget("/api/v1/flags")
	rget("/api/v1/metrics")
	{
		code, body := review.do(http.MethodPost, fmt.Sprintf("/api/v1/users/%d/ban", u.A.ID), []byte(`{"level":1}`), "application/json")
		s.expect(http.MethodPost, "/api/v1/users/{id}/ban (review)", code, body, http.StatusForbidden, "403")
	}
	// review whoami still works (authenticated, low-priv read).
	{
		code, body := review.do(http.MethodGet, "/api/v1/whoami", nil, "")
		s.expect(http.MethodGet, "/api/v1/whoami (review)", code, body, http.StatusOK, "200", "review")
	}
}
