package pipe

import (
	"context"
	"errors"
	"testing"

	"github.com/yingo-server/UFOT/server/internal/data/store"
)

// scanReader is a store.MsgReader WITHOUT the optional DedupLookup capability
// (the fallback path every non-sqlite/fake store takes).
type scanReader struct{ rows []store.HotMsg }

func (s scanReader) ReadHot(_ context.Context, cid int64, _ int64, _ int, _ bool) ([]store.HotMsg, error) {
	var out []store.HotMsg
	for _, r := range s.rows {
		if r.Cid == cid {
			out = append(out, r)
		}
	}
	return out, nil
}

func (s scanReader) FirstSeqAfter(context.Context, int64, int64) (int64, error) { return 0, nil }

// TestLookupOldRowMatchesClientMsgID pins the durable-dedup fallback: the
// window scan must match on client_msg_id, never on sender alone. Matching on
// sender replayed the ack of an unrelated later message (wrong msg_id/seq on
// the client, and the duplicate stayed stuck).
func TestLookupOldRowMatchesClientMsgID(t *testing.T) {
	rows := []store.HotMsg{
		{MsgID: 2, Cid: 1, Seq: 2, SenderID: 7, ClientMsgID: "newer"}, // same sender, not the key
		{MsgID: 1, Cid: 1, Seq: 1, SenderID: 7, ClientMsgID: "the-key"},
		{MsgID: 3, Cid: 1, Seq: 3, SenderID: 9, ClientMsgID: "the-key"}, // other sender
	}
	d := &msgDomain{msg: scanReader{rows: rows}, dedup: NewDedup(8)}

	got, err := d.lookupOldRow(context.Background(), 1, 7, "the-key")
	if err != nil {
		t.Fatalf("lookupOldRow: %v", err)
	}
	if got.MsgID != 1 || got.Seq != 1 {
		t.Fatalf("lookup returned msg=%d seq=%d, want the exact key owner 1/1", got.MsgID, got.Seq)
	}

	if _, err := d.lookupOldRow(context.Background(), 1, 7, "absent"); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("absent key: got %v, want ErrNotFound", err)
	}
}

// TestResolveConflictReplaysAndRemembers: resolving a store.ErrDuplicate must
// produce the ORIGINAL ack and seed the memory layer, so the next retry never
// reaches the store again.
func TestResolveConflictReplaysAndRemembers(t *testing.T) {
	rows := []store.HotMsg{{MsgID: 41, Cid: 3, Seq: 12, SenderID: 5, ClientMsgID: "k", SentAt: 77}}
	d := &msgDomain{msg: scanReader{rows: rows}, dedup: NewDedup(8)}

	a := d.resolveConflict(context.Background(), store.PendingMsg{Cid: 3, SenderID: 5, ClientMsgID: "k"})
	if a.Replay == nil {
		t.Fatalf("resolveConflict did not replay: code=%d reason=%q", a.Code, a.Reason)
	}
	if a.Replay.MsgID != 41 || a.Replay.Seq != 12 || a.Replay.SentAt != 77 {
		t.Fatalf("replay = %+v, want 41/12/77", *a.Replay)
	}
	if r, ok := d.dedup.Check(3, 5, "k"); !ok || r.MsgID != 41 {
		t.Fatalf("dedup not seeded: %+v ok=%v", r, ok)
	}

	// Unknown key → 409, never a 500.
	b := d.resolveConflict(context.Background(), store.PendingMsg{Cid: 3, SenderID: 5, ClientMsgID: "nope"})
	if b.Code != 409 {
		t.Fatalf("unknown key code = %d, want 409", b.Code)
	}
}
