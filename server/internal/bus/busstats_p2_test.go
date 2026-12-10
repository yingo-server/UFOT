package bus

// P2-4 regression: Stats().Subs must count subscribers, not distinct topics.

import "testing"

func TestStatsCountsSubscribersNotTopics(t *testing.T) {
	b := New()
	_, un1 := b.Sub("conv.1", "user")
	_, un2 := b.Sub("conv.1", "user")
	_, un3 := b.Sub("conv.1", "user")
	defer un1()
	defer un2()
	defer un3()
	if st := b.Stats(); st.Subs != 3 {
		t.Fatalf("Subs = %d, want 3 subscribers on one topic", st.Subs)
	}
}
