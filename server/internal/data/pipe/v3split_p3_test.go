package pipe

// P3-1 regression: Offered / Deduped / Bypassed must be mutually exclusive.

import (
	"context"
	"testing"
	"time"
)

type threeStateV3 struct {
	dedup func(uid uint64) bool
}

func (s *threeStateV3) offer(ctx context.Context, f V3Frame) (bool, bool, error) {
	if f.UserID%3 == 0 {
		return false, false, nil // bypassed
	}
	if s.dedup != nil && s.dedup(f.UserID) {
		return true, true, nil // dedup hit
	}
	return true, false, nil // offered
}

func TestV3SplitStatsThreeStates(t *testing.T) {
	r := newSplitRig(t, 4) // members 2,3,4
	c := &threeStateV3{dedup: func(uid uint64) bool { return uid == 2 }}
	r.p.SetV3Offer(c.offer)
	r.send(t, "p3d-threestate")
	deadline := time.Now().Add(2 * time.Second)
	var st V3SplitStats
	for time.Now().Before(deadline) {
		st = r.p.V3SplitStats()
		if st.Broadcast >= 3 && st.Offered+st.Deduped+st.Bypassed == st.Broadcast {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	if st.Broadcast < 3 {
		t.Fatalf("fanout did not produce frames: %+v", st)
	}
	if st.Offered == 0 || st.Deduped == 0 || st.Bypassed == 0 {
		t.Fatalf("three states must all be exercised: %+v", st)
	}
	if st.Offered+st.Deduped+st.Bypassed != st.Broadcast {
		t.Fatalf("three states must partition Broadcast: %+v", st)
	}
}
