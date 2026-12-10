package pipe

// P2-6 regression: an empty client_msg_id must be rejected at admit time.
// Otherwise every subsequent no-ID message replays the first ack and is lost.

import (
	"context"
	"testing"

	"github.com/yingo-server/UFOT/server/internal/data/store"
)

func TestEmptyClientMsgIDRejected(t *testing.T) {
	p, msgs, convs, _ := newTestPipe(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	cid, _ := convs.CreateConv(ctx, &store.ConvMeta{CType: 2, CreatedBy: 7, CreatedAt: 1}, 7)

	// Two sends with no client_msg_id: both must be rejected at the gate.
	for i := 0; i < 2; i++ {
		p.dispatchReq(ctx, mkReq(101, cid, 7, `{"text":"no-id"}`))
		e := waitEnv(t, p.Outbound())
		if e == nil {
			t.Fatal("no reply for rejected message")
		}
	}
	if got := msgs.Snapshot(); len(got) != 0 {
		t.Fatalf("empty client_msg_id messages must not be stored, got %d", len(got))
	}
}
