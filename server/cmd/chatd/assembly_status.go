package main

// assembly_status.go: SIGUSR1 status dump helpers (moved from assemble.go).

import (
	"encoding/json"
	"fmt"
	"github.com/yingo-server/UFOT/server/internal/data/pipe"
	"io"
	"runtime"
	"time"
)

// refreshBridgeCaps 把 Verifier 能力表恢复到当前配置集（SIGHUP 白名单）。
// 当前 policy.json 没有独立的 layer_caps 段，因此刷新为默认集；将来若加入
// 配置段，只需在此处构造 map 传进去，Verifier 侧已是原子快照。
func (a *assembly) refreshBridgeCaps() {
	if a.pipeline != nil {
		a.pipeline.SetLayerCaps(nil)
	}
}

// callStats returns the in-process call table occupancy for the status dump
// (active calls, users pinned in a call). Nil-safe for early/partial assembly.
func callStats(p *pipe.Pipe) map[string]int {
	if p == nil {
		return map[string]int{"active": 0, "users": 0}
	}
	calls, users := p.CallStats()
	return map[string]int{"active": calls, "users": users}
}

// dump is the SIGUSR1 status snapshot (stdout, one JSON line).
func (a *assembly) dump(w io.Writer) {
	snap := map[string]any{
		"mode":        a.cfg.Mode,
		"uptime_ms":   time.Since(a.started).Milliseconds(),
		"goroutines":  runtime.NumGoroutine(),
		"listen":      a.user.Addr(),
		"admin_addr":  a.admin.Addr(),
		"conns":       a.user.Session().Count(),
		"calls":       callStats(a.pipe),
		"flags_ver":   a.flags.Version(),
		"forwarder":   fmt.Sprintf("%+v", a.user.Forwarder().Stats()),
		"bridge":      a.pipeline.Snapshot(),
		"policy_path": a.cfg.PolicyPath,
	}
	if a.policy != nil {
		snap["policy_version"] = a.policy.Current().Version
	}
	// v3 背压指标（v3-bus-design §5.2 / 任务书 §1 要求 6）：现有 dump 暴露，
	// 不新增 HTTP 端点。PausedConns = credit 耗尽的连接数；Backpressured =
	// 全 conn PAUSED 的 uid 数；Suppressed = 双投递保护跳过的旧直投帧数。
	if a.v3 != nil && a.v3.Plane != nil {
		st := a.v3.Plane.Stats()
		snap["v3_bus"] = map[string]any{
			"paused_conns":   st.PausedConns,
			"backpressured":  st.Backpressured,
			"legacy_skipped": a.v3.v3LegacySkipped(),
		}
	}
	if h := a.v3Hooks; h != nil {
		// 全局开关视图（无 uid 语境）：只看 Enabled()，不判桶。
		snap["v3_bus_enabled"] = h.w != nil && h.w.Enabled != nil && h.w.Enabled()
	}
	if err := json.NewEncoder(w).Encode(map[string]any{
		"event":  "status_dump",
		"at":     time.Now().UTC().Format(time.RFC3339Nano),
		"status": snap,
	}); err != nil {
		// 响应已发出，写失败只能落日志（否则 dump 截断无人知）。
		a.lg.Error("status dump encode failed", "err", err.Error())
	}
}
