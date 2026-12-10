package pipe

// readrouter_hasmore_test.go: regression for round-7 P1 — a short hot page
// with since_seq>0 used to force HasMore=true unconditionally, so clients
// paged forever through empty replies.

import (
	"context"
	"testing"

	"github.com/yingo-server/UFOT/server/internal/data/pipe/wire"
	"github.com/yingo-server/UFOT/server/internal/data/store"
)

type hasMoreReader struct{ rows []store.HotMsg }

func (r *hasMoreReader) ReadHot(_ context.Context, _ int64, before int64, limit int, _ bool) ([]store.HotMsg, error) {
	var out []store.HotMsg
	for _, m := range r.rows { // rows are seq DESC, like the real store
		if before > 0 && m.Seq >= before {
			continue
		}
		out = append(out, m)
		if len(out) == limit {
			break
		}
	}
	return out, nil
}

func (r *hasMoreReader) FirstSeqAfter(_ context.Context, _ int64, _ int64) (int64, error) {
	return 0, nil
}

type hasMoreCold struct{ rows []store.HotMsg }

func (c *hasMoreCold) ReadCold(_ context.Context, _ int64, _ int64, limit int) ([]store.HotMsg, error) {
	if len(c.rows) > limit {
		return c.rows[:limit], nil
	}
	return c.rows, nil
}

func seqRows(n int) []store.HotMsg {
	rows := make([]store.HotMsg, 0, n)
	for i := n; i >= 1; i-- { // DESC
		rows = append(rows, store.HotMsg{MsgID: int64(i), Seq: int64(i), SenderID: 7})
	}
	return rows
}

func TestReadRouterHasMoreShortPageNoCold(t *testing.T) {
	rr := &readRouter{r: &hasMoreReader{rows: seqRows(2)}}
	res, err := rr.handle(context.Background(), wire.ReadHistory{ConvID: 1, SinceSeq: 3, Limit: 10}, 7)
	if err != nil {
		t.Fatalf("handle: %v", err)
	}
	if len(res.Messages) != 2 {
		t.Fatalf("want 2 messages, got %d", len(res.Messages))
	}
	if res.HasMore {
		t.Fatalf("short hot page with no cold store must report hasMore=false")
	}
}

func TestReadRouterHasMoreEmptyDeepPage(t *testing.T) {
	rr := &readRouter{r: &hasMoreReader{rows: seqRows(2)}}
	res, err := rr.handle(context.Background(), wire.ReadHistory{ConvID: 1, SinceSeq: 1, Limit: 50}, 7)
	if err != nil {
		t.Fatalf("handle: %v", err)
	}
	if len(res.Messages) != 0 || res.HasMore {
		t.Fatalf("empty deep page: msgs=%d hasMore=%v", len(res.Messages), res.HasMore)
	}
}

func TestReadRouterHasMoreColdEmpty(t *testing.T) {
	rr := &readRouter{r: &hasMoreReader{rows: seqRows(2)}, cold: &hasMoreCold{}}
	res, err := rr.handle(context.Background(), wire.ReadHistory{ConvID: 1, SinceSeq: 3, Limit: 10}, 7)
	if err != nil {
		t.Fatalf("handle: %v", err)
	}
	if res.HasMore {
		t.Fatalf("cold store returned nothing; hasMore must be false")
	}
}

func TestReadRouterHasMoreColdFillsPage(t *testing.T) {
	rr := &readRouter{r: &hasMoreReader{rows: seqRows(2)}, cold: &hasMoreCold{rows: seqRows(8)}}
	res, err := rr.handle(context.Background(), wire.ReadHistory{ConvID: 1, SinceSeq: 3, Limit: 10}, 7)
	if err != nil {
		t.Fatalf("handle: %v", err)
	}
	if len(res.Messages) != 10 {
		t.Fatalf("want 2 hot + 8 cold = 10, got %d", len(res.Messages))
	}
	if !res.HasMore || !res.FromCold {
		t.Fatalf("full merged page must report hasMore/fromCold, got %+v", res)
	}
}

func TestReadRouterHasMoreColdPartial(t *testing.T) {
	rr := &readRouter{r: &hasMoreReader{rows: seqRows(2)}, cold: &hasMoreCold{rows: seqRows(3)}}
	res, err := rr.handle(context.Background(), wire.ReadHistory{ConvID: 1, SinceSeq: 3, Limit: 10}, 7)
	if err != nil {
		t.Fatalf("handle: %v", err)
	}
	if len(res.Messages) != 5 {
		t.Fatalf("want 5 messages, got %d", len(res.Messages))
	}
	if res.HasMore {
		t.Fatalf("cold store ran dry (3 < 8 requested); hasMore must be false")
	}
}

func TestReadRouterFullHotPageStillHasMore(t *testing.T) {
	rr := &readRouter{r: &hasMoreReader{rows: seqRows(10)}}
	res, err := rr.handle(context.Background(), wire.ReadHistory{ConvID: 1, SinceSeq: 11, Limit: 5}, 7)
	if err != nil {
		t.Fatalf("handle: %v", err)
	}
	if len(res.Messages) != 5 || !res.HasMore {
		t.Fatalf("full page must report hasMore=true: msgs=%d hasMore=%v", len(res.Messages), res.HasMore)
	}
}
