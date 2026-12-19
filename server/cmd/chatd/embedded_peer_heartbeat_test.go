package main

// Regression for the embedded bridge-peer heartbeat death (2026-12-19 P0):
// the bridge SessionManager registered its single in-process peer (embedded
// busPeer) as an ordinary connection and declared it dead after 60s without
// HELLO/PING heartbeats. OnDead closed the peer → Bridge.Close → every
// embedded pump exited → the pipeline stopped receiving any frame while the
// process still looked healthy (HTTP + user-layer local kinds kept working).
// Symptom in production: every 930/200/101 request timed out after ~60s uptime.
//
// The fix keeps the pipeline's in-process peer sessions alive in sweepLoop
// (they cannot send heartbeats; pipeline liveness == peer liveness). This test
// shrinks the TTL to 150ms and proves a JSON request still round-trips after
// several TTLs.

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/yingo-server/UFOT/server/internal/proto/kinds"
)

func TestEmbeddedPeerSurvivesHeartbeatTTL(t *testing.T) {
	a, _ := startAssembly(t)
	a.pipeline.SetSessionTTLs(150*time.Millisecond, time.Hour)

	base := "http://" + a.user.Addr()
	alice := loginGuest(t, base, "hb-a")
	bob := loginGuest(t, base, "hb-b")

	// Wait several heartbeat TTLs so the un-fixed Sweep would have killed the
	// bridge peer and closed the embedded transport.
	time.Sleep(600 * time.Millisecond)

	conn := dialTokenJSON(t, a.user.Addr(), alice.AccessToken)
	defer conn.Close()

	pl, _ := json.Marshal(map[string]any{"convType": 1, "memberIds": []int64{bob.UserID}})
	writeJSONFrame(t, conn, jsonEnvelope{ID: 1, Kind: kinds.KindConvCreate, RequestID: "hb-create", Payload: pl})
	env := readJSONKind(t, conn, kinds.KindConvDataResult, testTimeout())
	if env.RequestID != "hb-create" {
		t.Fatalf("931 request_id = %q, want hb-create", env.RequestID)
	}
}
