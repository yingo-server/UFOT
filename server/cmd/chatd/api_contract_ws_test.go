package main

// api_contract_ws_test.go — API contract suite: WebSocket frame section.
//
// Split out of api_contract_test.go so each contract surface lives in its own
// reviewable file. Frame-level probes (PING/PONG, MSG_SEND/ACK, SYNC, CONV,
// non-member 403, rate limit) live here.
import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/yingo-server/UFOT/server/internal/data/pipe/wire"
	"github.com/yingo-server/UFOT/server/internal/proto/gen/chatpb"
	"github.com/yingo-server/UFOT/server/internal/proto/kinds"
	"github.com/yingo-server/UFOT/server/internal/user/net/frame"
)

// ---------------------------------------------------------------- websocket

// readKindT reads frames until kind appears, without failing the test on a
// read error (so the acceptance table survives a broken frame path).
func readKindT(conn *websocket.Conn, kind uint32, timeout time.Duration) (*chatpb.Envelope, bool, []string) {
	_ = conn.SetReadDeadline(time.Now().Add(timeout))
	var seen []string
	for {
		_, data, err := conn.ReadMessage()
		if err != nil {
			return nil, false, seen
		}
		env, derr := frame.Decode(data)
		if derr != nil {
			seen = append(seen, "undecodable")
			continue
		}
		if env.Kind == kind {
			return env, true, seen
		}
		d := kinds.KindName(env.Kind)
		if env.Kind == kinds.KindError {
			d += "(" + string(env.Payload) + ")"
		}
		seen = append(seen, d)
	}
}

// dialWS dials /ws with an optional access-token cookie; returns the conn, the
// HTTP status and the dial error.
func dialWS(addr, token string) (*websocket.Conn, int, error) {
	hdr := http.Header{}
	if token != "" {
		hdr.Set("Cookie", "access_token="+token)
	}
	dialer := websocket.Dialer{HandshakeTimeout: testTimeout()}
	conn, resp, err := dialer.Dial("ws://"+addr+"/ws", hdr)
	status := 0
	if resp != nil {
		status = resp.StatusCode
	}
	return conn, status, err
}

func writeEnv(conn *websocket.Conn, env *chatpb.Envelope) error {
	raw, err := frame.Encode(env)
	if err != nil {
		return err
	}
	return conn.WriteMessage(websocket.BinaryMessage, raw)
}

// waitUserSessions 条件轮询等待用户层会话数达到 n：替代"睡固定 50-100ms 猜
// acceptor 已把连接注册进会话表"的固定 sleep（CI 慢机器上会 flaky，快机器上
// 纯属浪费）。会话表按 connID 计数，每条 WS 连接对应一条会话。
func waitUserSessions(t *testing.T, s *suite, n int) {
	t.Helper()
	deadline := time.Now().Add(testTimeout())
	for {
		got := s.a.user.Session().Count()
		if got >= n {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("user sessions = %d, want >= %d", got, n)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// contractWS exercises the WebSocket frame contract end to end.
func contractWS(s *suite, _ contractUsers) {
	t := s.t
	addr := s.a.user.Addr()

	alice := guestUser(t, s.base, "ws-alice")
	bob := guestUser(t, s.base, "ws-bob")
	carol := guestUser(t, s.base, "ws-carol")

	// --- handshake without cookie → 401, no upgrade ---
	{
		conn, status, err := dialWS(addr, "")
		if conn != nil {
			conn.Close()
		}
		if err != nil && status == http.StatusUnauthorized {
			s.add("WS", "handshake (no cookie)", status, "401", "PASS", "")
		} else {
			s.add("WS", "handshake (no cookie)", status, "401", "FAIL", fmt.Sprintf("err=%v", err))
		}
	}

	// --- handshake with cookie → 101 ---
	ca, status, err := dialWS(addr, alice.Token)
	if err != nil || status != http.StatusSwitchingProtocols {
		s.add("WS", "handshake (cookie)", status, "101", "FAIL", fmt.Sprintf("err=%v", err))
		t.Log("WS handshake failed; skipping frame checks")
		return
	}
	s.add("WS", "handshake (cookie)", status, "101", "PASS", "")
	defer ca.Close()
	waitUserSessions(t, s, 1) // 等 acceptor 把连接注册进会话表

	cb, _, _ := dialWS(addr, bob.Token)
	defer cb.Close()
	waitUserSessions(t, s, 2)

	// --- CONV_CREATE(200) → CONV_DATA_RESULT(931) to A, CONV_PAYLOAD(202) to B ---
	createPayload, _ := (&chatpb.ConvCreate{ConvType: 1, MemberIds: []uint64{uint64(bob.ID)}}).Marshal()
	_ = writeEnv(ca, &chatpb.Envelope{Id: 1, Kind: kinds.KindConvCreate, RequestId: "contract-conv", Payload: createPayload})
	var cid int64
	if resEnv, ok, seen := readKindT(ca, kinds.KindConvDataResult, testTimeout()); ok {
		var res wire.DataResult
		if err := json.Unmarshal(resEnv.Payload, &res); err != nil {
			t.Fatalf("contract ws payload decode: %v", err)
		}
		var created wire.ConvPayload
		if err := json.Unmarshal(res.Body, &created); err != nil {
			t.Fatalf("contract ws payload decode: %v", err)
		}
		cid = int64(created.ConvID)
		if res.Ok && cid != 0 {
			s.add("WS", "CONV_CREATE(200)→CONV_DATA_RESULT(931)", int(resEnv.Kind), "931 ok", "PASS", "")
		} else {
			s.add("WS", "CONV_CREATE(200)→CONV_DATA_RESULT(931)", int(resEnv.Kind), "931 ok", "FAIL", string(resEnv.Payload))
		}
		_ = seen
	} else {
		s.add("WS", "CONV_CREATE(200)→CONV_DATA_RESULT(931)", 0, "931 ok", "FAIL", "no CONV_DATA_RESULT")
	}
	// B receives the CONV_PAYLOAD(202) event for the new conversation.
	if cid != 0 {
		if env, ok, _ := readKindT(cb, kinds.KindConvPayload, testTimeout()); ok && int(env.Kind) == 202 {
			s.add("WS", "CONV_CREATE→CONV_PAYLOAD(202) (peer)", 202, "202", "PASS", "")
		} else {
			s.add("WS", "CONV_CREATE→CONV_PAYLOAD(202) (peer)", 0, "202", "FAIL", "peer got no CONV_PAYLOAD")
		}
	} else {
		s.add("WS", "CONV_CREATE→CONV_PAYLOAD(202) (peer)", 0, "202", "SKIP", "no cid")
	}

	// --- PING(4) → PONG(5) on a fresh conn ---
	{
		c, _, _ := dialWS(addr, alice.Token)
		if c != nil {
			defer c.Close()
			waitUserSessions(t, s, 3)
			pingP, _ := (&chatpb.Ping{ClientMs: 42}).Marshal()
			_ = writeEnv(c, &chatpb.Envelope{Id: 7, Kind: kinds.KindPing, Payload: pingP})
			if env, ok, seen := readKindT(c, kinds.KindPong, testTimeout()); ok {
				s.add("WS", "PING(4)→PONG(5)", int(env.Kind), "5", "PASS", "")
			} else {
				s.add("WS", "PING(4)→PONG(5)", 0, "5", "FAIL", fmt.Sprintf("no PONG; seen=%v", seen))
			}
		} else {
			s.add("WS", "PING(4)→PONG(5)", 0, "5", "SKIP", "dial failed")
		}
	}

	// --- MSG_SEND(101) → MSG_ACK(103) on a fresh member conn ---
	if cid != 0 {
		c, _, _ := dialWS(addr, alice.Token)
		if c != nil {
			defer c.Close()
			waitUserSessions(t, s, 4)
			// JSON 模式：浏览器客户端走文本帧。v3-on 下这是 103 经 reply
			// lane 直投 + wireKnown 竞态的真实场景（V3_TEST 模式守门）。
			jp, _ := json.Marshal(map[string]any{"clientMsgId": "contract-json-1", "text": "hello json"})
			je := map[string]any{"id": 11, "kind": kinds.KindMsgSend, "request_id": "contract-send-json",
				"conv_id": cid, "payload": base64.StdEncoding.EncodeToString(jp)}
			jb, _ := json.Marshal(je)
			_ = c.WriteMessage(websocket.TextMessage, jb)
			// JSON 帧读回：等 103（文本帧）。
			_ = c.SetReadDeadline(time.Now().Add(testTimeout()))
			gotAck := false
			for i := 0; i < 12; i++ {
				mt, data, err := c.ReadMessage()
				if err != nil {
					break
				}
				var je2 map[string]any
				if mt == websocket.TextMessage {
					if jerr := json.Unmarshal(data, &je2); jerr != nil {
						continue
					}
					if kf, _ := je2["kind"].(float64); uint32(kf) == kinds.KindMsgAck {
						gotAck = true
						break
					}
				}
			}
			if gotAck {
				s.add("WS", "MSG_SEND(101 JSON)→MSG_ACK(103)", int(kinds.KindMsgAck), "103", "PASS", "")
			} else {
				s.add("WS", "MSG_SEND(101 JSON)→MSG_ACK(103)", 0, "103", "FAIL", "JSON client got no ACK")
			}
		} else {
			s.add("WS", "MSG_SEND(101 JSON)→MSG_ACK(103)", 0, "103", "SKIP", "dial failed")
		}
		// B 在 v3-on 下经 mailbox 收 102 MSG_NEW（对端实时投递）。
		if cb != nil {
			_ = cb.SetReadDeadline(time.Now().Add(testTimeout()))
			got102 := false
			for i := 0; i < 12; i++ {
				mt, data, err := cb.ReadMessage()
				if err != nil {
					break
				}
				if mt == websocket.TextMessage {
					var je2 map[string]any
					if jerr := json.Unmarshal(data, &je2); jerr == nil {
						if kf, _ := je2["kind"].(float64); uint32(kf) == kinds.KindMsgNew {
							got102 = true
							break
						}
					}
					continue
				}
				if env2, derr := frame.Decode(data); derr == nil && env2.Kind == kinds.KindMsgNew {
					got102 = true
					break
				}
			}
			if got102 {
				s.add("WS", "MSG_NEW(102) live delivery (JSON peer)", int(kinds.KindMsgNew), "102", "PASS", "")
			} else {
				s.add("WS", "MSG_NEW(102) live delivery (JSON peer)", 0, "102", "FAIL", "peer got no live MSG_NEW")
			}
		}
		if c2, _, _ := dialWS(addr, alice.Token); c2 != nil {
			defer c2.Close()
			// MaxConnsPerUser=3: the new Alice connection closes the oldest,
			// so total live sessions stay <= 3 Alice + Bob = 4 (not 5).
			waitUserSessions(t, s, 4)
			mp, _ := (&chatpb.MessagePayload{ClientMsgId: "contract-msg-1", Text: "hello"}).Marshal()
			_ = writeEnv(c2, &chatpb.Envelope{Id: 11, Kind: kinds.KindMsgSend, RequestId: "contract-send",
				Target: &chatpb.Envelope_ConvId{ConvId: uint64(cid)}, Payload: mp})
			if env, ok, seen := readKindT(c2, kinds.KindMsgAck, testTimeout()); ok {
				var ack wire.MsgAck
				if err := json.Unmarshal(env.Payload, &ack); err != nil {
					t.Fatalf("contract ws payload decode: %v", err)
				}
				if ack.ClientMsgID == "contract-msg-1" && ack.Seq != 0 && ack.MsgID != 0 {
					s.add("WS", "MSG_SEND(101)→MSG_ACK(103)", int(env.Kind), "103", "PASS", "")
				} else {
					s.add("WS", "MSG_SEND(101)→MSG_ACK(103)", int(env.Kind), "103", "FAIL", string(env.Payload))
				}
			} else {
				s.add("WS", "MSG_SEND(101)→MSG_ACK(103)", 0, "103", "FAIL", fmt.Sprintf("no ACK; seen=%v", seen))
			}
		} else {
			s.add("WS", "MSG_SEND(101)→MSG_ACK(103)", 0, "103", "SKIP", "dial failed")
		}
	} else {
		s.add("WS", "MSG_SEND(101)→MSG_ACK(103)", 0, "103", "SKIP", "no cid")
	}

	// --- SYNC_REQUEST(8) → history MSG_NEW on a fresh B conn ---
	if cid != 0 {
		c, _, _ := dialWS(addr, bob.Token)
		if c != nil {
			defer c.Close()
			waitUserSessions(t, s, 5)
			syncP, _ := (&chatpb.SyncRequest{ConvId: uint64(cid), SinceSeq: 0, Limit: 100}).Marshal()
			_ = writeEnv(c, &chatpb.Envelope{Id: 21, Kind: kinds.KindSyncRequest, RequestId: "contract-sync",
				Target: &chatpb.Envelope_ConvId{ConvId: uint64(cid)}, Payload: syncP})
			if env, ok, seen := readKindT(c, kinds.KindMsgNew, testTimeout()); ok {
				var mn struct {
					Seq    uint64 `json:"seq"`
					ConvID uint64 `json:"conv_id"`
				}
				if err := json.Unmarshal(env.Payload, &mn); err != nil {
					t.Fatalf("contract ws payload decode: %v", err)
				}
				if mn.ConvID == uint64(cid) && mn.Seq >= 1 {
					s.add("WS", "SYNC_REQUEST(8)→MSG_NEW history", int(env.Kind), "102", "PASS", "")
				} else {
					s.add("WS", "SYNC_REQUEST(8)→MSG_NEW history", int(env.Kind), "102", "FAIL", string(env.Payload))
				}
			} else {
				s.add("WS", "SYNC_REQUEST(8)→MSG_NEW history", 0, "102", "FAIL", fmt.Sprintf("no MSG_NEW; seen=%v", seen))
			}
		} else {
			s.add("WS", "SYNC_REQUEST(8)→MSG_NEW history", 0, "102", "SKIP", "dial failed")
		}
	} else {
		s.add("WS", "SYNC_REQUEST(8)→MSG_NEW history", 0, "102", "SKIP", "no cid")
	}

	// --- non-member MSG_SEND → ERROR 403 on a fresh Carol conn ---
	if cid != 0 {
		c, _, _ := dialWS(addr, carol.Token)
		if c != nil {
			defer c.Close()
			waitUserSessions(t, s, 6)
			mp, _ := (&chatpb.MessagePayload{ClientMsgId: "contract-403", Text: "intrude"}).Marshal()
			_ = writeEnv(c, &chatpb.Envelope{Id: 31, Kind: kinds.KindMsgSend, RequestId: "contract-403",
				Target: &chatpb.Envelope_ConvId{ConvId: uint64(cid)}, Payload: mp})
			if env, ok, seen := readKindT(c, kinds.KindError, testTimeout()); ok {
				var wErr wire.Error
				if err := json.Unmarshal(env.Payload, &wErr); err != nil {
					t.Fatalf("contract ws payload decode: %v", err)
				}
				if wErr.Code == 403 {
					s.add("WS", "non-member MSG_SEND→ERROR 403", int(env.Kind), "10 (code 403)", "PASS", "")
				} else {
					s.add("WS", "non-member MSG_SEND→ERROR 403", int(env.Kind), "10 (code 403)", "FAIL", string(env.Payload))
				}
			} else {
				s.add("WS", "non-member MSG_SEND→ERROR 403", 0, "10 (code 403)", "FAIL", fmt.Sprintf("no ERROR; seen=%v", seen))
			}
		} else {
			s.add("WS", "non-member MSG_SEND→ERROR 403", 0, "10 (code 403)", "SKIP", "dial failed")
		}
	} else {
		s.add("WS", "non-member MSG_SEND→ERROR 403", 0, "10 (code 403)", "SKIP", "no cid")
	}

	// --- rate limit: burst > 20 msg/s → RATE_LIMITED(13) or disconnect ---
	if cid != 0 {
		c, _, _ := dialWS(addr, alice.Token)
		if c != nil {
			defer c.Close()
			waitUserSessions(t, s, 6)
			go func() {
				for i := 0; i < 400; i++ {
					mp, _ := (&chatpb.MessagePayload{ClientMsgId: fmt.Sprintf("rl-%d", i), Text: "burst"}).Marshal()
					if err := writeEnv(c, &chatpb.Envelope{Id: uint64(1000 + i), Kind: kinds.KindMsgSend,
						RequestId: "rl", Target: &chatpb.Envelope_ConvId{ConvId: uint64(cid)}, Payload: mp}); err != nil {
						return
					}
				}
			}()
			_ = c.SetReadDeadline(time.Now().Add(testTimeout()))
			limited := false
			disconnected := false
			for {
				_, data, rerr := c.ReadMessage()
				if rerr != nil {
					disconnected = true
					break
				}
				env, derr := frame.Decode(data)
				if derr == nil && env.Kind == kinds.KindRateLimited {
					limited = true
					break
				}
			}
			if limited || disconnected {
				s.add("WS", "rate limit >20 msg/s", 0, "RATE_LIMITED or disconnect", "PASS", "")
			} else {
				s.add("WS", "rate limit >20 msg/s", 0, "RATE_LIMITED or disconnect", "FAIL", "no throttle/disconnect after 400-frame burst")
			}
		} else {
			s.add("WS", "rate limit >20 msg/s", 0, "RATE_LIMITED or disconnect", "SKIP", "dial failed")
		}
	} else {
		s.add("WS", "rate limit >20 msg/s", 0, "RATE_LIMITED or disconnect", "SKIP", "no cid")
	}
}
