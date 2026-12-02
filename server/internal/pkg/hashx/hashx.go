// Package hashx 提供共享的 FNV-1a 散列工具（5.21）：mailbox 去重与
// featureflags 灰度分桶原先各写一份同族 FNV，字节序可能漂移。统一在此，
// 调用方保留原有字节序参数（mailbox = 小端，featureflags = 大端），
// 输出与迁移前逐位一致（由 value-lock 测试锁定）。
package hashx

import (
	"encoding/binary"
	"hash/fnv"
)

// ByteOrder 指定数值写入散列时的字节序。
type ByteOrder int

const (
	// LittleEndian 低字节在前（mailbox DedupKey 的历史实现）。
	LittleEndian ByteOrder = iota
	// BigEndian 高字节在前（featureflags 灰度分桶的历史实现）。
	BigEndian
)

// Fnv64a 依次把 values 编码进 FNV-1a 64 散列。每个值按 order 编码：
//   - uint64 → 8 字节
//   - uint32 → 4 字节
//   - int / int64 → 8 字节（按 uint64 解释）
//   - []byte → 原样追加（不受字节序影响）
func Fnv64a(order ByteOrder, values ...any) uint64 {
	h := fnv.New64a()
	writeValues(h, order, values...)
	return h.Sum64()
}

// Fnv32a 同 Fnv64a，但用 FNV-1a 32。
func Fnv32a(order ByteOrder, values ...any) uint32 {
	h := fnv.New32a()
	writeValues(h, order, values...)
	return h.Sum32()
}

type hashWriter interface{ Write([]byte) (int, error) }

func writeValues(h hashWriter, order ByteOrder, values ...any) {
	var buf [8]byte
	for _, v := range values {
		switch x := v.(type) {
		case uint64:
			putUint64(buf[:], x, order)
			_, _ = h.Write(buf[:])
		case uint32:
			putUint32(buf[:4], x, order)
			_, _ = h.Write(buf[:4])
		case int:
			putUint64(buf[:], uint64(x), order)
			_, _ = h.Write(buf[:])
		case int64:
			putUint64(buf[:], uint64(x), order)
			_, _ = h.Write(buf[:])
		case []byte:
			_, _ = h.Write(x)
		default:
			panic("hashx: unsupported value type")
		}
	}
}

func putUint64(b []byte, v uint64, order ByteOrder) {
	if order == BigEndian {
		binary.BigEndian.PutUint64(b, v)
	} else {
		binary.LittleEndian.PutUint64(b, v)
	}
}

func putUint32(b []byte, v uint32, order ByteOrder) {
	if order == BigEndian {
		binary.BigEndian.PutUint32(b, v)
	} else {
		binary.LittleEndian.PutUint32(b, v)
	}
}
