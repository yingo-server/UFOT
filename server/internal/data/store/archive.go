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

// ------------------------------------------------------- archive (cold) source

// ArchiveSource is the COLD side of the archiver: hot rows are copied into
// it. The archiver knows ONLY this interface plus the hot-side ports — swap
// the cold schema, swap one impl.
//
// Red line: an archive source NEVER deletes hot rows. The hot side is
// deleted by a HotPruner (the hot store), after the copy committed.
type ArchiveSource interface {
	// CopyBatch inserts rows into the cold archive idempotently
	// (ON CONFLICT DO NOTHING semantics); returns how many rows were newly
	// moved. Retries must be safe: re-copying a batch must not duplicate.
	CopyBatch(ctx context.Context, rows []HotMsg) (int64, error)
}

// HotPruner is the HOT side of the archiver: it deletes rows from the hot
// store. Only the hot store can implement this — the hot messages live in
// SQLite, so a cold (Postgres) handle must NOT expose a delete-hot method.
//
// The ordering is the archiver's contract: prune only after the copy of
// exactly those rows COMMITTED.
type HotPruner interface {
	// DeleteHotBefore removes hot rows whose sent_at is strictly older than
	// the cutoff; returns the number of rows removed.
	DeleteHotBefore(ctx context.Context, before int64) (int64, error)
}
