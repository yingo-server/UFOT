package mailbox

import "testing"

// TestDedupKeyValueLock locks the current FNV-1a 64 dedup key bytes for
// uid=12345 / kind=102 / msgID=99 / seq=7 before the hashx migration (5.21).
// Any byte-order or algorithm drift will fail here.
func TestDedupKeyValueLock(t *testing.T) {
	got := (Envelope{Kind: 102, MsgID: 99, Seq: 7}).DedupKey(12345)
	const want uint64 = 14117827302835466382
	if got != want {
		t.Fatalf("DedupKey(12345,102,99,7) = %d, want %d", got, want)
	}
}
