// Package store defines the per-domain storage interfaces (docs §3.3).
//
// Rule of the house: handler 中出现 SQL 字符串即打回 — store 包外无 SQL.
// Interfaces are deliberately small and per-domain so that components like the
// archiver depend only on MsgReader + ArchiveTarget, and swapping the hot
// store implementation (or its schema) touches no other component.
//
// Ownership of the authorization red line: EVERY method here assumes the
// caller has already enforced membership/permission (dispatcher does
// cache.member.Check before anything enters the write pipeline). Store methods
// are NOT authorization boundaries and must never become ones.
package store

import "context"

// ------------------------------------------------------------ identity domain

// User mirrors identity_users. Status: 0 normal, 1 banned, 2 deletion
// cooling-off, 3 deleted.
type User struct {
	UID           int64
	DisplayName   string
	AvatarMediaID int64
	Status        int
	CreatedAt     int64
	AnonymousAt   int64 // 0 = not anonymized (NULL in DDL; int64 zero sentinel)
}

// Identity mirrors identity_identities; IdValue is the HMAC index value.
type Identity struct {
	IDType    int
	IDValue   string
	UID       int64
	Verified  bool
	CreatedAt int64
}

// Ban mirrors identity_bans. Until=0 means permanent. Level tiers are policy,
// never hardcoded here.
type Ban struct {
	UID       int64
	Level     int
	Reason    string
	Until     int64
	CreatedBy string
	CreatedAt int64
}

// IdentityStore is the identity domain's storage surface.
//
// Red line: lookup by identity is by HMAC'd IdValue ONLY — implementations
// must never accept or store raw identifiers. SetBan trusts the caller for
// authorization (admin chain + RBAC); it only records.
type IdentityStore interface {
	// UpsertUser creates or refreshes a user profile row.
	UpsertUser(ctx context.Context, u *User) error

	// LookupByIdentity resolves (idType, hmacValue) to a uid. Returns a
	// not-found error when absent.
	LookupByIdentity(ctx context.Context, idType int, idValue string) (int64, error)

	// GetUser fetches one user profile; not-found error when absent.
	GetUser(ctx context.Context, uid int64) (*User, error)

	// GetBan returns the currently effective ban for uid, or nil when the
	// user is not banned. Expired bans are treated as absent (and may be
	// lazily ignored — callers re-check Until against now).
	GetBan(ctx context.Context, uid int64) (*Ban, error)

	// SetBan records (or, with Level<=0, lifts) a ban record. Append-style:
	// history rows are kept, effectiveness is derived by expiry.
	SetBan(ctx context.Context, b *Ban) error

	// SearchUsers returns users whose display name matches the keyword
	// (case-insensitive prefix/substring match), excluding banned and
	// deleted accounts. It is the read primitive behind user search
	// (940 op5): without it a client cannot pick anyone to talk to.
	// The result is capped by limit (0 = store default).
	SearchUsers(ctx context.Context, keyword string, limit int) ([]User, error)
}
