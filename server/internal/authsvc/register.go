package authsvc

// register.go: the email + username + password registration endpoint.
//
// This is the atomic counterpart of the two-step "magic link → password/set"
// flow: one request creates the user, both identity rows (email + username)
// and the Argon2id credential. On success it answers with the SAME login
// session object and access-token cookie as POST /api/auth/password, so no
// follow-up login is required. That choice matches the existing architecture:
// every login endpoint funnels through issueSession (handlers.go:106,
// otp.go:422), the client's Session contract is shared (tokens.go:15), and the
// frontend login form expects a Session back from one call. Returning
// "registered, log in now" would introduce a second UI state and an extra
// round trip that no existing client handles.
//
// Surface rule: registration is gated ONLY by auth.methods.password. It is
// deliberately NOT gated by email (that switch controls the magic-link
// endpoints only) or guest. A deployment that enables password login gets a
// working self-service registration; password=false rejects before parsing
// the body with the standard 403 METHOD_DISABLED.

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/mattn/go-sqlite3"

	"github.com/yingo-server/UFOT/server/internal/data/store"
)

// Per-IP account-creation counters (sys_rate_limit windows, truncated to the
// hour / UTC day). Actions live next to the endpoint that owns them.
const (
	actionRegisterHourly = "register_hour"
	actionRegisterDaily  = "register_day"
	actionGuestHourly    = "guest_hour"
	actionGuestDay       = "guest_day"
)

const (
	registerMaxUsernameRunes = 32
	registerMaxPasswordBytes = 1024
)

type registerRequest struct {
	Email    string `json:"email"`
	Username string `json:"username"`
	Password string `json:"password"`
	DeviceID string `json:"device_id,omitempty"`
	// Captcha fields mirror the password/OTP request contract. They are only
	// required when a captcha verifier is configured AND this IP has already
	// created an account in the last 24h.
	CaptchaToken string `json:"captcha_token,omitempty"`
	Captcha      string `json:"captcha,omitempty"`
}

// errConflict builds the 409 used for an identifier that is already claimed.
func errConflict(code, message string) *apiError {
	return &apiError{Status: http.StatusConflict, Code: code, Message: message}
}

// validUsername enforces the register-specific username rule: after trim,
// 1..32 characters. The *login* account classifier uses usernameRe
// (3..32 [a-z0-9_.-]) so that phone/email/username cannot be confused;
// registration stays inside that alphabet so the registered username is
// actually usable as a password-login account (classifyAccount → IDTypeUsername).
func validateRegisterUsername(raw string) (string, bool) {
	u := strings.TrimSpace(raw)
	n := utf8.RuneCountInString(u)
	if n < 1 || n > registerMaxUsernameRunes {
		return u, false
	}
	if !usernameRe.MatchString(normalizeUsername(u)) {
		return u, false
	}
	return u, true
}

// handleRegister creates a password account from email + username + password.
//
//	POST /api/auth/register
//	{"email":"a@b.com","username":"alice","password":"at-least-10-chars","device_id":"..."?}
//
//	200 <session object> + Set-Cookie: access_token=...   (same as /api/auth/password)
//	400 BAD_REQUEST | INVALID_EMAIL | INVALID_USERNAME | WEAK_PASSWORD
//	403 METHOD_DISABLED (auth.methods.password = false)
//	409 EMAIL_TAKEN | USERNAME_TAKEN
//	500 INTERNAL
func (s *Service) handleRegister(w http.ResponseWriter, r *http.Request) *apiError {
	if !s.methodAllowed("password") {
		return errMethodDisabled("password")
	}
	var req registerRequest
	if e := s.decode(w, r, &req); e != nil {
		return e
	}

	// emailRe is the same validator used by classifyAccount (login.go:34)
	// and the magic-link handlers (otp.go:291,366), via the same normalizer.
	email := normalizeEmail(req.Email)
	if !emailRe.MatchString(email) {
		return &apiError{Status: http.StatusBadRequest, Code: "INVALID_EMAIL", Message: "invalid email"}
	}
	username, ok := validateRegisterUsername(req.Username)
	if !ok {
		return &apiError{Status: http.StatusBadRequest, Code: "INVALID_USERNAME",
			Message: "username must be 3-32 characters of a-z, 0-9, '.', '_' or '-'"}
	}
	// minPasswordLen / argon2id are the existing password policy
	// (authsvc.go:73, handlers.go:167, authn/argon2.go:14).
	if utf8.RuneCountInString(req.Password) < minPasswordLen {
		return &apiError{Status: http.StatusBadRequest, Code: "WEAK_PASSWORD",
			Message: "password must be at least 10 characters"}
	}
	if len(req.Password) > registerMaxPasswordBytes {
		return errBadRequest("password too long")
	}
	ctx := r.Context()
	emailIndex := s.idIndex(IDTypeEmail, email)
	usernameIndex := s.idIndex(IDTypeUsername, normalizeUsername(username))

	// Per-IP quota/captcha runs BEFORE any identity lookup: existing-email /
	// username probes must consume the same budget and cannot be used as an
	// unthrottled account-existence oracle.
	ipHash := s.idIndex(IDTypeIP, s.clientIP(r))
	captchaToken := req.CaptchaToken
	if captchaToken == "" {
		captchaToken = req.Captcha
	}
	if e := s.checkRegisterAllowed(ctx, ipHash, captchaToken, s.cfg.Now()); e != nil {
		return e
	}

	// Resolve existing identifiers before hashing or creating anything. Do not
	// reveal ban state here: a taken email (including a banned one) gets the
	// same generic EMAIL_TAKEN conflict; ban status is only revealed after
	// successful credential verification on the login endpoint.
	if _, err := s.ident.LookupByIdentity(ctx, IDTypeEmail, emailIndex); err == nil {
		return errConflict("EMAIL_TAKEN", "email already registered")
	} else if !errors.Is(err, store.ErrNotFound) {
		s.lg.Error("register: email lookup failed", "err", err.Error())
		return errInternal()
	}
	if _, err := s.ident.LookupByIdentity(ctx, IDTypeUsername, usernameIndex); err == nil {
		return errConflict("USERNAME_TAKEN", "username already registered")
	} else if !errors.Is(err, store.ErrNotFound) {
		s.lg.Error("register: username lookup failed", "err", err.Error())
		return errInternal()
	}

	hash, err := s.hasher.Hash(req.Password)
	if err != nil {
		s.lg.Error("hash password failed", "err", err.Error())
		return errInternal()
	}

	uid, e := s.createPasswordAccount(ctx, username, emailIndex, usernameIndex, hash, s.cfg.Now().Unix())
	if e != nil {
		return e
	}

	deviceID, e := s.bindDevice(ctx, req.DeviceID, uid, "password")
	if e != nil {
		return e
	}
	s.lg.Info("login ok", "method", "register", "uid", uid)
	return s.issueSession(w, ctx, uid, deviceID, "", false, true, username)
}

// checkRegisterAllowed bounds self-service account creation per source IP and,
// when a captcha verifier is configured, requires a captcha from the second
// account created by that IP within 24h. Registration previously had no
// limiter at all, so a script could mint unlimited users (round-7 P1).
func (s *Service) checkRegisterAllowed(ctx context.Context, ipHash, captchaToken string, now time.Time) *apiError {
	subject := ipSubject(ipHash)
	hourly, err := s.sys.RateLimitIncr(ctx, subject, actionRegisterHourly, now.Truncate(time.Hour).Unix())
	if err != nil {
		s.lg.Error("register hourly counter failed", "err", err.Error())
		return errInternal()
	}
	daily, err := s.sys.RateLimitIncr(ctx, subject, actionRegisterDaily, now.Truncate(24*time.Hour).Unix())
	if err != nil {
		s.lg.Error("register daily counter failed", "err", err.Error())
		return errInternal()
	}
	if hourly.Count > int64(s.cfg.RegisterIPHourlyCap) {
		return errRateLimited("REGISTER_RATE_LIMIT", time.Hour)
	}
	if daily.Count > int64(s.cfg.RegisterIPDailyCap) {
		return errRateLimited("REGISTER_RATE_LIMIT", 24*time.Hour)
	}
	// Captcha from the 2nd creation of the day, only when a verifier is wired
	// (without one, the per-IP quotas above are the enforcement).
	if daily.Count >= 2 && s.captcha != nil {
		if captchaToken == "" {
			return &apiError{Status: http.StatusBadRequest, Code: "CAPTCHA_REQUIRED", Message: "captcha required"}
		}
		if err := s.captcha.Verify(ctx, captchaToken, ""); err != nil {
			return &apiError{Status: http.StatusBadRequest, Code: "CAPTCHA_INVALID", Message: "captcha verification failed"}
		}
	}
	return nil
}

// checkGuestAllowed bounds new guest account creation per source IP using the
// same hourly/daily caps as registration. Reuse of an existing guest device is
// not counted (the caller checks lookup first).
func (s *Service) checkGuestAllowed(ctx context.Context, ipHash, captchaToken string, now time.Time) *apiError {
	subject := ipSubject(ipHash)
	hourly, err := s.sys.RateLimitIncr(ctx, subject, actionGuestHourly, now.Truncate(time.Hour).Unix())
	if err != nil {
		s.lg.Error("guest hourly counter failed", "err", err.Error())
		return errInternal()
	}
	daily, err := s.sys.RateLimitIncr(ctx, subject, actionGuestDay, now.Truncate(24*time.Hour).Unix())
	if err != nil {
		s.lg.Error("guest daily counter failed", "err", err.Error())
		return errInternal()
	}
	if hourly.Count > int64(s.cfg.RegisterIPHourlyCap) || daily.Count > int64(s.cfg.RegisterIPDailyCap) {
		return errRateLimited("GUEST_RATE_LIMIT", time.Hour)
	}
	// Captcha from the 2nd new guest of the day when a verifier is wired.
	if daily.Count >= 2 && s.captcha != nil {
		if captchaToken == "" {
			return &apiError{Status: http.StatusBadRequest, Code: "CAPTCHA_REQUIRED", Message: "captcha required"}
		}
		if err := s.captcha.Verify(ctx, captchaToken, ""); err != nil {
			return &apiError{Status: http.StatusBadRequest, Code: "CAPTCHA_INVALID", Message: "captcha verification failed"}
		}
	}
	return nil
}

// createPasswordAccount inserts the user, both identity rows and the credential
// in one transaction. A collision on either identity is reported as a 409 with
// a field-specific code; the transaction is rolled back so a username clash
// never leaves an orphaned user/email row behind.
func (s *Service) createPasswordAccount(ctx context.Context, displayName, emailIndex, usernameIndex, hash string, now int64) (int64, *apiError) {
	tx, err := s.st.db.BeginTx(ctx, nil)
	if err != nil {
		s.lg.Error("register: begin tx failed", "err", err.Error())
		return 0, errInternal()
	}
	defer func() { _ = tx.Rollback() }()

	res, err := tx.ExecContext(ctx, insertUserSQL, displayName, now)
	if err != nil {
		s.lg.Error("register: insert user failed", "err", err.Error())
		return 0, errInternal()
	}
	uid, err := res.LastInsertId()
	if err != nil {
		s.lg.Error("register: user id failed", "err", err.Error())
		return 0, errInternal()
	}
	identities := []struct {
		code  string
		msg   string
		type_ int
		index string
	}{
		{"EMAIL_TAKEN", "email already registered", IDTypeEmail, emailIndex},
		{"USERNAME_TAKEN", "username already registered", IDTypeUsername, usernameIndex},
	}
	for _, id := range identities {
		_, err = tx.ExecContext(ctx, linkIdentitySQL, id.type_, id.index, uid, 1, now)
		if err == nil {
			continue
		}
		if isRegisterDuplicate(err) {
			return 0, errConflict(id.code, id.msg)
		}
		s.lg.Error("register: link identity failed", "err", err.Error())
		return 0, errInternal()
	}
	if _, err = tx.ExecContext(ctx, upsertCredentialSQL, uid, hash, now); err != nil {
		s.lg.Error("register: store credential failed", "err", err.Error())
		return 0, errInternal()
	}
	if err = tx.Commit(); err != nil {
		s.lg.Error("register: commit failed", "err", err.Error())
		return 0, errInternal()
	}
	return uid, nil
}

// isRegisterDuplicate recognises the SQLite UNIQUE/PK violation of
// identity_identities(id_type, id_value) (0001_init.sql:17). Driver errors are
// matched locally so authsvc does not depend on a specific store implementation;
// store.ErrDuplicate is honoured too for alternate stores.
func isRegisterDuplicate(err error) bool {
	if errors.Is(err, store.ErrDuplicate) {
		return true
	}
	var se sqlite3.Error
	if errors.As(err, &se) {
		return se.Code == sqlite3.ErrConstraint &&
			(se.ExtendedCode == sqlite3.ErrConstraintUnique || se.ExtendedCode == sqlite3.ErrConstraintPrimaryKey)
	}
	return false
}
