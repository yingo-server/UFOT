package pipe

import (
	"context"
	"testing"
	"time"

	"github.com/yingo-server/UFOT/server/internal/data/store"
	"github.com/yingo-server/UFOT/server/internal/pkg/log"
)

// TestDurableDedupSurvivesRestart is the end-to-end P0-2 proof: the memory
// LRU is empty after a restart, so a client retry that arrives before the
// memory layer is warm MUST be answered from the store's UNIQUE index.
//
// Before the fix the retry hit store.ErrDuplicate, the whole batch was
// answered 500, and the memory layer learned nothing — every subsequent retry
// re-collided, so the message was permanently un-ackable even though it was
// already committed. Now the duplicate's original ack (same msg_id/seq) is
// replayed and no second row is written.
func TestDurableDedupSurvivesRestart(t *testing.T) {
	p, msgs, convs, sys := newTestPipe(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go p.fl.run(ctx)

	cid, err := convs.CreateConv(ctx, &store.ConvMeta{CType: 2, CreatedBy: 7, CreatedAt: 1}, 7)
	if err != nil {
		t.Fatalf("CreateConv: %v", err)
	}
	body := `{"clientMsgId":"c1","text":"hello"}`
	p.dispatchReq(ctx, mkReq(101, cid, 7, body))
	first := decodeAck(t, waitEnv(t, p.Outbound()))
	if first.Status != 0 || first.MsgID == 0 || first.Seq == 0 {
		t.Fatalf("first ack: %+v", first)
	}

	// "Restart": a NEW pipe over the SAME store — fresh dedup LRU, no memory
	// of the first ack anywhere.
	p2 := NewStores(nil, hotBundle{w: msgs, r: msgs, conv: convs, sys: sys}, ColdDeps{}, log.For("data-test-2"))
	go p2.fl.run(ctx)

	p2.dispatchReq(ctx, mkReq(101, cid, 7, body))
	second := decodeAck(t, waitEnv(t, p2.Outbound()))
	if second.Status != 0 {
		t.Fatalf("retry after restart status = %d, want 0 (durable replay)", second.Status)
	}
	if second.MsgID != first.MsgID || second.Seq != first.Seq {
		t.Fatalf("replay ack %+v differs from original %+v", second, first)
	}

	waitStableBatches(t, msgs, 30*time.Millisecond)
	if rows := msgs.Snapshot(); len(rows) != 1 {
		t.Fatalf("durable retry inserted a second row: %d rows", len(rows))
	}
}
