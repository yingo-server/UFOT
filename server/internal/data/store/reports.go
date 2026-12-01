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

// ------------------------------------------------------------ reports domain

// ReportStore is the sys_reports write sink (FE-1a #4). Implemented by the
// hot SQLite DB; the admin plane reads the same table.
type ReportStore interface {
	// InsertReport appends one pending report row. reason is an enum,
	// detail is a bounded, caller-sanitised string (ids/enum only — no PII).
	InsertReport(ctx context.Context, reporter, targetMsg, targetUser int64, reason int, detail string, at int64) error
}

type SysStore interface {
	// UpsertFlag stores a feature flag / policy-flag document, bumping its
	// version for incremental frame fan-out.
	UpsertFlag(ctx context.Context, f *Flag) error

	// AllFlags returns every flag, for bridge cold start.
	AllFlags(ctx context.Context) ([]Flag, error)

	// UpsertPresence refreshes a user's presence row (upsert by uid).
	UpsertPresence(ctx context.Context, p *Presence) error

	// GetPresence returns a presence row; zero-value result (offline) when
	// the uid has never been seen is acceptable.
	GetPresence(ctx context.Context, uid int64) (*Presence, error)

	// RateLimitIncr atomically increments the (subject, action, windowStart)
	// bucket and returns the post-increment state. Limit evaluation is the
	// caller's job, driven by policy.
	RateLimitIncr(ctx context.Context, subject, action string, windowStart int64) (*RateWindow, error)

	// GetPenalty returns the active penalty for (subject, penalty) or nil.
	GetPenalty(ctx context.Context, subject, penalty string) (*Penalty, error)

	// SetPenalty upserts (or, with Until<=now semantics chosen by caller,
	// replaces) a penalty row. Durations/levels are policy, not store logic.
	SetPenalty(ctx context.Context, p *Penalty) error
}
