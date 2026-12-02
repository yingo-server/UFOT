package service

import (
	"context"
	"testing"
	"time"

	"github.com/yingo-server/UFOT/server/internal/admin/identity"
	"github.com/yingo-server/UFOT/server/internal/data/store"
)

// slideRepo is a minimal in-memory SessionRepository for the sliding-renewal test.
type slideRepo struct {
	s       *AdminSession
	touched []int64
}

func (r *slideRepo) CreateSession(_ context.Context, s *AdminSession) error {
	r.s = s
	return nil
}
func (r *slideRepo) GetSession(_ context.Context, sid string) (*AdminSession, error) {
	if r.s == nil || r.s.SID != sid {
		return nil, store.ErrNotFound
	}
	cp := *r.s
	return &cp, nil
}
func (r *slideRepo) DeleteSession(_ context.Context, _ string) error { r.s = nil; return nil }
func (r *slideRepo) TouchSession(_ context.Context, _ string, expiresAt int64) error {
	r.touched = append(r.touched, expiresAt)
	if r.s != nil {
		r.s.ExpiresAt = expiresAt
	}
	return nil
}
func (r *slideRepo) DeleteExpired(_ context.Context, _ int64) (int64, error) { return 0, nil }

type slideAdminRepo struct{}

func (slideAdminRepo) GetAdminByUsername(_ context.Context, _ string) (*AdminAccount, error) {
	return nil, store.ErrNotFound
}
func (slideAdminRepo) GetAdmin(_ context.Context, id int64) (*AdminAccount, error) {
	return &AdminAccount{ID: id, Username: "admin", Role: int(identity.RoleSuper)}, nil
}

// TestResolveSlidingRenewal locks 5.17: every successful Resolve extends the
// session expiry to now+SessionTTL, and the returned Admin carries the new
// expiry. Without TouchSession in the port/repo, this test cannot compile.
func TestResolveSlidingRenewal(t *testing.T) {
	now := time.Unix(1700000000, 0)
	repo := &slideRepo{s: &AdminSession{
		SID: tokenHash("token-1"), AdminID: 7,
		ExpiresAt: now.Add(5 * time.Minute).Unix(), CSRF: "csrf-1",
	}}
	svc := NewAuthService(slideAdminRepo{}, repo, nil, AuthConfig{
		SessionTTL:  15 * time.Minute,
		RequireTOTP: false,
		Now:         func() time.Time { return now },
	})
	got, err := svc.Resolve(context.Background(), "token-1")
	if err != nil {
		t.Fatalf("Resolve: %v", err)
	}
	want := now.Add(15 * time.Minute).Unix()
	if len(repo.touched) != 1 || repo.touched[0] != want {
		t.Fatalf("TouchSession called with %v, want [%d]", repo.touched, want)
	}
	if got.ExpiresAt != want {
		t.Fatalf("Admin.ExpiresAt = %d, want %d", got.ExpiresAt, want)
	}
	if repo.s.ExpiresAt != want {
		t.Fatalf("stored session expiry = %d, want %d", repo.s.ExpiresAt, want)
	}
	// 第二次解析继续续期（不累积：仍是 now+TTL）
	if _, err := svc.Resolve(context.Background(), "token-1"); err != nil {
		t.Fatalf("second Resolve: %v", err)
	}
	if len(repo.touched) != 2 || repo.touched[1] != want {
		t.Fatalf("second TouchSession called with %v, want [%d,%d]", repo.touched, want, want)
	}
}
