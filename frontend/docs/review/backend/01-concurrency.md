# 第 1 章 并发正确性（22 宗罪 + 20 小罪）

### 罪 1.1：启动时直接 `panic` 配置错误
`server/cmd/chatd/assemble.go:356`、`:362`、`:577`
- **危险**：`cookie_same_site=none` 非 HTTPS 时 panic，media 初始化失败 panic，`main()` 无 recover，用户看到 stack trace 而非 exit code。
- **正确**：返回 `fmt.Errorf("%w", err)`，让 `run()` 映射 exit code。
- **出处**：Effective Go "Error Handling"；Google Go Style Guide §5.1。

### 罪 1.2：`go q.pump(context.Background(), ...)` 无法停止的 goroutine
`server/internal/bridge/egress/egress.go:85`
- **危险**：每 layer 一个永久 pump，`pump()` 只监听 `ctx.Done()`（`:234-238`），ctx 永不 Done。SIGTERM 后 `DrainWithContext` 另起 drain 竞争同 channel。
- **正确**：`Egress` 持有派生 ctx，`New(ctx, cfg)` 或 `Enqueue(ctx, ...)`。
- **出处**：Go Concurrency Patterns "Context"。

### 罪 1.3：Bus 订阅 goroutine 退订后永久阻塞
`server/internal/bridge/pipeline.go:103-114` + `server/internal/bus/bus.go:81-118`
- **危险**：`for f := range ch` 永久阻塞，退订函数明确不关 channel（`:80` 注释）。session TTL 30s 重订阅 → 一天泄漏数千 goroutine。
- **正确**：退订 close channel，或 select ctx.Done/unsub。
- **出处**：Go blog "Pipelines and cancellation"。

### 罪 1.4：4 处 `_ = recover()` 静默吞故障
`server/internal/bridge/supervisor/supervisor.go:158`、`server/internal/pipedef/stage.go:79`、`server/internal/user/app/server.go:53`、`server/internal/pkg/signalset/signalset.go:69`
- **危险**：drain 回调 panic 被吞，supervisor 以为成功，带未刷盘数据退出。
- **正确**：recover 记日志 + 失败上抛。
- **出处**：Kubernetes controller-runtime `HandleCrash()` 对比。

### 罪 1.5：5 组件写 `errCh`（容量 4）只消费一次
`server/cmd/chatd/assemble.go:661-690`
- **危险**：首错 return 后其余写永久阻塞 goroutine。
- **正确**：`errgroup.WithContext`。
- **出处**：Go `x/sync/errgroup` 官方模式。

### 罪 1.6：`pipe.Run` 错误被吞成 nil
`server/cmd/chatd/assemble.go:663`：`go func(){ a.pipe.Run(ctx); errCh <- nil }()`
- **危险**：数据层写库挂了，客户端仍收到 ACK，以为持久化成功。
- **正确**：检查 err 并上抛。

### 罪 1.7：shutdown 用 `context.Background()` 造超时 ctx
`server/cmd/chatd/assemble.go:705`
- **危险**：与 runCtx 脱钩，超时强退可能留半事务。
- **正确**：从 runCtx 派生 `context.WithTimeout(ctx, timeout)`。

### 罪 1.8：`time.After(50ms)` 拍脑袋同步
`server/cmd/chatd/assemble.go:716-719`
- **危险**："给 dispatcher 一点时间"是非确定性同步，负载高时 50ms 不够，低时浪费。
- **正确**：用 WaitGroup 或 channel 精确等待 dispatcher 排空。

### 罪 1.9：TUI 模式 `go a.run(ctx)` 错误被丢弃
`server/cmd/chatd/main.go:145`：`go func() { _ = a.run(ctx) }()`
- **危险**：run 失败 TUI 继续显示 ready，运维被误导。
- **正确**：错误送 channel，TUI 显示并退出。

### 罪 1.10：Jobber 包级全局 `running` map
`server/internal/data/job/jobber.go:215-219`
- **危险**：两个 Jobber 实例同名 job 互相返回 `ErrRunning`。
- **正确**：移到 `Jobber` 结构体字段。

### 罪 1.11：adaptive flag-off 后本进程永久失效
`server/cmd/chatd/adaptive.go:98-103`
- **危险**：flag 关闭时 goroutine `return`，之后 SIGHUP 再打开不会重启控制循环，需重启进程。
- **正确**：不 return，继续循环但跳过控制逻辑。

### 罪 1.12：v3 deliverLoop 每短连接挂 5s goroutine
`server/cmd/chatd/v3hooks.go:123-140`
- **危险**：虽有 ctx/Done/WireKnown/timer 四路退出（写得不错），但 5s 窗口内每个秒断连接仍挂一个 goroutine + subscription。连接风暴下放大。
- **正确**：缩短等待或复用 wire-known 判定。

### 罪 1.13：mailbox `Stats()` 两层锁嵌套顺序不一致
`server/internal/bus/mailbox/hub.go:105,230-241`
- **危险**：`Stats()` 持 hub.mu 后逐个取 user.mu，`Offer` 只持 user.mu，锁顺序不对称有死锁风险。
- **正确**：先复制 users 切片再逐个取锁，或统一锁顺序。

### 罪 1.14：`session.SetClock` 无锁写
`server/internal/bridge/session/session.go:67`
- **危险**：无锁写 `m.now`，而 `touch/Sweep` 无锁读。
- **正确**：加锁或只在构造前设置。

### 罪 1.15：`Conn.closeErr` 跨 goroutine 无同步
`server/internal/user/net/ws/acceptor.go:176-181`
- **危险**：`closeOnce` 内写 `closeErr`，`Close()` 返回时读，无 happens-before 保证。
- **正确**：用 atomic.Value 或 mutex 保护。

### 罪 1.16：`CloseFlush` 阻塞等 `flushed`
`server/internal/user/net/ws/acceptor.go:190-213`
- **危险**：虽 `flushed` 在 `:355` 初始化非 nil，但 writeLoop 必须保证 close；若 writeLoop 已异常退出，等满 budget 才返回。
- **正确**：writeLoop defer close(flushed)。

### 罪 1.17：`pushsvc.Notify` 同步串行阻塞热路径
`server/internal/pushsvc/pushsvc.go:223-241` + `assemble.go:407`
- **危险**：在 flusher fan-out 路径对每个订阅串行 HTTP 调用，慢 push 服务阻塞消息投递。
- **正确**：异步 worker pool + context timeout。

### 罪 1.18：`driverVarLimit` 用 `context.Background()` 拿连接
`server/internal/data/store/sqlite/msgwriter.go:63`
- **危险**：DB 卡住时永久阻塞启动。
- **正确**：传 ctx 或加超时。

### 罪 1.19：`flusher.run` timer reset 模式重复 3 处
`server/internal/data/pipe/flusher.go:175-181,184-187`
- **危险**：timer stop/drain/reset 样板代码重复，易漏 drain 导致丢 tick。
- **正确**：抽 `resetTimer(t, d)` helper。

### 罪 1.20：`egress.Enqueue` 里 `go q.pump` 在持锁外启动但 q 共享
`server/internal/bridge/egress/egress.go:80-88`
- **危险**：锁释放后 pump 已启动，若两 goroutine 同时 Enqueue 同 layer，第二个可能拿到未完全初始化的 q（虽有 mu 保护 map，但语义脆弱）。
- **正确**：用 `sync.Once` 或双检锁确保单 pump。

### 罪 1.21：signalset Watch 回调 panic 被吞
`server/internal/pkg/signalset/signalset.go:69`
- **危险**：handler panic 静默，信号丢失。
- **正确**：记录并继续处理后续信号。

### 罪 1.22：`assembly.run` 的 errCh 容量 4 但启动 5 个组件
`server/cmd/chatd/assemble.go:661-666`
- **危险**：即使首错被消费，若两个组件同时出错，第 5 个写阻塞。
- **正确**：容量 = 组件数，或非阻塞写 + select ctx。

#### 并发小罪（20）
1. `bus.go:19` `ChanCap=1024` 魔法数无注入。
2. `bus.go:155-161` drop 无 per-subscriber 标识。
3. `plane.go:149` `Subscribe` 用 Background 读 Cursor 无超时。
4. `plane.go:266` `c.Credit()` 重复加锁。
5. `pipeline.go:97-99` `OnNack` 遍历 map 无锁。
6. `egress.go:85` 已列罪 1.2。
7. `session.go:67` 已列罪 1.14。
8. `acceptor.go:176-181` 已列罪 1.15。
9. `assemble.go:705` 已列罪 1.7。
10. `assemble.go:716-719` 已列罪 1.8。
11. `main.go:145` 已列罪 1.9。
12. `pipe.go:353-357` 5 goroutine 生命周期分散。
13. `flusher.go:175-181` 已列罪 1.19。
14. `jobber.go:216-219` 已列罪 1.10。
15. `pushsvc.go:223-241` 已列罪 1.17。
16. `signalset.go:68-70` 已列罪 1.21。
17. `adaptive.go:85-95` 已列罪 1.11。
18. `v3hooks.go:123-140` 已列罪 1.12。
19. `hub.go:230-241` 已列罪 1.13。
20. `assemble.go:661-666` 已列罪 1.22。

---

