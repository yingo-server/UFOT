package main

// assembly_http.go: HTTP handlers and CORS/mux assembly (moved from assemble.go).

import (
	"context"
	"encoding/json"
	"fmt"
	"github.com/yingo-server/UFOT/server/internal/data/store"
	"github.com/yingo-server/UFOT/server/internal/mediasvc"
	"github.com/yingo-server/UFOT/server/internal/pkg/cors"
	"github.com/yingo-server/UFOT/server/internal/pkg/featureflags"
	"github.com/yingo-server/UFOT/server/internal/pkg/log"
	"net/http"
	"strings"
	"time"
)

// bootstrapFlags seeds sys_feature_flags with the compiled/config defaults for
// keys that are not in the DB yet, then loads the effective set. Existing
// values always win (flags are policy data: an admin change must survive a
// restart).
func (a *assembly) bootstrapFlags(ctx context.Context) error {
	seed := featureflags.Defaults()
	for k, v := range a.cfg.Flags {
		seed[k] = v
	}
	merged := map[string]any{}
	for k, v := range seed {
		merged[k] = v
	}
	existing, err := a.hot.AllFlags(ctx)
	if err != nil {
		return fmt.Errorf("chatd: read feature flags: %w", err)
	}
	have := map[string]bool{}
	for _, f := range existing {
		have[f.Key] = true
		var v any
		if err := json.Unmarshal([]byte(f.Value), &v); err == nil {
			merged[f.Key] = v
		}
	}
	for k, v := range seed {
		if have[k] {
			continue
		}
		body, err := json.Marshal(v)
		if err != nil {
			continue
		}
		if err := a.hot.UpsertFlag(ctx, &store.Flag{Key: k, Value: string(body)}); err != nil {
			return fmt.Errorf("chatd: seed feature flag %s: %w", k, err)
		}
	}
	a.flags = featureflags.NewFromMap(merged)
	return nil
}

// parseCookieSameSite maps the cookie_same_site config knob to an http.SameSite
// value. "none" is only legal when public_origin is HTTPS (browsers reject
// SameSite=None without Secure). Invalid combinations are returned as errors
// so the caller can fail startup with a clean exit code — never a panic.
func parseCookieSameSite(cfgValue, publicOrigin string) (http.SameSite, error) {
	switch strings.ToLower(strings.TrimSpace(cfgValue)) {
	case "none":
		if !strings.HasPrefix(publicOrigin, "https://") {
			return 0, fmt.Errorf("chatd: cookie_same_site=none requires https public_origin (got %q)", publicOrigin)
		}
		return http.SameSiteNoneMode, nil
	case "", "lax":
		return http.SameSiteLaxMode, nil
	default:
		return 0, fmt.Errorf("chatd: invalid cookie_same_site %q (want lax|none)", cfgValue)
	}
}

// buildHTTP is the single user-facing mux: everything the browser talks to
// lives on one port (Caddy proxies one upstream). An invalid cors_mode
// aborts startup (fail-fast: a security switch must not fall back open).
func (a *assembly) buildHTTP(auth http.Handler) (http.Handler, error) {
	mux := http.NewServeMux()
	mux.Handle("/api/auth/", auth)
	// media plane: same port as the gateway (bytes never ride the 64KB WS
	// frame — see server/internal/mediasvc doc comment).
	mediaSvc, merr := mediasvc.New(mediasvc.Deps{
		Dir:      a.cfg.MediaDir,
		Verifier: a.verifier,
		Media:    a.hot,
		Sys:      a.hot,
		Quota:    a.hot, // store.MediaQuota (SUM(size) accounting)
		Conv:     a.hot,
		QueryDB:  a.hot.DB,
		Logger:   log.For("media"),
	})
	if merr != nil {
		// media_dir is a config invariant: fail startup cleanly rather than
		// serve an upload endpoint that writes to nowhere. buildHTTP runs
		// during assembly, so this aborts startup deterministically with an
		// exit code (no panic/stack trace).
		return nil, fmt.Errorf("chatd: media service: %w", merr)
	}
	a.media = mediaSvc
	mux.Handle("/api/media/", mediaSvc.Routes())
	// push plane: /api/push/subscribe (browser push registration) — mounted
	// before the /api/ catch-all so the contract path wins.
	if a.push != nil {
		mux.Handle("/api/push/", a.push.Routes())
	}
	mux.HandleFunc("GET /healthz", a.healthz)
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		writeJSONStatus(w, http.StatusNotFound, map[string]any{"error": "unknown api path", "code": "NOT_FOUND"})
	})
	// Backend-only deployment: this process serves the API + WS surface and
	// NOTHING else. There is no embedded SPA — a client (web / desktop /
	// mobile) is a separate program that points at this server through its
	// own configuration (env: API base + WS url). The root path therefore
	// answers with the service descriptor instead of an HTML page.
	mux.HandleFunc("/", a.serviceRoot)
	// ONE CORS policy for the whole user-facing HTTP surface. It is applied
	// HERE, at the assembly layer, because a per-service implementation is
	// how the cross-origin surface silently rots: auth, media and push must
	// all answer a browser preflight the same way, and the /api fallback
	// must not leak a 405 to the preflight.
	policy, cerr := cors.New(a.cfg.CORSMode, a.cfg.PublicOrigin, a.cfg.CORSOrigins)
	if cerr != nil {
		return nil, fmt.Errorf("chatd: cors config: %w", cerr)
	}
	return policy.Middleware(mux), nil
}

// serviceRoot answers the root path with the service descriptor.
//
// Backend-only deployment: the process exposes the HTTP API, the WS endpoint
// and the health probe — no user interface. A client discovers the surface
// here and configures itself from it (API base + WS url).
func (a *assembly) serviceRoot(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/" {
		writeJSONStatus(w, http.StatusNotFound, map[string]any{"error": "not found", "code": "NOT_FOUND"})
		return
	}
	writeJSONStatus(w, http.StatusOK, map[string]any{
		"service": "UFOT",
		"role":    "backend",
		"surface": map[string]any{
			"http_api":  "/api/*",
			"websocket": "/ws",
			"health":    "/healthz",
			"auth":      "/api/auth/methods",
		},
	})
}

func (a *assembly) healthz(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	body := map[string]any{
		"ok":        true,
		"mode":      a.cfg.Mode,
		"uptime_ms": time.Since(a.started).Milliseconds(),
	}
	if a.user != nil {
		body["conns"] = a.user.Session().Count()
	}
	if err := a.hot.PingContext(ctx); err != nil {
		body["ok"] = false
		body["db"] = "unavailable"
		writeJSONStatus(w, http.StatusServiceUnavailable, body)
		return
	}
	body["db"] = "ok"
	writeJSONStatus(w, http.StatusOK, body)
}
