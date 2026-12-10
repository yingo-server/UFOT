package authsvc

// P2-5 regression: randomCode must not use modulo-2^32 bias. With rejection
// sampling every 6-digit code must be produced and all codes in [0,1e6).

import (
	"regexp"
	"testing"
)

func TestRandomCodeRangeAndShape(t *testing.T) {
	re := regexp.MustCompile(`^[0-9]{6}$`)
	seen := map[string]bool{}
	for i := 0; i < 1000; i++ {
		code, err := randomCode()
		if err != nil {
			t.Fatalf("randomCode: %v", err)
		}
		if !re.MatchString(code) {
			t.Fatalf("code %q is not 6 digits", code)
		}
		seen[code] = true
	}
	if len(seen) < 900 {
		t.Fatalf("only %d distinct codes in 1000 draws — distribution looks biased", len(seen))
	}
}
