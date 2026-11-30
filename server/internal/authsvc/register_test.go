package authsvc

// register_test.go: the email + username + password registration endpoint.
// Every test drives the real HTTP service over a real SQLite hot DB and the
// real Argon2id hasher (small params only keep the suite fast).

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/yingo-server/UFOT/server/internal/data/store"
)

const (
	regEmail    = "Alice@Example.COM"
	regUsername = "alice.reg"
	regPassword = "correct horse battery"
)

func registerBody(email, username, password string) string {
	return fmt.Sprintf(`{"email":%q,"username":%q,"password":%q}`, email, username, password)
}

// Assert that the credential was stored as an Argon2id PHC string (never the
// plaintext) and that both identity rows point at the new uid.
func assertRegisteredAccount(t *testing.T, e *testEnv, sess sessionBody, email, username, password string) {
	t.Helper()
	emailIndex := e.svc.idIndex(IDTypeEmail, normalizeEmail(email))
	uid, err := e.svc.ident.LookupByIdentity(context.Background(), IDTypeEmail, emailIndex)
	if err != nil || uid != sess.UserID {
		t.Fatalf("email identity lookup: uid=%d err=%v, want %d", uid, err, sess.UserID)
	}
	unameIndex := e.svc.idIndex(IDTypeUsername, normalizeUsername(username))
	uid, err = e.svc.ident.LookupByIdentity(context.Background(), IDTypeUsername, unameIndex)
	if err != nil || uid != sess.UserID {
		t.Fatalf("username identity lookup: uid=%d err=%v, want %d", uid, err, sess.UserID)
	}
	hash, err := e.svc.st.credential(context.Background(), sess.UserID)
	if err != nil {
		t.Fatalf("credential lookup: %v", err)
	}
	if !strings.HasPrefix(hash, "$argon2id$") || strings.Contains(hash, password) {
		t.Fatalf("credential must be an argon2id hash, got %q", hash)
	}
	ok, verr := e.svc.hasher.Verify(password, hash)
	if verr != nil || !ok {
		t.Fatalf("stored hash does not verify: ok=%v err=%v", ok, verr)
	}
	u, err := e.svc.ident.GetUser(context.Background(), sess.UserID)
	if err != nil || u == nil || u.DisplayName != username {
		t.Fatalf("display_name = %+v err=%v, want %q", u, err, username)
	}
}

func TestRegisterSuccessReturnsLoginSession(t *testing.T) {
	e := newTestEnv(t, nil)

	var sess sessionBody
	code, body := e.post(t, "/api/auth/register", registerBody(regEmail, regUsername, regPassword), &sess)
	if code != http.StatusOK {
		t.Fatalf("register: %d %s", code, body)
	}
	if sess.UserID == 0 || sess.AccessToken == "" || sess.RefreshToken == "" ||
		sess.SessionID != sess.DeviceID || !sess.IsNewUser || sess.Guest {
		t.Fatalf("session = %+v", sess)
	}
	if sess.Profile == nil || sess.Profile.DisplayName != regUsername {
		t.Fatalf("profile = %+v, want display_name=%q", sess.Profile, regUsername)
	}
	assertRegisteredAccount(t, e, sess, "Alice@Example.COM", "alice.reg", regPassword)

	// The returned access token is a real one, and the account can immediately
	// password-login with the normalized email (or the username) — no second
	// registration step required.
	id, err := e.svc.verifier.Verify(sess.AccessToken)
	if err != nil || id.UserID != sess.UserID {
		t.Fatalf("access token verify: id=%+v err=%v", id, err)
	}
	var login sessionBody
	code, body = e.post(t, "/api/auth/password",
		`{"account":"alice@example.com","password":"correct horse battery"}`, &login)
	if code != http.StatusOK || login.UserID != sess.UserID || login.IsNewUser {
		t.Fatalf("password login after register: %d %s (sess=%+v)", code, body, login)
	}
	code, body = e.post(t, "/api/auth/password",
		`{"account":"alice.reg","password":"correct horse battery"}`, &login)
	if code != http.StatusOK || login.UserID != sess.UserID {
		t.Fatalf("username login after register: %d %s", code, body)
	}
}

func TestRegisterDuplicateEmailReturns409(t *testing.T) {
	e := newTestEnv(t, nil)
	var first sessionBody
	if code, body := e.post(t, "/api/auth/register", registerBody(regEmail, regUsername, regPassword), &first); code != 200 {
		t.Fatalf("first register: %d %s", code, body)
	}

	// Same email (different case/spacing), different username → 409 EMAIL_TAKEN.
	var eb errorBody
	code, body := e.post(t, "/api/auth/register",
		registerBody("  alice@example.com  ", "alice.other", regPassword), &eb)
	if code != http.StatusConflict || eb.Code != "EMAIL_TAKEN" {
		t.Fatalf("duplicate email: %d %s", code, body)
	}
	// The failed attempt must not leave a username identity behind.
	if _, err := e.svc.ident.LookupByIdentity(context.Background(), IDTypeUsername,
		e.svc.idIndex(IDTypeUsername, "alice.other")); err == nil {
		t.Fatal("failed registration must not link the second username")
	}
	// The original account still logs in with the original credential.
	var login sessionBody
	if code, body := e.post(t, "/api/auth/password",
		`{"account":"alice@example.com","password":"correct horse battery"}`, &login); code != 200 {
		t.Fatalf("login after duplicate: %d %s", code, body)
	}
}

func TestRegisterDuplicateUsernameReturns409(t *testing.T) {
	e := newTestEnv(t, nil)
	var first sessionBody
	if code, body := e.post(t, "/api/auth/register", registerBody(regEmail, regUsername, regPassword), &first); code != 200 {
		t.Fatalf("first register: %d %s", code, body)
	}
	var eb errorBody
	code, body := e.post(t, "/api/auth/register",
		registerBody("second@example.com", "  ALICE.REG  ", regPassword), &eb)
	if code != http.StatusConflict || eb.Code != "USERNAME_TAKEN" {
		t.Fatalf("duplicate username: %d %s", code, body)
	}
	if _, err := e.svc.ident.LookupByIdentity(context.Background(), IDTypeEmail,
		e.svc.idIndex(IDTypeEmail, "second@example.com")); err == nil {
		t.Fatal("failed username registration must not link the email")
	}
}

func TestRegisterInvalidEmail(t *testing.T) {
	e := newTestEnv(t, nil)
	for _, email := range []string{"not-an-email", "", "a@b"} {
		var eb errorBody
		code, body := e.post(t, "/api/auth/register", registerBody(email, "valid.user", regPassword), &eb)
		if code != http.StatusBadRequest || eb.Code != "INVALID_EMAIL" {
			t.Fatalf("email %q: %d %s", email, code, body)
		}
	}
}

func TestRegisterWeakPassword(t *testing.T) {
	e := newTestEnv(t, nil)
	var eb errorBody
	code, body := e.post(t, "/api/auth/register", registerBody("weak@example.com", "weak.user", "short"), &eb)
	if code != http.StatusBadRequest || eb.Code != "WEAK_PASSWORD" {
		t.Fatalf("short password: %d %s", code, body)
	}
	// Nothing was persisted for the rejected request.
	if _, err := e.svc.ident.LookupByIdentity(context.Background(), IDTypeEmail,
		e.svc.idIndex(IDTypeEmail, "weak@example.com")); err == nil {
		t.Fatal("weak password must not create an account")
	}
}

func TestRegisterInvalidUsername(t *testing.T) {
	e := newTestEnv(t, nil)
	cases := []string{"", "   ", "a", "ab", strings.Repeat("a", 33), "bad name", "bad@name", "中文用户名"}
	for _, name := range cases {
		var eb errorBody
		code, body := e.post(t, "/api/auth/register",
			registerBody("valid-"+fmt.Sprint(len(name))+"@example.com", name, regPassword), &eb)
		if code != http.StatusBadRequest || eb.Code != "INVALID_USERNAME" {
			t.Fatalf("username %q: %d %s", name, code, body)
		}
	}
}

func TestRegisterGatedOnlyByPasswordMethod(t *testing.T) {
	// password=false → 403 before parsing the body, even though email=true.
	off := methodsEnv(t, MethodFlags{Email: true, Guest: true})
	var eb errorBody
	code, body := off.post(t, "/api/auth/register", registerBody(regEmail, regUsername, regPassword), &eb)
	if code != http.StatusForbidden || eb.Code != "METHOD_DISABLED" {
		t.Fatalf("password disabled: %d %s", code, body)
	}
	// email=false, guest=false, password=true → registration still works.
	on := methodsEnv(t, MethodFlags{Password: true})
	var sess sessionBody
	code, body = on.post(t, "/api/auth/register", registerBody(regEmail, regUsername, regPassword), &sess)
	if code != 200 || sess.UserID == 0 {
		t.Fatalf("password only: %d %s", code, body)
	}
}

// The store sentinel is still the canonical "duplicate" signal for alternate
// store implementations; pin the helper's behaviour here.
func TestIsRegisterDuplicate(t *testing.T) {
	if !isRegisterDuplicate(store.ErrDuplicate) || !isRegisterDuplicate(fmt.Errorf("wrapped: %w", store.ErrDuplicate)) {
		t.Fatal("store.ErrDuplicate must count as a duplicate")
	}
	if isRegisterDuplicate(store.ErrNotFound) {
		t.Fatal("ErrNotFound must not count as a duplicate")
	}
}
