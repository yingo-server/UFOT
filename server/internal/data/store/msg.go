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

// ---------------------------------------------------------------- msg domain

// PendingMsg is a message that has passed dedupguard and been assigned its seq
// range by seqalloc, awaiting flusher's group commit. Fields align 1:1 with
// msg_messages_hot columns.
type PendingMsg struct {
	MsgID       int64 // snowflake, assigned before flush
	Cid         int64
	Seq         int64
	SenderID    int64
	ClientMsgID string // dedup key; UNIQUE(cid,sender_id,client_msg_id)
	Content     []byte // Envelope payload verbatim; store never parses it
	SentAt      int64
	// Recalled mirrors msg_messages_hot.recalled: 0 = not recalled, else the
	// unix-second timestamp of the recall. The live downlink carries it so a
	// member that was offline during the recall still sees the tombstone.
	Recalled int64
	// MediaIDs lists the media this message references, extracted by the
	// DOMAIN layer from the payload (the store never parses content).
	//
	// When set, the commit transaction maintains the media reference chain
	// atomically with the row: one sys_media_refs row per (media_id, cid)
	// and a +1 on media_media.ref_count for every NEWLY created ref. Because
	// the message insert and the ref bookkeeping share one transaction and
	// UNIQUE(cid, sender_id, client_msg_id) makes the insert idempotent, the
	// counter can never drift from "number of conversations referencing the
	// media" — a crash either commits both or neither.
	MediaIDs []string
}

// HotMsg is a message row read from the hot store. Content is opaque bytes;
// interpretation belongs to the envelope layer.
type HotMsg struct {
	MsgID       int64
	Cid         int64
	Seq         int64
	SenderID    int64
	ClientMsgID string
	Content     []byte
	SentAt      int64
	Edited      int64
	Recalled    int64
}

// MsgWriter is the hot write path, used by flusher (group commit) and seqalloc.
//
// Red line: AppendMessages performs NO membership checks — dispatcher/cache
// checked membership before the batch entered the pipeline. It is a single
// transaction per batch: all rows or none, acks hang off the commit.
type MsgWriter interface {
	// AppendMessages inserts a batch in one transaction. Partial inserts are
	// rolled back. Idempotency conflicts (duplicate cid,sender,client_msg_id)
	// return the existing rows as a conflict error, not a hard failure.
	AppendMessages(ctx context.Context, batch []PendingMsg) error

	// AllocateSeq atomically reserves the next n sequence numbers for cid and
	// returns the inclusive start (range = [start, start+n-1]). Implemented as
	// UPDATE conv_seq ... RETURNING; must be safe under concurrent writers.
	AllocateSeq(ctx context.Context, cid int64, n int) (start int64, err error)

	// MarkRecalled soft-deletes one hot message: sets recalled = at (unix sec)
	// when the (cid, msg_id, sender_id) row exists and is not already
	// recalled. Returns the matched row (or ErrNotFound). Authorization and
	// the time window are domain logic ABOVE the store — this is mechanism.
	MarkRecalled(ctx context.Context, cid, msgID, senderID, at int64) (*HotMsg, error)

	// MarkEdited soft-updates one hot message's content (FE-1a #1): rewrites
	// content and sets edited = at (unix sec) when the (cid, msg_id,
	// sender_id) row exists and is not recalled/already-edited-guarded by the
	// caller. Returns the matched row (or ErrNotFound). Authorization (sender
	// himself) and the time window are domain logic ABOVE the store.
	MarkEdited(ctx context.Context, cid, msgID, senderID int64, content []byte, at int64) (*HotMsg, error)
}

// MsgReader is the hot read path, used by readrouter and archiver.
type MsgReader interface {
	// ReadHot returns up to limit messages of cid ordered by seq.
	// asc=false (typical paging): rows with seq < beforeSeq, descending.
	// asc=true: rows with seq > beforeSeq, ascending (catch-up sync).
	// beforeSeq <= 0 means "no cursor" (from the respective end).
	ReadHot(ctx context.Context, cid int64, beforeSeq int64, limit int, asc bool) ([]HotMsg, error)

	// FirstSeqAfter returns the smallest seq in cid strictly greater than
	// since, or 0 when no such row exists. Used to locate archive/dedup
	// resume points.
	FirstSeqAfter(ctx context.Context, cid int64, since int64) (int64, error)
}

// DedupLookup is an OPTIONAL MsgReader capability: a point lookup by the
// idempotency key. It exists because the durable dedup layer must answer
// "which row does this retried client_msg_id belong to?" EXACTLY — a keyset
// scan filtered only by sender would replay the wrong ack as soon as the
// sender has more than one message in the window.
//
// Callers type-assert; a reader without it must fall back to a scan that
// filters on client_msg_id (never on sender alone).
type DedupLookup interface {
	// FindByClientMsgID returns the row for (cid, sender, client_msg_id),
	// or store.ErrNotFound when the key does not exist.
	FindByClientMsgID(ctx context.Context, cid, sender int64, clientMsgID string) (*HotMsg, error)
}
