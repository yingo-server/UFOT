package authsvc

// Round-7 P2 regressions:
//   P2-1 magic-link delivery failure must revoke the challenge and answer 5xx.
//   P2-2 captcha fields must be preferred, never concatenated.

import (
	"context"
	"errors"
	"testing"
)

type failingMailer struct{ calls int }

func (m *failingMailer) SendMagicLink(ctx context.Context, email, link string) error {
	m.calls++
	return errors.New("smtp down")
}

type countingCaptcha struct {
	calls int
	last  string
	fail  bool
}

func (c *countingCaptcha) Verify(ctx context.Context, token, remoteIP string) error {
	c.calls++
	c.last = token
	if c.fail {
		return errors.New("denied")
	}
	return nil
}

func TestMagicLinkSendFailureRevokesChallenge(t *testing.T) {
	mailer := &failingMailer{}
	env := newTestEnv(t, func(cfg *Config) {
		cfg.DevOTP = false // force the real mailer path
	})
	env.svc.mailer = mailer

	code, body := env.post(t, "/api/auth/email/link", `{"email":"victim@example.com"}`, nil)
	if code < 500 {
		t.Fatalf("mailer failure must answer 5xx, got %d %s", code, body)
	}
	if mailer.calls != 1 {
		t.Fatalf("mailer calls = %d, want 1", mailer.calls)
	}
	// The challenge must have been revoked: a poll with the (dev-visible)
	// challenge id can never succeed, even with the right token. In non-dev
	// mode we assert the OTP row is gone from the store.
	// errInternal body carries no challenge id; look up the latest OTP row
	// directly by the subject index and assert it is revoked.
	idx := env.svc.idIndex(IDTypeEmail, normalizeEmail("victim@example.com"))
	row, err := env.svc.st.latestOTP(context.Background(), IDTypeEmail, idx)
	if err == nil && !row.Revoked {
		t.Fatalf("latest challenge survived mailer failure (not revoked): %s", shortToken(row.ChallengeID))
	}
}

func TestCaptchaTokenPreferredOverLegacyField(t *testing.T) {
	captcha := &countingCaptcha{}
	env := newTestEnv(t, func(cfg *Config) {
		cfg.DevOTP = false
		cfg.PhoneDailyCap = 10
	})
	env.svc.captcha = captcha
	env.svc.cfg.PhoneHourlyCap = 10

	// First send needs no captcha; the second triggers it. Both fields are
	// supplied: the canonical token must be verified verbatim, not concatenated.
	if code, body := env.post(t, "/api/auth/phone/code", `{"phone":"+8613700000001","captcha_token":"good"}`, nil); code != 200 {
		t.Fatalf("first send: %d %s", code, body)
	}
	env.clock.Advance(120 * 1000000000) // 2 min past resend interval
	code, body := env.post(t, "/api/auth/phone/code",
		`{"phone":"+8613700000001","captcha_token":"good-token","captcha":"legacy"}`, nil)
	if code != 200 {
		t.Fatalf("second send with both captcha fields: %d %s", code, body)
	}
	if captcha.calls != 1 {
		t.Fatalf("captcha verified %d times, want 1", captcha.calls)
	}
	if captcha.last != "good-token" {
		t.Fatalf("captcha token = %q, want %q (no concatenation)", captcha.last, "good-token")
	}
}
