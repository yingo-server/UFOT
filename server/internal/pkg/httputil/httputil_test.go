package httputil

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestWriteJSONSetsHeadersAndBody(t *testing.T) {
	rec := httptest.NewRecorder()
	WriteJSON(rec, http.StatusCreated, map[string]string{"ok": "yes"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusCreated)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/json; charset=utf-8" {
		t.Fatalf("Content-Type = %q", ct)
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("Cache-Control = %q", cc)
	}
	var body map[string]string
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("invalid JSON body: %v (%q)", err, rec.Body.String())
	}
	if body["ok"] != "yes" {
		t.Fatalf("body = %v", body)
	}
}

func TestWriteJSONWithRequestID(t *testing.T) {
	rec := httptest.NewRecorder()
	WriteJSONWithRequestID(rec, http.StatusOK, map[string]bool{"ok": true}, "req-123")
	if id := rec.Header().Get("X-Request-ID"); id != "req-123" {
		t.Fatalf("X-Request-ID = %q", id)
	}
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
}

func TestWriteJSONEmptyRequestIDOmitsHeader(t *testing.T) {
	rec := httptest.NewRecorder()
	WriteJSONWithRequestID(rec, http.StatusOK, true, "")
	if id := rec.Header().Get("X-Request-ID"); id != "" {
		t.Fatalf("X-Request-ID = %q, want empty", id)
	}
}
