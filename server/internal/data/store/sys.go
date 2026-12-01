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

// ---------------------------------------------------------------- sys domain

// Presence mirrors sys_presence.
type Presence struct {
	UID      int64
	Online   bool
	LastSeen int64
}

// Flag mirrors sys_feature_flags (972 flag chain = policy-as-flag storage).
type Flag struct {
	Key     string
	Value   string // JSON
	Version int
}

// RateWindow is a fixed-window counter result.
type RateWindow struct {
	Subject      string
	Action       string
	WindowStart  int64
	Count        int64
	WindowLength int64 // seconds, supplied by caller (policy)
}

// Penalty mirrors sys_rate_limit_penalty (e.g. subject-wide cooldowns).
type Penalty struct {
	Subject string
	Penalty string // e.g. "msg", "login"
	Until   int64
}

// SysStore is the system domain's storage surface.
//
// Red line: RateLimitIncr is ONLY a counter primitive. Whether a count is
// "too many" is decided by the caller reading policy — never by the store.
