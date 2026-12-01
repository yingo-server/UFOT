package main

import (
	"strings"
	"testing"
)

func TestParseTopLevelTomlKeys(t *testing.T) {
	body := `
# comment
mode = "embedded"
listen = "127.0.0.1:8080"
[feature_flags]
video_enabled = false
`
	keys, _ := parseTopLevelTomlKeys(body)
	want := []string{"mode", "listen"}
	if len(keys) != len(want) {
		t.Fatalf("got %v, want %v", keys, want)
	}
	for i := range want {
		if keys[i] != want[i] {
			t.Fatalf("got %v, want %v", keys, want)
		}
	}
}

func TestCheckConfig(t *testing.T) {
	e := &environment{getenv: func(string) string { return "" }}
	e.readFile = func(path string) ([]byte, error) {
		return []byte("mode = \"embedded\"\nrate_limit_enabeld = false\n"), nil
	}
	c := checkConfig(e)
	if c.Status != checkFail || !strings.Contains(c.Detail, "rate_limit_enabeld") {
		t.Fatalf("typo'd key must FAIL, got %+v", c)
	}

	e.readFile = func(path string) ([]byte, error) {
		return []byte("mode = \"embedded\"\nwatchdog_interval_sec = 7\n"), nil
	}
	if c := checkConfig(e); c.Status != checkWarn {
		t.Fatalf("reserved key must WARN, got %+v", c)
	}

	e.readFile = func(path string) ([]byte, error) {
		return []byte("mode = \"embedded\"\n"), nil
	}
	if c := checkConfig(e); c.Status != checkOK {
		t.Fatalf("known keys must be OK, got %+v", c)
	}

	e.readFile = func(path string) ([]byte, error) {
		return nil, &notFoundErr{msg: "missing"}
	}
	if c := checkConfig(e); c.Status != checkSkip {
		t.Fatalf("missing file must SKIP, got %+v", c)
	}
}
