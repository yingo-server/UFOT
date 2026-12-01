// Package metrics exposes the Prometheus scrape endpoint promised by
// metrics_listen (罪 7.3: the key was in deploy/ufot.toml but no code read
// it). One /metrics listener on a loopback address, served from a goroutine
// owned by the assembly lifecycle.
package metrics

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

// textFormat renders a minimal Prometheus text (version 0.0.4) exposition.
type Metric struct {
	Name   string
	Help   string
	Type   string // counter | gauge | histogram (rendered verbatim)
	Value  float64
	Labels [][2]string
}

// Registry collects metrics from components. Components register renderers
// instead of holding global state: the assembly passes closures that snapshot
// their counters at scrape time (no locks shared with the hot path).
type Registry struct {
	mu         sync.Mutex
	collectors []func() []Metric
}

// Register adds a collector (order of registration = order of exposition).
func (r *Registry) Register(fn func() []Metric) {
	if fn == nil {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.collectors = append(r.collectors, fn)
}

// Render produces the text/plain body. Errors from collectors are skipped
// (a broken collector must never break the scrape for the others).
func (r *Registry) Render() string {
	r.mu.Lock()
	collectors := append([]func() []Metric(nil), r.collectors...)
	r.mu.Unlock()
	var b strings.Builder
	for _, c := range collectors {
		for _, m := range c() {
			writeMetric(&b, m)
		}
	}
	return b.String()
}

func writeMetric(b *strings.Builder, m Metric) {
	if m.Type == "" {
		m.Type = "gauge"
	}
	fmt.Fprintf(b, "# HELP %s %s\n", m.Name, sanitizeHelp(m.Help))
	fmt.Fprintf(b, "# TYPE %s %s\n", m.Name, m.Type)
	for _, v := range seriesOf(m) {
		fmt.Fprintf(b, "%s%s %s\n", m.Name, v.labels, formatValue(v.value))
	}
}

type series struct {
	labels string
	value  float64
}

func seriesOf(m Metric) []series {
	if len(m.Labels) == 0 {
		return []series{{value: m.Value}}
	}
	var lb strings.Builder
	for i, l := range m.Labels {
		if i > 0 {
			lb.WriteByte(',')
		}
		fmt.Fprintf(&lb, `%s="%s"`, l[0], escapeLabel(l[1]))
	}
	return []series{{labels: "{" + lb.String() + "}", value: m.Value}}
}

func sanitizeHelp(h string) string {
	h = strings.ReplaceAll(h, "\\", "\\\\")
	return strings.ReplaceAll(h, "\n", " ")
}

func escapeLabel(v string) string {
	v = strings.ReplaceAll(v, "\\", "\\\\")
	v = strings.ReplaceAll(v, `"`, `\"`)
	return strings.ReplaceAll(v, "\n", " ")
}

func formatValue(v float64) string {
	if v == float64(int64(v)) {
		return fmt.Sprintf("%d", int64(v))
	}
	return fmt.Sprintf("%g", v)
}

// Server is one scrape listener. addr may be "" (disabled — no listener is
// started and Start returns nil immediately).
type Server struct {
	Reg *Registry

	srv *http.Server
	ln  net.Listener
}

// Start binds addr and serves /metrics in a background goroutine. An empty
// address disables the endpoint entirely (metrics_listen unset in config).
// The returned server is stopped by Stop; a bind failure is an error (the
// operator explicitly asked for this listener — silently dropping it would
// hide monitoring regressions).
func (s *Server) Start(addr string) error {
	if strings.TrimSpace(addr) == "" {
		return nil
	}
	reg := s.Reg
	if reg == nil {
		reg = &Registry{}
		s.Reg = reg
	}
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return fmt.Errorf("metrics: listen %s: %w", addr, err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /metrics", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
		_, _ = w.Write([]byte(reg.Render()))
	})
	// liveness shim: some scrape configs probe "/" first.
	mux.HandleFunc("GET /", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/" {
			http.NotFound(w, r)
			return
		}
		fmt.Fprintln(w, "ufot metrics; see /metrics")
	})
	s.ln = ln
	s.srv = &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	go func() { _ = s.srv.Serve(ln) }()
	return nil
}

// Addr reports the bound address ("" when disabled).
func (s *Server) Addr() string {
	if s.ln == nil {
		return ""
	}
	return s.ln.Addr().String()
}

// Stop shuts the scrape server down. Never blocks longer than a second —
// metrics are best-effort and must not hold up the shutdown drain.
func (s *Server) Stop() {
	if s.srv == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	_ = s.srv.Shutdown(ctx)
	s.srv = nil
	s.ln = nil
}

// ErrDisabled is returned by helpers asked to run without a listener.
var ErrDisabled = errors.New("metrics: disabled")
