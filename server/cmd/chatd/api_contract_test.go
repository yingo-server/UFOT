package main

// api_contract_test.go: end-to-end API contract acceptance suite.
//
// It boots the REAL embedded assembly (real SQLite hot DB, real admin DB, real
// transports, real WS acceptor, real REST listeners on ephemeral ports) and
// drives every documented endpoint of the 1.0 surface:
//
//   - user-plane HTTP   (/api/auth/*, /healthz)
//   - media plane       (/api/media/*)
//   - admin-plane REST  (/api/v1/*)   — loopback listener a.adminREST.Addr()
//   - WebSocket frames  (WS handshake, PING/PONG, MSG_SEND/ACK, SYNC, CONV,
//                        non-member 403, rate limit)
//
// Nothing is mocked. Each probe records {endpoint, got, want, verdict} and the
// whole run emits one PASS/FAIL table via t.Log, plus a final tally and the
// list of failing endpoints with a body snippet.
//
// The suite is split per surface (one file per surface, see
// api_contract_user_test.go / api_contract_admin_test.go /
// api_contract_ws_test.go); this file keeps the assembly boot + suite harness
// + the section driver.
import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/yingo-server/UFOT/server/internal/pkg/log"
)

// ---------------------------------------------------------------- assembly

// startContractAssembly boots the real process wiring in dev mode (APP_ENV=dev
// + dev OTP enabled, so the fixed 123456 code is accepted) and provisions the
// bootstrap admin from the environment. It mirrors startAssembly but flips the
// dev-specific knobs this suite needs.
func startContractAssembly(t *testing.T) *assembly {
	t.Helper()
	t.Setenv("APP_ENV", "dev")
	t.Setenv("UFOT_ADMIN_USER", "rootadmin")
	t.Setenv("UFOT_ADMIN_PASSWORD", "root-admin-pass-1234567")

	log.SetLevel(log.ErrorLevel)
	if os.Getenv("CHATD_TEST_LOG") == "debug" {
		log.SetLevel(log.DebugLevel)
	}

	cfg := testConfig(t)
	cfg.DevOTP = true
	// The admin REST dispatcher proxy is configured with the *literal*
	// admin_listen at assembly time (before Run binds). With ":0" it could
	// never reach the injector, so high-risk frame dispatch would 503. Hand it
	// a concrete loopback port (as a real deployment does) so the full
	// proxy → injector → bus path is exercised.
	if ln, err := net.Listen("tcp", "127.0.0.1:0"); err == nil {
		cfg.AdminListen = ln.Addr().String()
		ln.Close()
	}

	a, err := newAssembly(cfg, log.For("chatd-contract"))
	if err != nil {
		t.Fatalf("newAssembly: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- a.run(ctx) }()

	deadline := time.Now().Add(testTimeout())
	for time.Now().Before(deadline) {
		if addr := a.user.Addr(); addr != "" && !strings.HasSuffix(addr, ":0") {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if strings.HasSuffix(a.user.Addr(), ":0") {
		cancel()
		t.Fatalf("user gateway did not start listening")
	}
	t.Cleanup(func() {
		cancel()
		select {
		case <-done:
		case <-time.After(testTimeout()):
			t.Errorf("assembly did not stop")
		}
		a.close()
	})
	return a
}

// ---------------------------------------------------------------- suite

type contractRow struct {
	Method  string
	Path    string
	Got     int
	Want    string // human expectation, may be "200" or "401 (REFRESH_REPLAY)"
	Verdict string // PASS / FAIL / SKIP
	Note    string // failure reason / body snippet / skip reason
}

type suite struct {
	t    *testing.T
	a    *assembly
	base string
	rows []contractRow
}

func (s *suite) add(method, path string, got int, want string, verdict, note string) {
	s.rows = append(s.rows, contractRow{Method: method, Path: path, Got: got, Want: want, Verdict: verdict, Note: note})
}

// expect records PASS when got==wantStatus and (optional) all mustContain
// substrings are present in the body; otherwise FAIL with a body snippet.
func (s *suite) expect(method, path string, got int, body []byte, wantStatus int, wantLabel string, mustContain ...string) {
	label := wantLabel
	if label == "" {
		label = fmt.Sprintf("%d", wantStatus)
	}
	if got != wantStatus {
		s.add(method, path, got, label, "FAIL", "status mismatch; body="+snippet(body))
		return
	}
	lower := strings.ToLower(string(body))
	for _, mc := range mustContain {
		if !strings.Contains(lower, strings.ToLower(mc)) {
			s.add(method, path, got, label, "FAIL", fmt.Sprintf("missing %q; body=%s", mc, snippet(body)))
			return
		}
	}
	s.add(method, path, got, label, "PASS", "")
}

func snippet(b []byte) string {
	s := strings.TrimSpace(string(b))
	if len(s) > 240 {
		s = s[:240] + "…"
	}
	return s
}

// do issues a request with optional cookie token + headers and returns status
// and body.
func (s *suite) do(method, url string, body []byte, contentType string, hdr map[string]string) (int, []byte) {
	var rdr io.Reader
	if body != nil {
		rdr = bytes.NewReader(body)
	}
	req, err := http.NewRequest(method, url, rdr)
	if err != nil {
		s.t.Fatalf("new request %s %s: %v", method, url, err)
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		s.t.Fatalf("%s %s: %v", method, url, err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, raw
}

func (s *suite) authHdr(token string) map[string]string {
	return map[string]string{"Cookie": "access_token=" + token}
}

func (s *suite) postJSONAuth(path, token, body string) (int, []byte) {
	return s.do(http.MethodPost, s.base+path, []byte(body), "application/json", s.authHdr(token))
}
func (s *suite) postJSON(path, body string) (int, []byte) {
	return s.do(http.MethodPost, s.base+path, []byte(body), "application/json", nil)
}

// ---------------------------------------------------------------- test

func TestAPIContract(t *testing.T) {
	a := startContractAssembly(t)
	s := &suite{t: t, a: a, base: "http://" + a.user.Addr()}

	contractAuth(s)
	users := contractMedia(s) // returns guest users still valid for later reuse
	contractAdmin(s, users)   // admin REST surface
	contractWS(s, users)      // WebSocket frame contract

	// ---- emit the table ----
	var pass, fail, skip int
	var failed []contractRow
	var b strings.Builder
	b.WriteString("\n")
	fmt.Fprintf(&b, "%-44s %-8s %-20s %-6s\n", "端点", "状态码", "期望", "判定")
	for _, r := range s.rows {
		ep := r.Method + " " + r.Path
		fmt.Fprintf(&b, "%-44s %-8d %-20s %-6s\n", trunc(ep, 44), r.Got, r.Want, r.Verdict)
		switch r.Verdict {
		case "PASS":
			pass++
		case "SKIP":
			skip++
		default:
			fail++
			failed = append(failed, r)
		}
	}
	fmt.Fprintf(&b, "\n合计: PASS=%d FAIL=%d SKIP=%d (共 %d 个探测点)\n", pass, fail, skip, len(s.rows))
	if len(failed) > 0 {
		b.WriteString("\nFAIL 明细:\n")
		for _, r := range failed {
			fmt.Fprintf(&b, "  - %s %s | got=%d want=%s | %s\n", r.Method, r.Path, r.Got, r.Want, r.Note)
		}
	}
	t.Log(b.String())
	// A FAIL row must fail the test. Printing a table with failures while
	// returning green made CI lie about the WS contract (e.g. 202 fan-out).
	if len(failed) > 0 {
		t.Fatalf("API contract: %d/%d probes failed; see table above", len(failed), len(s.rows))
	}
}

func trunc(s string, n int) string {
	if len(s) <= n {
		return s
	}
	if n <= 1 {
		return s[:n]
	}
	return s[:n-1] + "…"
}

// contractAuth exercises the user-facing authsvc HTTP surface.
// It returns the phone-based account that later sections can reuse.
