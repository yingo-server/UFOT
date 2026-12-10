package mediasvc

// P2-3 regression: a browser fetch() sends "application/json, text/plain, */*"
// in Accept but still expects the raw image bytes. wantsJSON must not flip the
// GET endpoint into metadata mode for that header.

import (
	"net/http/httptest"
	"testing"
)

func TestWantsJSONStrictNegotiation(t *testing.T) {
	cases := []struct {
		name   string
		accept string
		query  string
		want   bool
	}{
		{"explicit json", "application/json", "", true},
		{"json first with fallback", "application/json, text/plain, */*", "", true},
		{"browser fetch default", "text/plain, */*", "", false},
		{"html first json lower q", "text/html, application/json;q=0.9", "", false},
		{"json explicitly rejected", "application/json;q=0, image/*", "", false},
		{"wildcard only", "*/*", "", false},
		{"meta query overrides", "image/png", "?meta=1", true},
		{"no accept", "", "", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest("GET", "/api/media/abc"+tc.query, nil)
			if tc.accept != "" {
				r.Header.Set("Accept", tc.accept)
			}
			if got := wantsJSON(r); got != tc.want {
				t.Fatalf("wantsJSON(%q,%q) = %v, want %v", tc.accept, tc.query, got, tc.want)
			}
		})
	}
}
