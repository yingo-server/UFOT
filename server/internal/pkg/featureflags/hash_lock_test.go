package featureflags

import "testing"

// TestBucketHashValueLock locks the current FNV-1a 32 big-endian uid hash
// (uid=12345 → 319372330 → %100=30) before the hashx migration (5.21).
func TestBucketHashValueLock(t *testing.T) {
	flags := map[string]any{KeyV3BusEnabled: true, KeyV3BusPercent: 31}
	if !InV3Bucket(flags, 12345) {
		t.Fatal("uid 12345 must be in the 31% bucket (hash%100=30)")
	}
	flags[KeyV3BusPercent] = 30
	if InV3Bucket(flags, 12345) {
		t.Fatal("uid 12345 must be out of the 30% bucket (hash%100=30 is not <30)")
	}
}
