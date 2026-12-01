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

// ------------------------------------------------------------- trim (expiry)

// TrimTarget deletes expired rows from ONE whitelisted table. The table name
// is a KEY, never SQL text: implementations map it to a fixed statement
// (like orderSQL does for ORDER BY) and reject anything unknown.
type TrimTarget interface {
	// TrimTable deletes rows of the named table that expired before the
	// cutoff; returns the number of rows removed.
	TrimTable(ctx context.Context, table string, olderThan int64) (int64, error)
}
