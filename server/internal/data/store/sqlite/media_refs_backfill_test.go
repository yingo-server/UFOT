package sqlite

import (
	"context"
	"testing"

	"github.com/yingo-server/UFOT/server/internal/data/store"
)

// TestMediaRefBackfillMigration exercises hot/sys/0006 on a database that
// already contains legacy messages: the media chain (sys_media_refs +
// media_media.ref_count) is rebuilt from the stored contents, for BOTH wire
// spellings (mediaId / media_id), while dangling ids and malformed payloads
// are skipped instead of aborting the migration.
func TestMediaRefBackfillMigration(t *testing.T) {
	db := testDB(t)
	ctx := context.Background()
	cidA := mkConv(t, db, 7)
	cidB := mkConv(t, db, 7)
	mkMedia(t, db, 7, "m-1")
	mkMedia(t, db, 7, "m-2")

	// Legacy rows: written before the reference chain existed, so no refs
	// were recorded and ref_count stayed 0.
	legacy := []store.PendingMsg{
		{MsgID: 1, Cid: cidA, Seq: 1, SenderID: 7, ClientMsgID: "a", SentAt: 100,
			Content: []byte(`{"text":"x","media":[{"mediaId":"m-1"}]}`)},
		{MsgID: 2, Cid: cidA, Seq: 2, SenderID: 7, ClientMsgID: "b", SentAt: 101,
			Content: []byte(`{"text":"y","media":[{"media_id":"m-1"},{"media_id":"ghost"}]}`)},
		{MsgID: 3, Cid: cidB, Seq: 1, SenderID: 8, ClientMsgID: "c", SentAt: 102,
			Content: []byte(`{"text":"z","media":[{"mediaId":"m-2"}]}`)},
		{MsgID: 4, Cid: cidB, Seq: 2, SenderID: 8, ClientMsgID: "d", SentAt: 103,
			Content: []byte(`not json at all`)}, // must be skipped, not fatal
	}
	if err := db.AppendMessages(ctx, legacy); err != nil {
		t.Fatalf("seed legacy rows: %v", err)
	}
	// Rewind to the pre-0006 state.
	if _, err := db.ExecContext(ctx, `DELETE FROM sys_media_refs`); err != nil {
		t.Fatalf("clear refs: %v", err)
	}
	if _, err := db.ExecContext(ctx, `UPDATE media_media SET ref_count = 0`); err != nil {
		t.Fatalf("reset refcount: %v", err)
	}
	if _, err := db.ExecContext(ctx,
		`DELETE FROM _migrations WHERE domain = 'sys' AND version = 6`); err != nil {
		t.Fatalf("rewind migration marker: %v", err)
	}

	if err := db.Migrate(ctx); err != nil {
		t.Fatalf("re-run migrate (0006 backfill): %v", err)
	}

	// m-1 is referenced by cidA only (twice, one message each) → 1.
	// m-2 by cidB → 1. The dangling "ghost" must not appear.
	if got := mediaRefCount(t, db, "m-1"); got != 1 {
		t.Fatalf("m-1 ref_count = %d, want 1", got)
	}
	if got := mediaRefCount(t, db, "m-2"); got != 1 {
		t.Fatalf("m-2 ref_count = %d, want 1", got)
	}
	if got := mediaRefRows(t, db, "m-1"); got != 1 {
		t.Fatalf("m-1 ref rows = %d, want 1 (one conversation)", got)
	}
	if got := mediaRefRows(t, db, "ghost"); got != 0 {
		t.Fatalf("dangling id produced %d ref rows, want 0", got)
	}

	// Second run of the trimmer's premise: 0-ref media is still subject to
	// trimming, but the referenced ones are not.
	var n int
	if err := db.QueryRowContext(ctx,
		`SELECT count(*) FROM media_media WHERE ref_count = 0`).Scan(&n); err != nil {
		t.Fatalf("count unreferenced: %v", err)
	}
	if n != 0 {
		t.Fatalf("unreferenced media rows = %d, want 0 after backfill", n)
	}
}
