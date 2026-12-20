package main

// assembly_lifecycle.go: run / drain / reload lifecycle (moved from assemble.go).

import (
	"context"
	"encoding/json"
	"fmt"
	"github.com/yingo-server/UFOT/server/internal/proto/gen/chatpb"
	"github.com/yingo-server/UFOT/server/internal/proto/kinds"
	"github.com/yingo-server/UFOT/server/internal/user/net/frame"
	"strings"
	"time"
)

// run starts the four long-lived components and blocks until one of them fails
// or ctx is canceled.
func (a *assembly) run(ctx context.Context) error {
	a.runCtx = ctx // v3 deliverLoop 的根 ctx（SIGTERM cancel → 全部收敛）
	if a.v3Hooks != nil {
		a.v3Hooks.runCtx = ctx
	}
	// CORE-1 自适应控制器：adaptive_control_enabled=false（默认）时不启动、
	// 不写 effective[cid]——机制层保持静态 flag 默认（50/2000）。
	startAdaptiveControl(ctx, a)
	// Five long-lived components. errCh is buffered to the component count
	// and every send is ctx-guarded so a component that errors after the
	// first failure cannot block forever (罪 1.5 / 1.22).
	errCh := make(chan error, 5)
	report := func(err error) {
		select {
		case errCh <- err:
		case <-ctx.Done():
		}
	}
	go func() { report(a.user.Run(ctx)) }()
	go func() {
		a.pipe.Run(ctx)
		// pipe.Run has no error return; if it exits while ctx is still
		// active the peer stream died unexpectedly — surface that rather
		// than report a false success (罪 1.6).
		// ctx 仍活着而 pipe 退出了 = 数据层意外死亡；正常关停（ctx canceled）
		// 必须静默，否则 systemd 会看到假失败。
		if ctx.Err() == nil {
			report(fmt.Errorf("chatd: data pipe stopped unexpectedly"))
		}
	}()
	go func() { report(a.pipeline.Run(ctx)) }()
	go func() { report(a.admin.Run(ctx)) }()
	go func() { report(a.adminREST.Run(ctx)) }()

	a.lg.Info("chatd ready",
		"mode", a.cfg.Mode,
		"listen", a.user.Addr(),
		"admin_listen", a.admin.Addr(),
		"admin_rest_listen", a.cfg.AdminRESTListen,
		"hot_db", a.cfg.HotDB,
		"cold", a.cold != nil,
		"flags", a.flags.Version())

	// job plane: scheduler starts with the rest of the process; ctx cancel
	// (SIGTERM) stops scheduling, in-flight archives stop at the batch
	// boundary and resume idempotently on the next start.
	a.jobs.start(ctx)

	select {
	case <-ctx.Done():
		return nil
	case err := <-errCh:
		if err != nil {
			return err
		}
		return nil
	}
}

// shutdown implements the cross-layer SIGTERM order (B-05/B-06 revised):
//
//  1. stop the admin ingress planes first (adminREST.Drain + admin.Drain) —
//     an in-flight admin ban/broadcast must not be hard-cut AFTER the user
//     and data layers already drained (audit half-records);
//  2. usergw.Drain (stop accept, ERROR{SHUTDOWN}, flush forwarder, BYE)
//  3. pipe.Drain (final group commit; acks flushed)
//  4. pipeline.Drain (bridge peers/egress)
//  5. bridge.Close (last)
//
// The drain deadline comes from a FRESH Background-derived ctx (B-06): the
// caller cancels the run ctx BEFORE calling shutdown, so every Run() loop
// has already exited — Drain no longer races pipe.Run/writeCh on the same
// channel. Decoupling from runCtx is the point here, not a bug (罪 1.7's
// concern is addressed by the caller's cancel-first ordering).
func (a *assembly) shutdown() {
	timeout := time.Duration(a.cfg.ShutdownTimeout) * time.Second
	if timeout <= 0 {
		timeout = 30 * time.Second
	}
	// B-06: independent drain deadline. The run ctx was canceled by the
	// caller (quit / run error path) so all Run()s are exiting already.
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	a.lg.Info("draining", "timeout_s", int(timeout/time.Second))

	// 1. admin planes first (B-05): Drain stops accepting and waits for
	// in-flight admin requests, instead of Close's immediate connection
	// reset after everything else already drained.
	if a.adminREST != nil {
		if err := a.adminREST.Drain(ctx); err != nil {
			a.lg.Warn("adminREST drain", "err", err.Error())
		}
	}
	if a.admin != nil {
		if err := a.admin.Drain(ctx); err != nil {
			a.lg.Warn("admin drain", "err", err.Error())
		}
	}
	if a.user != nil {
		if err := a.user.Drain(ctx); err != nil {
			a.lg.Warn("usergw drain", "err", err.Error())
		}
	}
	// Wait precisely for the dispatcher loop to exit before Drain closes
	// writeCh; no arbitrary 50ms sleep that can lose in-flight frames (罪 1.8).
	if a.pipe != nil {
		a.pipe.WaitRun(ctx)
		a.pipe.Drain(ctx)
	}
	if a.pipeline != nil {
		a.pipeline.Drain(ctx)
	}
	if a.bridge != nil {
		_ = a.bridge.Close()
	}
	a.lg.Info("drain complete")
}

// close releases the databases (last step, after every layer stopped).
func (a *assembly) close() {
	if a.metricsSrv != nil {
		a.metricsSrv.Stop() // 抓取监听先停：drain 期间不再暴露内部计数
	}
	if a.jobs != nil {
		a.jobs.stop() // scheduler ctx is derived from the run ctx too; idempotent
	}
	if a.cold != nil {
		_ = a.cold.Close()
	}
	if a.hot != nil {
		_ = a.hot.Close()
	}
	if a.adminDB != nil {
		_ = a.adminDB.Close()
	}
}

// reload implements SIGHUP (whitelist: policy + feature flags + rate limits).
// Anything else (listen address, keys, DB paths) requires a restart.
func (a *assembly) reload(ctx context.Context) {
	if a.pipeline != nil {
		a.refreshBridgeCaps()
	}
	if a.policy != nil {
		changed, err := a.policy.Reload()
		if err != nil {
			a.lg.Warn("policy reload failed; keeping previous snapshot", "err", err.Error())
		} else {
			a.lg.Info("policy reloaded", "changed", strings.Join(changed, ","), "version", a.policy.Current().Version)
			// The write_path tunables are read by the flusher each batch;
			// re-apply them so a reloaded batch_size / flush_interval takes
			// effect on the next group commit without a restart.
			if a.pipe != nil {
				a.pipe.SetWritePolicy(a.policy.Current().Policy)
			}
		}
	}
	// The freshly reloaded rate_limit section is pushed into the user
	// gateway's limiter (see limitwire.go for the mapping semantics).
	// The limiter stores rules in an atomic pointer: the swap is lock-free
	// and immediately visible to every live connection's verdict path.
	if a.policy != nil && a.user != nil && a.cfg.RateLimitEnabled {
		snap := a.user.Policy().Snapshot()
		snap.Limits = limitFromPolicy(a.policy.Current().Policy, snap.Limits)
		a.user.ReloadPolicy(snap)
		a.lg.Info("rate limits refreshed from policy",
			"msg_per_user_per_min", a.policy.Current().Policy.RateLimit.MsgPerUserPerMin)
	}
	stored, err := a.hot.AllFlags(ctx)
	if err != nil {
		a.lg.Warn("flag reload failed", "err", err.Error())
		return
	}
	next := map[string]any{}
	for _, f := range stored {
		var v any
		if err := json.Unmarshal([]byte(f.Value), &v); err == nil {
			next[f.Key] = v
		}
	}
	version := a.flags.Apply(next)

	// Re-publish to every live connection (embedded: all users are here).
	if a.user == nil {
		return
	}
	flags := make(map[string]string, len(next))
	for k, v := range next {
		if s, ok := v.(string); ok {
			flags[k] = s
			continue
		}
		if b, merr := json.Marshal(v); merr == nil {
			flags[k] = strings.Trim(string(b), `"`)
		}
	}
	payload, merr := (&chatpb.FeatureFlags{Version: uint32(version), Flags: flags}).Marshal()
	if merr != nil {
		a.lg.Warn("flag frame encode failed", "err", merr.Error())
		return
	}
	body, ferr := frame.Encode(&chatpb.Envelope{Kind: kinds.KindFeatureFlags, Payload: payload})
	if ferr != nil {
		return
	}
	sent := a.user.Broadcast(body)
	a.lg.Info("feature flags republished", "version", version, "conns", sent)
}
