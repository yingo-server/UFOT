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

// ------------------------------------------------------------ audit (cold)

// AuditEvent is one append to the audit journal. PrevHash/RecordHash chain
// integrity is computed by the implementation; the caller supplies the
// semantic fields only.
type AuditEvent struct {
	Actor   string // admin/bridge actor id
	Action  string // e.g. "user.ban"
	Subject string // affected resource, e.g. "user:123"
	Detail  []byte // JSONB payload
	At      int64
}

// AuditJournal is the SINGLE write entry point for the audit trail
// (sys.audit_log, INSERT-only + hash chain). Audit reads are NOT here —
// reading is a cursor stream over the log (journalctl semantics), served by
// the admin query layer.
//
// Red line: implementations must never expose UPDATE/DELETE on audit rows.
type AuditJournal interface {
	Append(ctx context.Context, ev AuditEvent) error
}
