package main

// wire_metrics.go: Prometheus scrape endpoint wiring (罪 7.3 / OPS: the
// metrics_listen key existed in deploy/ufot.toml but nothing read it).
// The listener binds the configured loopback address and exposes /metrics
// assembled from component collectors registered at assembly time.

import (
	"time"

	"github.com/yingo-server/UFOT/server/internal/pkg/metrics"
)

// newMetricsServer builds the registry, registers the base collectors and
// starts the scrape listener. A nil/empty address disables everything (the
// operator did not ask for metrics). A bind failure is a startup error: a
// silently missing scrape endpoint would hide monitoring regressions.
func newMetricsServer(cfg *config) (*metrics.Registry, *metrics.Server, error) {
	if cfg == nil || cfg.MetricsListen == "" {
		return nil, nil, nil
	}
	reg := &metrics.Registry{}
	srv := &metrics.Server{Reg: reg}
	if err := srv.Start(cfg.MetricsListen); err != nil {
		return nil, nil, err
	}
	return reg, srv, nil
}

// registerBaseMetrics registers the always-on collectors: process uptime.
// Component-specific metrics register their own closures where they own the
// state (see assembly wiring for admin limiter stats).
func registerBaseMetrics(reg *metrics.Registry, a *assembly) {
	if reg == nil {
		return
	}
	started := a.started
	reg.Register(func() []metrics.Metric {
		return []metrics.Metric{
			{
				Name:  "ufot_uptime_seconds",
				Help:  "Seconds since chatd assembly started.",
				Type:  "gauge",
				Value: time.Since(started).Seconds(),
			},
		}
	})
}

// registerDegradationMetrics exposes the two loud-degradation counters on
// /metrics (罪 12.12 / 12.17: degradation used to be log-only — a dropped
// metric scrape was invisible to monitoring). They are gauges read at scrape
// time from the assembly state, no hot-path locking.
func registerDegradationMetrics(reg *metrics.Registry, a *assembly) {
	if reg == nil || a == nil {
		return
	}
	reg.Register(func() []metrics.Metric {
		coldDown := 0.0
		if a.cold == nil {
			coldDown = 1
		}
		return []metrics.Metric{
			{
				Name:  "ufot_audit_store_degraded",
				Help:  "1 = cold DB unavailable: audit events are not persisting (罪 12.12/12.17 loud-degradation export).",
				Type:  "gauge",
				Value: coldDown,
			},
		}
	})
}

// registerV3SplitMetrics exposes the v3 gray-split bypass counters (罪 12.16:
// split failures were a bare atomic counter with no alerting surface; they
// now appear on /metrics so a rising ufot_v3_split_failed fires alerts).
func registerV3SplitMetrics(reg *metrics.Registry, a *assembly) {
	if reg == nil || a == nil || a.pipe == nil {
		return
	}
	reg.Register(func() []metrics.Metric {
		s := a.pipe.V3SplitStats()
		return []metrics.Metric{
			{Name: "ufot_v3_split_offered", Help: "frames actually written to the hub (no dedup).", Type: "counter", Value: float64(s.Offered)},
			{Name: "ufot_v3_split_deduped", Help: "in-bucket frames dropped by hub delivery_key dedup.", Type: "counter", Value: float64(s.Deduped)},
			{Name: "ufot_v3_split_bypassed", Help: "frames not in the gray bucket / master switch off.", Type: "counter", Value: float64(s.Bypassed)},
			{Name: "ufot_v3_split_failed", Help: "v3 Offer errors — alert when this rises.", Type: "counter", Value: float64(s.Failed)},
			{Name: "ufot_v3_split_broadcast", Help: "per-uid frames expanded from broadcasts.", Type: "counter", Value: float64(s.Broadcast)},
		}
	})
}
