package log

import (
	"testing"
	"time"
)

// TestSamplerFirstThreeAndPowers locks 5.19: first 3 events always logged,
// then only powers of two (4, 8, 16…).
func TestSamplerFirstThreeAndPowers(t *testing.T) {
	s := NewSampler(time.Hour) // 避免 decay 干扰
	want := []bool{
		true, true, true, // 1,2,3
		true, false, false, false, // 4,5,6,7
		true, false, false, false, false, false, false, false, // 8..15
		true, // 16
	}
	for i, expected := range want {
		got := s.ShouldLog("drop/MSG_NEW")
		if got != expected {
			t.Fatalf("event %d: ShouldLog=%v, want %v", i+1, got, expected)
		}
	}
}

// TestSamplerIsolation locks per-key isolation: one key's floods do not
// suppress another key's first events.
func TestSamplerIsolation(t *testing.T) {
	s := NewSampler(time.Hour)
	for i := 0; i < 20; i++ {
		s.ShouldLog("a")
	}
	if !s.ShouldLog("b") {
		t.Fatal("new key must log its first event")
	}
}

// TestSamplerDecay locks the 30s halving: after the period, counts are halved
// so a past flood cannot suppress future first-events indefinitely.
func TestSamplerDecay(t *testing.T) {
	s := NewSampler(10 * time.Millisecond)
	for i := 0; i < 100; i++ {
		s.ShouldLog("k")
	}
	if s.Count("k") != 100 {
		t.Fatalf("count before decay = %d, want 100", s.Count("k"))
	}
	time.Sleep(25 * time.Millisecond) // 跨两个 period：100 → 25（单次 decay 折半两次）
	got := s.Count("k")
	if got != 25 {
		t.Fatalf("count after decay = %d, want 25", got)
	}
}
