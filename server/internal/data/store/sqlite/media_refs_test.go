package sqlite

import (
	"context"
	"errors"
	"testing"

	"github.com/yingo-server/UFOT/server/internal/data/store"
)

// mkMedia inserts a minimal usable media row owned by uid and returns its id.
func mkMedia(t *testing.T, db *DB, uid int64, id string) {
	t.Helper()
	err := db.Insert(context.Background(), &store.Media{
		MediaID: id, UID: uid, MType: 1, Name: "a.png", Size: 10,
		Mime: "image/png", Status: 1, SHA256: "sha-" + id, CreatedAt: 100,
	})
	if err != nil {
		t.Fatalf("insert media %s: %v", id, err)
	}
}

func mediaRefCount(t *testing.T, db *DB, id string) int64 {
	t.Helper()
	var n int64
	if err := db.QueryRowContext(context.Background(),
		`SELECT ref_count FROM media_media WHERE media_id = ?`, id).Scan(&n); err != nil {
		t.Fatalf("read ref_count %s: %v", id, err)
	}
	return n
}

func mediaRefRows(t *testing.T, db *DB, id string) int {
	t.Helper()
	var n int
	if err := db.QueryRowContext(context.Background(),
		`SELECT count(*) FROM sys_media_refs WHERE media_id = ?`, id).Scan(&n); err != nil {
		t.Fatalf("count refs %s: %v", id, err)
	}
	return n
}

// TestAppendMessagesMaintainsMediaRefCount is the P0-1 regression: a message
// commit used to leave media_media.ref_count at 0 forever, so the Trimmer's
// "unreferenced media" DELETE removed files that live messages still pointed
// at (broken attachments). The counter must now move in the SAME transaction
// as the row, and must count CONVERSATIONS, not messages.
func TestAppendMessagesMaintainsMediaRefCount(t *testing.T) {
	db := testDB(t)
	ctx := context.Background()
	cid := mkConv(t, db, 7)
	other := mkConv(t, db, 7)
	mkMedia(t, db, 7, "m-1")
	mkMedia(t, db, 7, "m-2")

	seq, err := db.AllocateSeq(ctx, cid, 1)
	if err != nil {
		t.Fatalf("AllocateSeq: %v", err)
	}
	if err := db.AppendMessages(ctx, []store.PendingMsg{{
		MsgID: 1, Cid: cid, Seq: seq, SenderID: 7, ClientMsgID: "c1", SentAt: 100,
		Content: []byte(`{"text":"hi","media":[{"mediaId":"m-1"}]}`),
		// The domain parsed the payload; the duplicate id below must NOT
		// count twice (one message = one reference).
		MediaIDs: []string{"m-1", "m-1"},
	}}); err != nil {
		t.Fatalf("append: %v", err)
	}
	if got := mediaRefCount(t, db, "m-1"); got != 1 {
		t.Fatalf("ref_count after first message = %d, want 1", got)
	}
	if got := mediaRefRows(t, db, "m-1"); got != 1 {
		t.Fatalf("sys_media_refs rows = %d, want 1", got)
	}

	// Second message, SAME conversation, same media: the (media,cid) ref
	// already exists, so the counter must stay at 1.
	seq, _ = db.AllocateSeq(ctx, cid, 1)
	if err := db.AppendMessages(ctx, []store.PendingMsg{{
		MsgID: 2, Cid: cid, Seq: seq, SenderID: 8, ClientMsgID: "c2", SentAt: 101,
		Content: []byte(`{"media":[{"media_id":"m-1"}]}`), MediaIDs: []string{"m-1"},
	}}); err != nil {
		t.Fatalf("append 2: %v", err)
	}
	if got := mediaRefCount(t, db, "m-1"); got != 1 {
		t.Fatalf("ref_count after second message in same conv = %d, want 1", got)
	}

	// Same media in ANOTHER conversation: a genuinely new reference.
	seq, _ = db.AllocateSeq(ctx, other, 1)
	if err := db.AppendMessages(ctx, []store.PendingMsg{{
		MsgID: 3, Cid: other, Seq: seq, SenderID: 7, ClientMsgID: "c3", SentAt: 102,
		Content:  []byte(`{"media":[{"mediaId":"m-1"},{"mediaId":"m-2"}]}`),
		MediaIDs: []string{"m-1", "m-2"},
	}}); err != nil {
		t.Fatalf("append 3: %v", err)
	}
	if got := mediaRefCount(t, db, "m-1"); got != 2 {
		t.Fatalf("ref_count after cross-conv reference = %d, want 2", got)
	}
	if got := mediaRefCount(t, db, "m-2"); got != 1 {
		t.Fatalf("ref_count m-2 = %d, want 1", got)
	}

	// A retried message (same dedup key) must be rejected by the UNIQUE
	// constraint and must NOT touch the counters (the tx rolls back before
	// the ref bookkeeping runs).
	seq, _ = db.AllocateSeq(ctx, cid, 1)
	err = db.AppendMessages(ctx, []store.PendingMsg{{
		MsgID: 4, Cid: cid, Seq: seq, SenderID: 7, ClientMsgID: "c1", SentAt: 103,
		Content: []byte(`{"media":[{"mediaId":"m-1"}]}`), MediaIDs: []string{"m-1"},
	}})
	if !errors.Is(err, store.ErrDuplicate) {
		t.Fatalf("duplicate append: got %v, want ErrDuplicate", err)
	}
	if got := mediaRefCount(t, db, "m-1"); got != 2 {
		t.Fatalf("ref_count after duplicate retry = %d, want 2", got)
	}
}

// TestAppendMessagesIgnoresUnknownMedia: a payload may name a media id that
// does not exist (bogus client value / deleted row). It must not fail the
// message (the row is the payload's authority) and must not create an ACL
// grant for an id nobody can serve.
func TestAppendMessagesIgnoresUnknownMedia(t *testing.T) {
	db := testDB(t)
	ctx := context.Background()
	cid := mkConv(t, db, 7)

	if err := db.AppendMessages(ctx, []store.PendingMsg{{
		MsgID: 1, Cid: cid, Seq: 1, SenderID: 7, ClientMsgID: "c1", SentAt: 100,
		Content: []byte(`{"media":[{"mediaId":"ghost"}]}`), MediaIDs: []string{"ghost", ""},
	}}); err != nil {
		t.Fatalf("append: %v", err)
	}
	if got := mediaRefRows(t, db, "ghost"); got != 0 {
		t.Fatalf("dangling media got %d ref rows, want 0", got)
	}
	var n int
	if err := db.QueryRowContext(ctx,
		`SELECT count(*) FROM msg_messages_hot WHERE client_msg_id = 'c1'`).Scan(&n); err != nil {
		t.Fatalf("count msg: %v", err)
	}
	if n != 1 {
		t.Fatalf("message not committed: rows = %d", n)
	}
}

// TestFindByClientMsgID pins the durable-dedup lookup: it must return the row
// that OWNS the key, not merely the newest row of that sender.
func TestFindByClientMsgID(t *testing.T) {
	db := testDB(t)
	ctx := context.Background()
	cid := mkConv(t, db, 7)
	for i, cmid := range []string{"first", "second"} {
		if err := db.AppendMessages(ctx, []store.PendingMsg{{
			MsgID: int64(i + 1), Cid: cid, Seq: int64(i + 1), SenderID: 7,
			ClientMsgID: cmid, SentAt: int64(100 + i),
		}}); err != nil {
			t.Fatalf("append %s: %v", cmid, err)
		}
	}
	row, err := db.FindByClientMsgID(ctx, cid, 7, "first")
	if err != nil {
		t.Fatalf("FindByClientMsgID: %v", err)
	}
	if row.MsgID != 1 || row.Seq != 1 || row.ClientMsgID != "first" {
		t.Fatalf("got msg=%d seq=%d cmid=%q, want 1/1/first", row.MsgID, row.Seq, row.ClientMsgID)
	}
	if _, err := db.FindByClientMsgID(ctx, cid, 7, "nope"); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("missing key: got %v, want ErrNotFound", err)
	}
	if _, err := db.FindByClientMsgID(ctx, cid, 8, "first"); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("wrong sender: got %v, want ErrNotFound", err)
	}
}
