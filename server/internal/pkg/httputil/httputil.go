// Package httputil owns the ONE JSON response writer shared by every HTTP
// surface of this repository. Before it existed there were four near-identical
// writeJSON helpers (admin.go, admin/middleware/context.go, mediasvc,
// pushsvc) with subtly different behaviour: some swallowed encoding errors,
// some did not set Cache-Control, and none logged a truncated response.
//
// The admin plane's middleware.WriteError/WriteJSON remain the error-shape
// baseline (docs/review/backend/11-endpoints.md §11.9/11.11); this package is
// the transport-level primitive they and the other services delegate to.
package httputil

import (
	"encoding/json"
	"net/http"

	"github.com/yingo-server/UFOT/server/internal/pkg/log"
)

var jsonLog = log.For("http-json")

// WriteJSON writes v as a UTF-8 JSON response. Encoding failures are logged
// (the status line is already on the wire at that point) and never leave a
// half-written body silent. Cache-Control: no-store is set on every response
// because every JSON surface here is either auth-adjacent or admin-only.
func WriteJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(v); err != nil {
		jsonLog.Error("json response encode failed", "status", status, "err", err.Error())
	}
}

// WriteJSONWithRequestID is WriteJSON plus the admin request-id header. The
// admin plane uses it so every response carries the same correlation id that
// WriteError emits; other services use plain WriteJSON.
func WriteJSONWithRequestID(w http.ResponseWriter, status int, v any, requestID string) {
	if requestID != "" {
		w.Header().Set("X-Request-ID", requestID)
	}
	WriteJSON(w, status, v)
}
