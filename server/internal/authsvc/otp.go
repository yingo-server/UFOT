package authsvc

// otp.go: phone OTP and email magic link issue/verify, including the
// anti-SMS-bombing limits of docs/security-spec.md §1.5.2.

import (
	"context"
	"net/http"
	"net/url"
	"time"
)

const magicLinkTTL = 10 * time.Minute

// SMSSender delivers one OTP code. The assembly wires a webhook adapter via
// authsvc.LoadProviders (deploy/providers.example.toml §[providers.sms]); with
// no adapter configured the service still issues challenges (dev builds accept
// the fixed 123456 code) but nothing reaches a handset — fail-closed, no panic.
type SMSSender interface {
	SendOTP(ctx context.Context, phone, code string) error
}

type phoneCodeRequest struct {
	Phone        string `json:"phone"`
	CaptchaToken string `json:"captcha_token,omitempty"`
	// Captcha is accepted as an alias (the password provider sends `captcha`).
	Captcha string `json:"captcha,omitempty"`
}

type phoneVerifyRequest struct {
	Phone       string `json:"phone"`
	Code        string `json:"code"`
	ChallengeID string `json:"challenge_id,omitempty"`
	Token       string `json:"token,omitempty"` // alias for challenge_id
	DeviceID    string `json:"device_id,omitempty"`
}

type emailLinkRequest struct {
	Email        string `json:"email"`
	CaptchaToken string `json:"captcha_token,omitempty"`
	Captcha      string `json:"captcha,omitempty"`
}

type emailPollRequest struct {
	Email       string `json:"email"`
	ChallengeID string `json:"challenge_id,omitempty"`
	Token       string `json:"token,omitempty"`
	DeviceID    string `json:"device_id,omitempty"`
}

// handlePhoneCode issues an OTP challenge for a phone number.
func (s *Service) handlePhoneCode(w http.ResponseWriter, r *http.Request) *apiError {
	if !s.methodAllowed("phone") {
		return errMethodDisabled("phone")
	}
	var req phoneCodeRequest
	if e := s.decode(w, r, &req); e != nil {
		return e
	}
	phone := normalizePhone(req.Phone)
	if !phoneRe.MatchString(phone) {
		return errBadRequest("invalid phone number")
	}
	ctx := r.Context()
	now := s.cfg.Now()
	index := s.idIndex(IDTypePhone, phone)
	ipHash := s.idIndex(IDTypeIP, s.clientIP(r))

	// P2-2: prefer the canonical token; only fall back to the legacy field.
	// Concatenating both ("token"+"legacy") always fails verification when a
	// client supplies both fields (e.g. an upgraded mobile client).
	captchaToken := req.CaptchaToken
	if captchaToken == "" {
		captchaToken = req.Captcha
	}
	if e := s.checkOTPSendAllowed(ctx, IDTypePhone, index, ipHash, captchaToken, now); e != nil {
		return e
	}

	code, err := randomCode()
	if err != nil {
		// 熵源耗尽：绝不回退到可预测 OTP，直接 500。
		s.lg.Error("otp code generation failed", "err", err.Error())
		return errInternal()
	}
	if s.cfg.DevOTP {
		code = devOTPCode
	}
	challengeID, err := newID(challengeIDBytes)
	if err != nil {
		s.lg.Error("otp challenge id generation failed", "err", err.Error())
		return errInternal()
	}
	row := &otpRow{
		ChallengeID: challengeID,
		IDType:      IDTypePhone,
		Subject:     index,
		CodeHash:    s.codeDigest(challengeID, code),
		MaxAttempts: s.cfg.OTPMaxAttempts,
		CreatedAt:   now.UnixMilli(),
		ExpiresAt:   now.Add(s.cfg.OTPTTL).UnixMilli(),
		IPHash:      ipHash,
	}
	if err := s.st.insertOTP(ctx, row); err != nil {
		s.lg.Error("insert otp failed", "err", err.Error())
		return errInternal()
	}
	// 发送失败 ⇒ 请求失败并撤销已插入的 OTP 行（不再 200 假成功）：客户端
	// 收到 challenge_id 却永远等不到短信只会白白消耗重发窗口与日配额。
	if s.sms != nil && !s.cfg.DevOTP {
		sctx, cancel := context.WithTimeout(ctx, 3*time.Second)
		sendErr := s.sms.SendOTP(sctx, phone, code)
		cancel()
		if sendErr != nil {
			s.lg.Error("sms send failed", "sub", subjectShort(index), "err", sendErr.Error())
			if rerr := s.st.revokeOTP(ctx, challengeID); rerr != nil {
				// 撤销失败也如实报 5xx（验证码未送达，challenge 已不可用）。
				s.lg.Error("otp revoke after send failure failed", "challenge", shortToken(challengeID), "err", rerr.Error())
			}
			return errInternal()
		}
	}
	s.lg.Info("otp issued", "type", "phone", "sub", subjectShort(index), "challenge", shortToken(challengeID))
	s.writeJSON(w, http.StatusOK, challengeResponse{
		OK:          true,
		ChallengeID: challengeID,
		Channel:     "sms",
		ExpiresIn:   int64(s.cfg.OTPTTL / time.Second),
		ResendAfter: int64(s.cfg.ResendInterval / time.Second),
	})
	return nil
}

// checkOTPSendAllowed enforces §1.5.2: 60s interval, 5/hour + 10/day per
// number, 5/hour per IP, captcha from the 2nd request of the day, and the
// 24h freeze when a number is hit from >= 3 distinct IPs in 24h.
func (s *Service) checkOTPSendAllowed(ctx context.Context, idType int, index, ipHash, captchaToken string, now time.Time) *apiError {
	if left, err := s.otpFreezeRemaining(ctx, index, penaltyOTPSend); err != nil {
		return errInternal()
	} else if left > 0 {
		return errRateLimited("OTP_FROZEN", left)
	}

	last, err := s.st.lastOTPAt(ctx, idType, index)
	if err != nil {
		return errInternal()
	}
	if last > 0 {
		if elapsed := now.UnixMilli() - last; elapsed < s.cfg.ResendInterval.Milliseconds() {
			return errRateLimited("OTP_RESEND_TOO_SOON", s.cfg.ResendInterval-time.Duration(elapsed)*time.Millisecond)
		}
	}

	daily, err := s.st.countOTPSince(ctx, idType, index, now.Add(-24*time.Hour).UnixMilli())
	if err != nil {
		return errInternal()
	}
	if daily >= s.cfg.PhoneDailyCap {
		return errRateLimited("OTP_DAILY_LIMIT", 24*time.Hour)
	}
	hourly, err := s.st.countOTPSince(ctx, idType, index, now.Add(-time.Hour).UnixMilli())
	if err != nil {
		return errInternal()
	}
	if hourly >= s.cfg.PhoneHourlyCap {
		return errRateLimited("OTP_HOURLY_LIMIT", time.Hour)
	}

	// >= 3 distinct source IPs within the freeze window -> freeze sending 24h
	// (docs §1.5.2). No owner-notification channel exists in this service;
	// the freeze itself is enforced below.
	distinct, err := s.st.countOTPDistinctIPsSince(ctx, idType, index, now.Add(-s.cfg.FreezeWindow).UnixMilli())
	if err != nil {
		return errInternal()
	}
	if distinct >= s.cfg.FreezeDistinctIPs {
		until := now.Add(24 * time.Hour)
		if err := s.sys.SetPenalty(ctx, penaltyFor(index, penaltyOTPSend, until.Unix())); err != nil {
			s.lg.Warn("freeze otp failed", "err", err.Error())
		}
		s.lg.Warn("otp send frozen: too many source IPs", "sub", subjectShort(index), "ips", distinct)
		return errRateLimited("OTP_FROZEN", 24*time.Hour)
	}

	ipCount, err := s.st.countOTPByIPSince(ctx, ipHash, now.Add(-time.Hour).UnixMilli())
	if err != nil {
		return errInternal()
	}
	if ipCount >= s.cfg.IPHourlyCap {
		return errRateLimited("IP_RATE_LIMIT", time.Hour)
	}

	// Captcha from the 2nd request of the last 24h (§1.5.2 红线).
	if daily >= 1 {
		if captchaToken == "" {
			return &apiError{Status: http.StatusBadRequest, Code: "CAPTCHA_REQUIRED", Message: "captcha required"}
		}
		if s.cfg.DevOTP {
			// Dev builds have no captcha provider; any non-empty token passes.
			return nil
		}
		if s.captcha == nil {
			// Fail closed: never silently accept an unverifiable captcha.
			return &apiError{Status: http.StatusBadRequest, Code: "CAPTCHA_REQUIRED", Message: "captcha verification is not configured"}
		}
		if err := s.captcha.Verify(ctx, captchaToken, ""); err != nil {
			return &apiError{Status: http.StatusBadRequest, Code: "CAPTCHA_INVALID", Message: "captcha verification failed"}
		}
	}
	return nil
}

// handlePhoneVerify exchanges an OTP for a session (auto-registers on first use).
func (s *Service) handlePhoneVerify(w http.ResponseWriter, r *http.Request) *apiError {
	if !s.methodAllowed("phone") {
		return errMethodDisabled("phone")
	}
	var req phoneVerifyRequest
	if e := s.decode(w, r, &req); e != nil {
		return e
	}
	phone := normalizePhone(req.Phone)
	if !phoneRe.MatchString(phone) {
		return errBadRequest("invalid phone number")
	}
	if req.Code == "" {
		return errBadRequest("code required")
	}
	ctx := r.Context()
	index := s.idIndex(IDTypePhone, phone)
	callerHash := s.idIndex(IDTypeIP, s.clientIP(r))
	// Verify lock is scoped to the CALLER, never to the account: a lock on the
	// subject let anyone who knew a phone number freeze that account's login
	// (round-7 P1). otpFreezeRemaining(index, penaltyOTPVerify) is kept for
	// rows written by older builds; new failures only set penaltyOTPVerifyIP.
	if left, err := s.otpFreezeRemaining(ctx, index, penaltyOTPVerify); err != nil {
		return errInternal()
	} else if left > 0 {
		return errRateLimited("OTP_VERIFY_LOCKED", left)
	}

	challengeID := req.ChallengeID
	if challengeID == "" {
		challengeID = req.Token
	}
	var row *otpRow
	var err error
	if challengeID != "" {
		row, err = s.st.otp(ctx, challengeID)
	} else {
		row, err = s.st.latestOTP(ctx, IDTypePhone, index)
		// The "latest challenge" fallback is only valid for the source IP that
		// requested it. Without this guard any caller could present wrong
		// codes against a victim's newest challenge and burn it.
		if err == nil && row.IPHash != callerHash {
			row = nil
		}
	}
	if err != nil || row == nil {
		// Unknown challenge: same answer as a wrong code (no existence oracle).
		return errUnauthorized("OTP_INVALID")
	}
	if row.IDType != IDTypePhone || row.Subject != index {
		return errUnauthorized("OTP_INVALID")
	}
	if e := s.verifyOTP(ctx, row, req.Code, callerHash); e != nil {
		return e
	}

	deviceID := req.DeviceID
	uid, isNew, name, e := s.resolveUser(ctx, IDTypePhone, phone, true, "")
	if e != nil {
		return e
	}
	if e := s.checkBan(ctx, uid); e != nil {
		return e
	}
	deviceID, e = s.bindDevice(ctx, deviceID, uid, "phone")
	if e != nil {
		return e
	}
	s.lg.Info("login ok", "method", "phone", "uid", uid, "new", isNew)
	return s.issueSession(w, ctx, uid, deviceID, "", false, isNew, name)
}

// verifyOTP performs the constant-time compare plus single-use consume. Wrong
// codes are counted per CALLER IP (not per subject): the 5th wrong attempt
// locks the caller for VerifyLock, while the challenge itself is still revoked
// after MaxAttempts total misses so a known challenge id cannot be brute
// forced. A caller-scoped lock cannot freeze the account for its real owner.
func (s *Service) verifyOTP(ctx context.Context, row *otpRow, code, callerHash string) *apiError {
	now := s.cfg.Now()
	callerSubject := ipSubject(callerHash)
	if left, err := s.otpFreezeRemaining(ctx, callerSubject, penaltyOTPVerifyIP); err != nil {
		return errInternal()
	} else if left > 0 {
		return errRateLimited("OTP_VERIFY_LOCKED", left)
	}
	if row.Revoked || row.Attempts >= row.MaxAttempts {
		return errUnauthorized("OTP_LOCKED")
	}
	if row.ExpiresAt <= now.UnixMilli() {
		return errUnauthorized("OTP_EXPIRED")
	}
	if !hmacEqual(row.CodeHash, s.codeDigest(row.ChallengeID, code)) {
		if err := s.st.incrOTPAttempts(ctx, row.ChallengeID); err != nil {
			s.lg.Warn("otp attempt counter failed", "err", err.Error())
		}
		// Per-caller failure counter (window_start = 0: one cumulative bucket,
		// reset on a successful verification from the same caller).
		var count int64
		if win, cerr := s.sys.RateLimitIncr(ctx, callerSubject, actionOTPVerifyFail, 0); cerr != nil {
			s.lg.Warn("otp caller counter failed", "err", cerr.Error())
		} else if win != nil {
			count = win.Count
		}
		if count >= int64(row.MaxAttempts) {
			until := now.Add(s.cfg.VerifyLock).Unix()
			if err := s.sys.SetPenalty(ctx, penaltyFor(callerSubject, penaltyOTPVerifyIP, until)); err != nil {
				s.lg.Warn("otp caller penalty failed", "err", err.Error())
			}
			// Fresh budget after the lock expires; the penalty row is what
			// enforces the lock, the counter only counts toward it.
			if err := s.st.resetCounter(ctx, callerSubject, actionOTPVerifyFail); err != nil {
				s.lg.Warn("otp caller counter reset failed", "err", err.Error())
			}
			s.lg.Warn("otp verify locked for caller after max attempts",
				"sub", subjectShort(row.Subject))
			return errRateLimited("OTP_LOCKED", s.cfg.VerifyLock)
		}
		return errUnauthorized("OTP_INVALID")
	}
	ok, err := s.st.consumeOTP(ctx, row.ChallengeID, now.UnixMilli())
	if err != nil {
		return errInternal()
	}
	if !ok {
		return errUnauthorized("OTP_USED")
	}
	// A successful verification clears the caller's failure budget.
	if err := s.st.resetCounter(ctx, callerSubject, actionOTPVerifyFail); err != nil {
		s.lg.Warn("otp caller counter reset failed", "err", err.Error())
	}
	return nil
}

// handleEmailLink issues a magic-link challenge. Without a configured Mailer
// nothing is delivered (fail-closed); dev mode returns the link in the body.
func (s *Service) handleEmailLink(w http.ResponseWriter, r *http.Request) *apiError {
	if !s.methodAllowed("email") {
		return errMethodDisabled("email")
	}
	var req emailLinkRequest
	if e := s.decode(w, r, &req); e != nil {
		return e
	}
	email := normalizeEmail(req.Email)
	if !emailRe.MatchString(email) {
		return errBadRequest("invalid email")
	}
	ctx := r.Context()
	now := s.cfg.Now()
	index := s.idIndex(IDTypeEmail, email)
	ipHash := s.idIndex(IDTypeIP, s.clientIP(r))
	captchaToken := req.CaptchaToken
	if captchaToken == "" {
		captchaToken = req.Captcha
	}
	if e := s.checkOTPSendAllowed(ctx, IDTypeEmail, index, ipHash, captchaToken, now); e != nil {
		return e
	}

	challengeID, err := newID(challengeIDBytes)
	if err != nil {
		s.lg.Error("magic link challenge id generation failed", "err", err.Error())
		return errInternal()
	}
	token, err := newSecret(magicLinkTokenBytes)
	if err != nil {
		s.lg.Error("magic link token generation failed", "err", err.Error())
		return errInternal()
	}
	row := &otpRow{
		ChallengeID: challengeID,
		IDType:      IDTypeEmail,
		Subject:     index,
		CodeHash:    s.codeDigest(challengeID, token),
		MaxAttempts: s.cfg.OTPMaxAttempts,
		CreatedAt:   now.UnixMilli(),
		ExpiresAt:   now.Add(magicLinkTTL).UnixMilli(),
		IPHash:      ipHash,
	}
	if err := s.st.insertOTP(ctx, row); err != nil {
		s.lg.Error("insert magic link failed", "err", err.Error())
		return errInternal()
	}
	link := s.magicLink(challengeID, token)
	// P2-1: mirror the SMS path — a delivery failure must revoke the stored
	// challenge and answer 5xx. Returning 200 with an undeliverable challenge
	// burns the resend/quota window and occupies the subject's latestOTP slot.
	if s.mailer != nil {
		mctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		sendErr := s.mailer.SendMagicLink(mctx, email, link)
		cancel()
		if sendErr != nil {
			s.lg.Error("magic link send failed", "sub", subjectShort(index), "err", sendErr.Error())
			if rerr := s.st.revokeOTP(ctx, challengeID); rerr != nil {
				s.lg.Error("magic link revoke after send failure failed", "challenge", shortToken(challengeID), "err", rerr.Error())
			}
			return errInternal()
		}
	}
	s.lg.Info("magic link issued", "sub", subjectShort(index), "challenge", shortToken(challengeID))
	resp := challengeResponse{
		OK:          true,
		ChallengeID: challengeID,
		Channel:     "email",
		ExpiresIn:   int64(magicLinkTTL / time.Second),
		ResendAfter: int64(s.cfg.ResendInterval / time.Second),
	}
	if s.cfg.DevOTP {
		resp.Link = link
		resp.Hint = "dev mode: use the returned link"
	}
	s.writeJSON(w, http.StatusOK, resp)
	return nil
}

// magicLink builds the SPA landing URL. It deliberately carries no email
// address (URLs end up in logs/history; security-spec §5.3).
func (s *Service) magicLink(challengeID, token string) string {
	base := s.cfg.PublicOrigin
	if base == "" {
		base = ""
	}
	q := url.Values{}
	q.Set("email_challenge", challengeID)
	q.Set("token", token)
	return base + "/login?" + q.Encode()
}

// handleEmailPoll answers either "pending" (202) or the session, once the
// magic link token is presented.
func (s *Service) handleEmailPoll(w http.ResponseWriter, r *http.Request) *apiError {
	if !s.methodAllowed("email") {
		return errMethodDisabled("email")
	}
	var req emailPollRequest
	if e := s.decode(w, r, &req); e != nil {
		return e
	}
	email := normalizeEmail(req.Email)
	if !emailRe.MatchString(email) {
		return errBadRequest("invalid email")
	}
	ctx := r.Context()
	index := s.idIndex(IDTypeEmail, email)
	callerHash := s.idIndex(IDTypeIP, s.clientIP(r))
	challengeID := req.ChallengeID
	token := req.Token
	var row *otpRow
	var err error
	if challengeID != "" {
		row, err = s.st.otp(ctx, challengeID)
	} else {
		row, err = s.st.latestOTP(ctx, IDTypeEmail, index)
		// Same guard as phone verify: the id-less fallback only works for the
		// IP that requested the challenge, so a third party who knows the
		// address cannot burn the victim's magic link with wrong tokens.
		if err == nil && row.IPHash != callerHash {
			row = nil
		}
	}
	if err != nil || row == nil || row.Subject != index {
		return s.writePending(w)
	}
	if row.ConsumedAt != 0 {
		return errUnauthorized("EMAIL_TOKEN_USED")
	}
	if token == "" {
		return s.writePending(w)
	}
	if e := s.verifyOTP(ctx, row, token, callerHash); e != nil {
		// Never reveal challenge state to an unauthenticated poller: expired /
		// revoked / wrong token all look like "still pending".
		return s.writePending(w)
	}
	deviceID := req.DeviceID
	uid, isNew, name, e := s.resolveUser(ctx, IDTypeEmail, email, true, "")
	if e != nil {
		return e
	}
	if e := s.checkBan(ctx, uid); e != nil {
		return e
	}
	deviceID, e = s.bindDevice(ctx, deviceID, uid, "email")
	if e != nil {
		return e
	}
	s.lg.Info("login ok", "method", "email", "uid", uid, "new", isNew)
	return s.issueSession(w, ctx, uid, deviceID, "", false, isNew, name)
}

// writePending is the "magic link not clicked yet" answer.
//
// Status choice: 409 Conflict, NOT 202. The client's shared helper
// (createHttpAuthApi) only raises AuthError for !response.ok, and
// EmailAuthProvider.verify documents "未点击链接时 → AuthError(code=PENDING)".
// A 202 would be treated as a success and then fail mapAuthSession with
// BAD_RESPONSE instead of the retryable PENDING the UI expects.
func (s *Service) writePending(w http.ResponseWriter) *apiError {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusConflict)
	_ = jsonEncode(w, errBody{Status: "pending", Code: "PENDING", Error: "pending"})
	return nil
}
