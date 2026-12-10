package pipe

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"github.com/yingo-server/UFOT/server/internal/data/pipe/wire"
	"github.com/yingo-server/UFOT/server/internal/data/store"
	"github.com/yingo-server/UFOT/server/internal/pkg/log"
)

// dupWriter emulates the hot store's commit semantics for the duplicate
// path: a multi-row batch is all-or-nothing (a collision anywhere fails the
// whole batch with store.ErrDuplicate), a single-row append only collides
// with a row that is already committed.
type dupWriter struct {
	rows        []store.PendingMsg
	batchCalls  int
	singleCalls int
}

func dupKey(cid, sender int64, cmid string) string {
	return fmt.Sprintf("%d|%d|%s", cid, sender, cmid)
}

func (w *dupWriter) exists(k string) bool {
	for _, r := range w.rows {
		if dupKey(r.Cid, r.SenderID, r.ClientMsgID) == k {
			return true
		}
	}
	return false
}

func (w *dupWriter) AppendMessages(_ context.Context, batch []store.PendingMsg) error {
	if len(batch) > 1 {
		w.batchCalls++
		seen := map[string]bool{}
		for _, m := range batch {
			k := dupKey(m.Cid, m.SenderID, m.ClientMsgID)
			if w.exists(k) || seen[k] {
				return fmt.Errorf("multi-insert: %w", store.ErrDuplicate)
			}
			seen[k] = true
		}
		w.rows = append(w.rows, batch...)
		return nil
	}
	w.singleCalls++
	m := batch[0]
	if w.exists(dupKey(m.Cid, m.SenderID, m.ClientMsgID)) {
		return fmt.Errorf("insert: %w", store.ErrDuplicate)
	}
	w.rows = append(w.rows, m)
	return nil
}

func (w *dupWriter) AllocateSeq(context.Context, int64, int) (int64, error) { return 1, nil }
func (w *dupWriter) MarkEdited(context.Context, int64, int64, int64, []byte, int64) (*store.HotMsg, error) {
	return nil, store.ErrNotFound
}
func (w *dupWriter) MarkRecalled(context.Context, int64, int64, int64, int64) (*store.HotMsg, error) {
	return nil, nil
}

// collectAcks drains n ack envelopes and decodes them.
func collectAcks(t *testing.T, out chan *env, n int) []wire.MsgAck {
	t.Helper()
	acks := make([]wire.MsgAck, 0, n)
	for i := 0; i < n; i++ {
		select {
		case e := <-out:
			var a wire.MsgAck
			if err := wire.Unmarshal(e.Payload, &a); err != nil {
				t.Fatalf("unmarshal ack: %v", err)
			}
			acks = append(acks, a)
		default:
			t.Fatalf("expected %d acks, got %d", n, len(acks))
		}
	}
	return acks
}

// TestFlushDuplicateReplaysOriginalAck is the P0-2 regression: a store-layer
// duplicate used to fail the ENTIRE group commit with a 500. Because the
// memory dedup never learned the outcome, every retry collided again — the
// client looped forever — and every innocent message sharing the 50ms batch
// was lost too. The fix replays the ORIGINAL ack for the duplicate and still
// commits its neighbours.
func TestFlushDuplicateReplaysOriginalAck(t *testing.T) {
	w := &dupWriter{rows: []store.PendingMsg{{
		MsgID: 900, Cid: 5, Seq: 90, SenderID: 7, ClientMsgID: "old", SentAt: 50,
	}}}
	out := make(chan *env, 8)
	f := newFlusher(w, nil, out, nil, NewDedup(16), log.For("test"))
	f.putAck = func(e *env) { out <- e }
	// The durable layer resolves the key from the store (the real pipe wires
	// msgDomain.resolveConflict here).
	f.setConflictResolver(func(_ context.Context, m store.PendingMsg) (dedupResult, bool) {
		for _, r := range w.rows {
			if r.Cid == m.Cid && r.SenderID == m.SenderID && r.ClientMsgID == m.ClientMsgID {
				return dedupResult{MsgID: r.MsgID, Seq: r.Seq, SentAt: r.SentAt}, true
			}
		}
		return dedupResult{}, false
	})

	buf := []ReadyMsg{
		{Msg: store.PendingMsg{MsgID: 1001, Cid: 5, Seq: 91, SenderID: 7, ClientMsgID: "fresh", SentAt: 60}},
		{Msg: store.PendingMsg{MsgID: 1002, Cid: 5, Seq: 92, SenderID: 7, ClientMsgID: "old", SentAt: 61}},
	}
	f.flush(context.Background(), buf)

	if w.batchCalls != 1 {
		t.Fatalf("batch attempts = %d, want 1", w.batchCalls)
	}
	if w.singleCalls != 2 {
		t.Fatalf("single-row retries = %d, want 2", w.singleCalls)
	}
	// The fresh row committed exactly once; the duplicate did not insert.
	if len(w.rows) != 2 {
		t.Fatalf("stored rows = %d, want 2 (original + fresh)", len(w.rows))
	}

	acks := collectAcks(t, out, 2)
	byCMID := map[string]wire.MsgAck{}
	for _, a := range acks {
		byCMID[a.ClientMsgID] = a
		if a.Status != 0 {
			t.Fatalf("ack %q status = %d, want 0 (no 500/409 for a recoverable duplicate)", a.ClientMsgID, a.Status)
		}
	}
	fresh, ok := byCMID["fresh"]
	if !ok || fresh.MsgID != 1001 || fresh.Seq != 91 {
		t.Fatalf("fresh ack = %+v, want msg 1001 seq 91", fresh)
	}
	replay, ok := byCMID["old"]
	if !ok || replay.MsgID != 900 || replay.Seq != 90 {
		t.Fatalf("replay ack = %+v, want the ORIGINAL msg 900 seq 90", replay)
	}

	// The memory layer now knows the duplicate's outcome: the next retry is
	// answered without touching the store at all.
	r, ok := f.dedup.Check(5, 7, "old")
	if !ok || r.MsgID != 900 || r.Seq != 90 {
		t.Fatalf("dedup memory after replay = %+v ok=%v, want 900/90", r, ok)
	}
}

// TestFlushDuplicateWithoutResolverAnswers409: when the durable lookup cannot
// locate the original row (scan window exceeded, store hiccup), the duplicate
// row gets an explicit 409 — never a 500 — and its neighbours still commit.
func TestFlushDuplicateWithoutResolverAnswers409(t *testing.T) {
	w := &dupWriter{rows: []store.PendingMsg{{
		MsgID: 900, Cid: 5, Seq: 90, SenderID: 7, ClientMsgID: "old", SentAt: 50,
	}}}
	out := make(chan *env, 8)
	f := newFlusher(w, nil, out, nil, NewDedup(16), log.For("test"))
	f.putAck = func(e *env) { out <- e }

	buf := []ReadyMsg{
		{Msg: store.PendingMsg{MsgID: 1001, Cid: 5, Seq: 91, SenderID: 7, ClientMsgID: "fresh", SentAt: 60}},
		{Msg: store.PendingMsg{MsgID: 1002, Cid: 5, Seq: 92, SenderID: 7, ClientMsgID: "old", SentAt: 61}},
	}
	f.flush(context.Background(), buf)

	acks := collectAcks(t, out, 2)
	byCMID := map[string]wire.MsgAck{}
	for _, a := range acks {
		byCMID[a.ClientMsgID] = a
	}
	if a := byCMID["fresh"]; a.Status != 0 || a.MsgID != 1001 {
		t.Fatalf("fresh ack = %+v, want ok/1001", a)
	}
	if a := byCMID["old"]; a.Status != 409 {
		t.Fatalf("unresolvable duplicate status = %d, want 409", a.Status)
	}
}

// TestFlushDuplicateKeepsNeighbourOnRowError: a non-duplicate row failure must
// not leak a 500 onto the rows around it.
func TestFlushDuplicateKeepsNeighbourOnRowError(t *testing.T) {
	w := &errRowWriter{failCMID: "boom"}
	out := make(chan *env, 8)
	f := newFlusher(w, nil, out, nil, NewDedup(16), log.For("test"))
	f.putAck = func(e *env) { out <- e }
	f.setConflictResolver(func(context.Context, store.PendingMsg) (dedupResult, bool) { return dedupResult{}, false })

	buf := []ReadyMsg{
		{Msg: store.PendingMsg{MsgID: 1, Cid: 5, Seq: 1, SenderID: 7, ClientMsgID: "ok", SentAt: 1}},
		{Msg: store.PendingMsg{MsgID: 2, Cid: 5, Seq: 2, SenderID: 7, ClientMsgID: "boom", SentAt: 2}},
	}
	f.flush(context.Background(), buf)

	acks := collectAcks(t, out, 2)
	for _, a := range acks {
		switch a.ClientMsgID {
		case "ok":
			if a.Status != 0 {
				t.Fatalf("neighbour ack status = %d, want 0", a.Status)
			}
		case "boom":
			if a.Status != 500 {
				t.Fatalf("failed row status = %d, want 500", a.Status)
			}
		}
	}
}

// errRowWriter triggers the batch path with a duplicate on the first row and a
// hard error on the second, to exercise per-row salvage.
type errRowWriter struct{ failCMID string }

func (w *errRowWriter) AppendMessages(_ context.Context, batch []store.PendingMsg) error {
	if len(batch) > 1 {
		return fmt.Errorf("multi-insert: %w", store.ErrDuplicate)
	}
	if batch[0].ClientMsgID == w.failCMID {
		return errors.New("disk on fire")
	}
	return nil
}
func (w *errRowWriter) AllocateSeq(context.Context, int64, int) (int64, error) { return 1, nil }
func (w *errRowWriter) MarkEdited(context.Context, int64, int64, int64, []byte, int64) (*store.HotMsg, error) {
	return nil, store.ErrNotFound
}
func (w *errRowWriter) MarkRecalled(context.Context, int64, int64, int64, int64) (*store.HotMsg, error) {
	return nil, nil
}
