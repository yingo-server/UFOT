package ws

// P3-2 regression: RecordFailure must prune stale/banned entries too, and
// expired bans must be evictable even when RecordFailure refreshed st.last.

import (
	"fmt"
	"testing"
	"time"
)

func TestRecordFailurePrunesAndExpiresBan(t *testing.T) {
	now := time.Unix(4_000_000, 0)
	l := NewUpgradeLimiter(1, 2, 2, time.Minute, 5*time.Minute)
	l.now = func() time.Time { return now }

	// Trip a ban on one IP, then let both the ban and the failure window lapse.
	l.RecordFailure("9.9.9.9", "bad-token")
	l.RecordFailure("9.9.9.9", "bad-token")
	st := l.ips["9.9.9.9"]
	if st == nil || st.bannedUntil.IsZero() {
		t.Fatal("expected ban state")
	}
	// Advance beyond ban + failure window; then generate >4096 distinct keys
	// so the map-size prune threshold is reached inside RecordFailure itself.
	now = now.Add(10 * time.Minute)
	for i := 0; i < 4100; i++ {
		l.RecordFailure(fmt.Sprintf("7.7.%d.%d", i/256, i%256), "other")
	}
	if _, ok := l.ips["9.9.9.9"]; ok {
		t.Fatal("expired banned entry was not pruned by RecordFailure")
	}
}
