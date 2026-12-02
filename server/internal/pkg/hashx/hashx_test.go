package hashx

import (
	"encoding/binary"
	"hash/fnv"
	"testing"
)

func TestFnv64aMatchesStdlib(t *testing.T) {
	// 小端：uint64(1) + uint32(2) + raw bytes
	h := fnv.New64a()
	var b [8]byte
	binary.LittleEndian.PutUint64(b[:], 1)
	h.Write(b[:])
	binary.LittleEndian.PutUint32(b[:4], 2)
	h.Write(b[:4])
	h.Write([]byte{0xaa, 0xbb})
	want := h.Sum64()
	got := Fnv64a(LittleEndian, uint64(1), uint32(2), []byte{0xaa, 0xbb})
	if got != want {
		t.Fatalf("Fnv64a = %d, want %d", got, want)
	}
}

func TestFnv32aBigEndianMatchesStdlib(t *testing.T) {
	h := fnv.New32a()
	var b [8]byte
	binary.BigEndian.PutUint64(b[:], 12345)
	h.Write(b[:])
	want := h.Sum32()
	got := Fnv32a(BigEndian, uint64(12345))
	if got != want {
		t.Fatalf("Fnv32a = %d, want %d", got, want)
	}
}
