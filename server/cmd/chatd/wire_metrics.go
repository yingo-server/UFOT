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
