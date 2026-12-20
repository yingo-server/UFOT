package authsvc

// p1_regression_test.go: regression tests for the round-7 backend audit P1s.
//
//	1. OTP/magic-link verify DoS: id-less fallback is issuer-IP scoped and
//	   verify failures lock the CALLER, never the account.
//	2. registration bypassed every anti-abuse control: per-IP creation quotas,
//	   ban-aware identifier lookups.
//	3. readRouter.hasMore (see the pipe package test).
//	4. client-supplied device_id could re-home another account's device row.

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"testing"
	"time"
)

// postFrom sends a JSON POST with an explicit source IP (loopback requests
// honour X-Forwarded-For, authsvc.clientIP).
func (e *testEnv) postFrom(t *testing.T, ip, path, body string, out any) (int, string) {
	t.Helper()
	req, err := http.NewRequest(http.MethodPost, e.srv.URL+path, bytes.NewReader([]byte(body)))
	if err != nil {
		t.Fatalf("new request %s: %v", path, err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Forwarded-For", ip)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("POST %s: %v", path, err)
	}
	defer resp.Body.Close()
	var raw bytes.Buffer
	if _, err := raw.ReadFrom(resp.Body); err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	if out != nil {
		if err := json.Unmarshal(raw.Bytes(), out); err != nil {
			t.Fatalf("decode %s: %v (body=%s)", path, err, raw.String())
		}
	}
	return resp.StatusCode, raw.String()
}

type magicLinkBody struct {
	ChallengeID string `json:"challenge_id"`
	Link        string `json:"link"`
}

func magicLinkToken(t *testing.T, link string) string {
	t.Helper()
	u, err := url.Parse(link)
	if err != nil {
		t.Fatalf("parse link %q: %v", link, err)
	}
	tok := u.Query().Get("token")
	if tok == "" {
		t.Fatalf("link has no token: %q", link)
	}
	return tok
}

// An id-less email poll from another IP must not touch the victim's challenge.
func TestEmailPollFallbackScopedToIssuerIP(t *testing.T) {
	e := newTestEnv(t, nil)
	const victimIP, attackerIP = "198.51.100.10", "203.0.113.66"

	var ch magicLinkBody
	if code, body := e.postFrom(t, victimIP, "/api/auth/email/link",
		`{"email":"victim@example.com"}`, &ch); code != 200 {
		t.Fatalf("issue link: %d %s", code, body)
	}
	if ch.ChallengeID == "" || ch.Link == "" {
		t.Fatalf("dev mode must return challenge + link: %+v", ch)
	}

	// Attacker knows only the email. Five wrong tokens through the id-less
	// fallback must NOT revoke the victim's challenge.
	for i := 0; i < 5; i++ {
		var eb errorBody
		code, body := e.postFrom(t, attackerIP, "/api/auth/email/poll",
			`{"email":"victim@example.com","token":"not-the-token"}`, &eb)
		if code != http.StatusConflict || eb.Code != "PENDING" {
			t.Fatalf("attacker poll %d: %d %s", i+1, code, body)
		}
	}

	// The victim's own link still works.
	var sess sessionBody
	code, body := e.postFrom(t, victimIP, "/api/auth/email/poll",
		fmt.Sprintf(`{"email":"victim@example.com","challenge_id":%q,"token":%q}`,
			ch.ChallengeID, magicLinkToken(t, ch.Link)), &sess)
	if code != 200 || sess.UserID == 0 {
		t.Fatalf("victim poll after attack: %d %s", code, body)
	}
}

// The phone "latest challenge" fallback must likewise be issuer-IP scoped.
func TestPhoneVerifyFallbackScopedToIssuerIP(t *testing.T) {
	e := newTestEnv(t, nil)
	const victimIP, attackerIP = "198.51.100.20", "203.0.113.77"
	const phone = "+8613900139000"

	var ch challengeBody
	if code, body := e.postFrom(t, victimIP, "/api/auth/phone/code",
		fmt.Sprintf(`{"phone":%q}`, phone), &ch); code != 200 {
		t.Fatalf("issue code: %d %s", code, body)
	}

	for i := 0; i < 5; i++ {
		var eb errorBody
		code, body := e.postFrom(t, attackerIP, "/api/auth/phone/verify",
			fmt.Sprintf(`{"phone":%q,"code":"000000"}`, phone), &eb)
		if code != http.StatusUnauthorized || eb.Code != "OTP_INVALID" {
			t.Fatalf("attacker verify %d: %d %s", i+1, code, body)
		}
	}

	var sess sessionBody
	code, body := e.postFrom(t, victimIP, "/api/auth/phone/verify",
		fmt.Sprintf(`{"phone":%q,"code":"123456","challenge_id":%q}`, phone, ch.ChallengeID), &sess)
	if code != 200 || sess.UserID == 0 {
		t.Fatalf("victim verify after attack: %d %s", code, body)
	}
}

// Wrong codes lock the caller IP for VerifyLock but must never write a
// subject-wide verify penalty (that was the account-freeze DoS).
func TestWrongCodeLockIsCallerScoped(t *testing.T) {
	e := newTestEnv(t, nil)
	const victimIP, attackerIP = "198.51.100.30", "203.0.113.88"
	const phone = "+8613900139001"

	var ch challengeBody
	if code, body := e.postFrom(t, victimIP, "/api/auth/phone/code",
		fmt.Sprintf(`{"phone":%q}`, phone), &ch); code != 200 {
		t.Fatalf("issue code: %d %s", code, body)
	}

	for i := 0; i < 5; i++ {
		var eb errorBody
		code, body := e.postFrom(t, attackerIP, "/api/auth/phone/verify",
			fmt.Sprintf(`{"phone":%q,"code":"000000","challenge_id":%q}`, phone, ch.ChallengeID), &eb)
		if i < 4 && (code != http.StatusUnauthorized || eb.Code != "OTP_INVALID") {
			t.Fatalf("attempt %d: %d %s", i+1, code, body)
		}
		if i == 4 && (code != http.StatusTooManyRequests || eb.Code != "OTP_LOCKED") {
			t.Fatalf("5th attempt: %d %s", code, body)
		}
	}

	// No subject-wide verify penalty was written.
	index := e.svc.idIndex(IDTypePhone, normalizePhone(phone))
	if p, err := e.svc.sys.GetPenalty(context.Background(), index, penaltyOTPVerify); err != nil {
		t.Fatalf("get subject penalty: %v", err)
	} else if p != nil && p.Until > e.clock.Now().Unix() {
		t.Fatalf("subject-wide otp_verify penalty was written: %+v", p)
	}
	// The caller-scoped lock is in place for the attacker only.
	ipHash := e.svc.idIndex(IDTypeIP, attackerIP)
	if p, err := e.svc.sys.GetPenalty(context.Background(), ipSubject(ipHash), penaltyOTPVerifyIP); err != nil {
		t.Fatalf("get caller penalty: %v", err)
	} else if p == nil || p.Until <= e.clock.Now().Unix() {
		t.Fatalf("caller-scoped lock missing: %+v", p)
	}

	// The victim can still obtain and verify a fresh challenge (the burned
	// challenge is revoked, but the ACCOUNT is not locked).
	e.clock.Advance(61 * time.Second)
	var ch2 challengeBody
	if code, body := e.postFrom(t, victimIP, "/api/auth/phone/code",
		fmt.Sprintf(`{"phone":%q,"captcha":"dev"}`, phone), &ch2); code != 200 {
		t.Fatalf("victim re-issue: %d %s", code, body)
	}
	var sess sessionBody
	code, body := e.postFrom(t, victimIP, "/api/auth/phone/verify",
		fmt.Sprintf(`{"phone":%q,"code":"123456","challenge_id":%q}`, phone, ch2.ChallengeID), &sess)
	if code != 200 || sess.UserID == 0 {
		t.Fatalf("victim verify after caller lock: %d %s", code, body)
	}
}

// A device_id owned by account A must never be re-homed to account B.
func TestDeviceIDCannotBeRehomed(t *testing.T) {
	e := newTestEnv(t, nil)
	const device = "dev-shared-0001"

	var a sessionBody
	if code, body := e.post(t, "/api/auth/register",
		fmt.Sprintf(`{"email":"a@example.com","username":"alice","password":"correct horse battery","device_id":%q}`, device), &a); code != 200 {
		t.Fatalf("register A: %d %s", code, body)
	}
	if a.DeviceID != device {
		t.Fatalf("A should keep its own id, got %q", a.DeviceID)
	}

	var b sessionBody
	if code, body := e.post(t, "/api/auth/register",
		fmt.Sprintf(`{"email":"b@example.com","username":"bob","password":"correct horse battery","device_id":%q}`, device), &b); code != 200 {
		t.Fatalf("register B: %d %s", code, body)
	}
	if b.DeviceID == device {
		t.Fatalf("B was allowed to claim A's device id")
	}
	if b.DeviceID == "" {
		t.Fatalf("B must receive a server-issued device id")
	}

	var owner int64
	if err := e.db.DB.QueryRow(`SELECT uid FROM identity_devices WHERE device_id = ?`, device).Scan(&owner); err != nil {
		t.Fatalf("query device owner: %v", err)
	}
	if owner != a.UserID {
		t.Fatalf("device owner changed: got uid %d, want %d", owner, a.UserID)
	}

	// Password login with the stolen id is also reissued, and A still owns it.
	var loginB sessionBody
	if code, body := e.post(t, "/api/auth/password",
		fmt.Sprintf(`{"account":"b@example.com","password":"correct horse battery","device_id":%q}`, device), &loginB); code != 200 {
		t.Fatalf("login B: %d %s", code, body)
	}
	if loginB.DeviceID == device {
		t.Fatalf("password login re-homed A's device id")
	}
	if err := e.db.DB.QueryRow(`SELECT uid FROM identity_devices WHERE device_id = ?`, device).Scan(&owner); err != nil {
		t.Fatalf("query device owner after login: %v", err)
	}
	if owner != a.UserID {
		t.Fatalf("device owner changed after login: got %d want %d", owner, a.UserID)
	}
}

// Registration is quota-bounded per IP; the frontend's "register then fall
// back to password login" probe must keep working after the quota is spent.
func TestRegisterQuotaPerIP(t *testing.T) {
	e := newTestEnv(t, func(c *Config) { c.RegisterIPHourlyCap = 2 })
	const ip = "198.51.100.40"

	for i := 0; i < 2; i++ {
		var s sessionBody
		body := fmt.Sprintf(`{"email":"q%d@example.com","username":"quota%d","password":"correct horse battery"}`, i, i)
		if code, resp := e.postFrom(t, ip, "/api/auth/register", body, &s); code != 200 {
			t.Fatalf("register %d: %d %s", i, code, resp)
		}
	}
	var eb errorBody
	body := `{"email":"q9@example.com","username":"quota9","password":"correct horse battery"}`
	if code, resp := e.postFrom(t, ip, "/api/auth/register", body, &eb); code != http.StatusTooManyRequests || eb.Code != "REGISTER_RATE_LIMIT" {
		t.Fatalf("3rd register: %d %s", code, resp)
	}
	// Existing-account probes consume the same per-IP budget before any
	// identity lookup (no unthrottled account-existence oracle).
	var limited errorBody
	if code, resp := e.postFrom(t, ip, "/api/auth/register",
		`{"email":"q0@example.com","username":"quotaX","password":"correct horse battery"}`, &limited); code != http.StatusTooManyRequests || limited.Code != "REGISTER_RATE_LIMIT" {
		t.Fatalf("existing-email probe after quota: %d %s", code, resp)
	}
	// Another IP is unaffected.
	var s sessionBody
	if code, resp := e.postFrom(t, "198.51.100.41", "/api/auth/register",
		`{"email":"q8@example.com","username":"quota8","password":"correct horse battery"}`, &s); code != 200 {
		t.Fatalf("register from other IP: %d %s", code, resp)
	}
}

// Re-registering a banned account's email must be refused, not silently
// handed a fresh uid.
func TestRegisterRefusesBannedEmail(t *testing.T) {
	e := newTestEnv(t, nil)
	var s sessionBody
	if code, body := e.post(t, "/api/auth/register",
		`{"email":"banned@example.com","username":"banned1","password":"correct horse battery"}`, &s); code != 200 {
		t.Fatalf("register: %d %s", code, body)
	}
	if _, err := e.db.DB.Exec(`INSERT INTO identity_bans (uid, level, reason, until, created_by, created_at) VALUES (?, 1, 'test', 0, 'test', ?)`, s.UserID, e.clock.Now().Unix()); err != nil {
		t.Fatalf("insert ban: %v", err)
	}
	// Banned status is not revealed during registration: a banned email gets
	// the same generic EMAIL_TAKEN conflict as any taken address.
	var eb errorBody
	if code, body := e.post(t, "/api/auth/register",
		`{"email":"banned@example.com","username":"banned2","password":"correct horse battery"}`, &eb); code != http.StatusConflict || eb.Code != "EMAIL_TAKEN" {
		t.Fatalf("banned re-register: %d %s", code, body)
	}
}
