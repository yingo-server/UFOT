package chatpb

// fuzz_test.go —— wire 解码器的模糊测试（8.20：仓库此前没有任何 fuzz 目标）。
//
// Envelope 的 Unmarshal 是手写的 protobuf 风格解码器，输入直接来自客户端
// 字节流 —— 属于典型的"不可信输入"边界：畸形字节必须被拒绝（返回错误），
// 绝不允许 panic（panic = 远端可触发的进程崩溃）。这里用 fuzz 固定这条
// 契约，并顺带验证"解码成功 → 再编码 → 再解码"的可重放性。

import "testing"

func FuzzEnvelopeUnmarshal(f *testing.F) {
	// 种子：合法帧、截断 varint、未知 tag。
	f.Add([]byte{0x08, 0x96, 0x01})                   // id=150
	f.Add([]byte{0x1a, 0x03, 'a', 'b', 'c'})          // kind=3
	f.Add([]byte{0x2a, 0x02, 0x01, 0x02})             // request_id
	f.Add([]byte{0x7a, 0x02, 0x01, 0x02})             // payload
	f.Add([]byte{0x0a, 0x80})                         // 截断的 varint
	f.Add([]byte{0x7b, 0x01})                         // 未知 tag
	f.Add([]byte{0x52, 0x08, 0, 0, 0, 0, 0, 0, 0, 0}) // target conv_id
	f.Add([]byte{})                                   // 空输入
	f.Add([]byte{0xff, 0xff, 0xff, 0xff, 0xff, 0xff}) // 垃圾字节

	f.Fuzz(func(t *testing.T, b []byte) {
		var e Envelope
		if err := e.Unmarshal(b); err != nil {
			// 畸形输入被拒绝是正确行为；这里只要求"不 panic"。
			return
		}
		out, err := e.Marshal()
		if err != nil {
			t.Fatalf("marshal after successful unmarshal: %v (input %x)", err, b)
		}
		var e2 Envelope
		if err := e2.Unmarshal(out); err != nil {
			t.Fatalf("round-trip unmarshal failed: %v (input %x, out %x)", err, b, out)
		}
		if e2.Kind != e.Kind || e2.Id != e.Id || e2.RequestId != e.RequestId {
			t.Fatalf("round-trip changed fields: %+v -> %+v (input %x)", e, e2, b)
		}
	})
}
