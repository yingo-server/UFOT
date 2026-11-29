//go:build v3soak

// v3-on soak probe (opt-in): repeatedly exercises the WS data path under
// v3_bus_enabled to surface state-dependent regressions (frames silently
// dropped after N operations). Run with:
//
//	go test -tags v3soak ./server/cmd/chatd/ -run TestV3Soak -v
package main

import (
	"encoding/json"
	"fmt"
	"os"
	"testing"
	"time"

	"github.com/yingo-server/UFOT/server/internal/proto/gen/chatpb"
	"github.com/yingo-server/UFOT/server/internal/proto/kinds"
)

// TestV3Soak opens N sequential WS sessions under v3 and asserts every
// CONV_CREATE gets its 931 reply. A silent-drop regression shows up as the
// first iteration that times out.
func TestV3Soak(t *testing.T) {
	if os.Getenv("V3_TEST") != "1" {
		t.Skip("set V3_TEST=1 to run the v3 soak probe")
	}
	a, cancel := startAssembly(t)
	defer cancel()
	base := "http://" + a.user.Addr()
	addr := a.user.Addr()

	alice := guestUser(t, base, "soak-alice")
	bob := guestUser(t, base, "soak-bob")

	const rounds = 20
	for i := 0; i < rounds; i++ {
		conn, status, err := dialWS(addr, alice.Token)
		if err != nil || status != 101 {
			t.Fatalf("round %d: dial failed status=%d err=%v", i, status, err)
		}
		payload, _ := (&chatpb.ConvCreate{ConvType: 1, MemberIds: []uint64{uint64(bob.ID)}}).Marshal()
		_ = writeEnv(conn, &chatpb.Envelope{Id: uint64(i + 1), Kind: kinds.KindConvCreate,
			RequestId: fmt.Sprintf("soak-%d", i), Payload: payload})
		env, ok, seen := readKindT(conn, kinds.KindConvDataResult, 5*time.Second)
		if !ok {
			t.Fatalf("round %d: no 931 reply (seen=%v)", i, seen)
		}
		var res struct {
			OK bool `json:"ok"`
		}
		_ = json.Unmarshal(env.Payload, &res)
		if !res.OK {
			t.Fatalf("round %d: 931 not ok: %s", i, string(env.Payload))
		}
		conn.Close()
		time.Sleep(50 * time.Millisecond)
	}
	t.Logf("v3 soak: %d rounds OK", rounds)
}
