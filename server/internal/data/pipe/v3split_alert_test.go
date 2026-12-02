package pipe

import (
	"errors"
	"os"
	"strings"
	"testing"

	"github.com/yingo-server/UFOT/server/internal/pkg/log"
)

// TestV3SplitFailureAlert locks 5.20: consecutive failures reach the threshold
// and produce an ERROR log; a success resets the streak so a fresh burst must
// accumulate a full threshold again before the next alert.
func TestV3SplitFailureAlert(t *testing.T) {
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	log.SetOutput(w)
	defer log.SetOutput(os.Stdout)
	v := &v3Split{lg: log.For("v3split-test")}
	fail := errors.New("offer failed")
	for i := uint64(1); i < v3FailureAlertEvery; i++ {
		v.recordFailure("offer", fail)
	}
	v.recordFailure("offer", fail) // 第 16 次 → 应当告警一次
	if v.stFailed.Load() != v3FailureAlertEvery {
		t.Fatalf("failed count = %d, want %d", v.stFailed.Load(), v3FailureAlertEvery)
	}
	v.consecFail.Store(0)          // 模拟一次成功后的清零
	v.recordFailure("offer", fail) // 新串第 1 次，不告警
	w.Close()
	buf := make([]byte, 1<<16)
	n, _ := r.Read(buf)
	got := string(buf[:n])
	if strings.Count(got, "consecutive offer failures") != 1 {
		t.Fatalf("expected exactly one ERROR alert, got %d: %q", strings.Count(got, "consecutive offer failures"), got)
	}
}
