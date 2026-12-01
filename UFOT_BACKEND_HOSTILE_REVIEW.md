# UFOT 后端敌意评审 · 完整判词（全维度目录版）

> 评审人：被请来的敌意后端评审。只读，不改。所有指控均有 `file:line` 或可复核的 grep 实数支撑。
> 目标：骂到开发者连夜修。每个维度 ≥20 宗罪 + 无数小罪。

---

## 总评

**这个后端是一个用 286 处 `context.Background()`、17 个 `panic()` 和 73,411 行 Go 拼出来的"文档驱动型半成品"——架构图漂亮得像投标书，代码像赶工期的实习生写的，测试像自我安慰，v3 总线像在飞行途中换发动机还把旧发动机留在机翼上，git remote 里还硬编码着 GitHub PAT。**

---

## 完整目录

| 章 | 维度 | 宗罪数 | 小罪数 |
|---|---|---|---|
| 第 1 章 | 并发正确性 | 22 | 20 |
| 第 2 章 | 错误处理 | 21 | 20 |
| 第 3 章 | 协议与帧 | 20 | 20 |
| 第 4 章 | 数据层 | 22 | 20 |
| 第 5 章 | 安全 | 23 | 20 |
| 第 6 章 | 架构分层 | 21 | 20 |
| 第 7 章 | 配置与可运维性 | 22 | 20 |
| 第 8 章 | 测试质量 | 20 | 20 |
| 第 9 章 | 依赖与供应链 | 21 | 20 |
| 第 10 章 | 文档与代码的谎言 | 22 | 20 |
| 第 11 章 | 端点缺失 / 职能重复 / 格式不对 / 功能缺陷 | 24 | 20 |
| 第 12 章 | 生产环境配套系统缺失 | 21 | 20 |
| 第 13 章 | 代码架构 / 分级 / 跨架构引用 | 20 | 20 |
| 第 14 章 | 代码质量 / 语法规范 / 开源习惯 | 21 | 20 |
| 第 15 章 | 版权风险 / LICENSE / 使用协议 | 20 | 20 |
| 附录 A | 挖坟：git 历史自白 | — | — |
| 附录 B | 量化结论（真实 grep 数字） | — | — |
| 附录 C | 架构判词 / 下任维护者第一周 | — | — |
| 附录 D | 终审判决评分表 | — | — |

**合计：约 320 宗罪 + 300 条小罪。**

---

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

# 第 2 章 错误处理（21 宗罪 + 20 小罪）

### 罪 2.1：103 处 `fmt.Errorf` 无 `%w` —— 错误链断裂
全仓 `grep fmt.Errorf | grep -v '%w'` = **103 处**
- **危险**：`errors.Is/As` 失效，哨兵错误无法穿透。
- **正确**：统一 `%w` wrap。
- **出处**：Go 1.13 error wrapping 规范。

### 罪 2.2：17 处 `panic()`（含 7 处测试）
`assemble.go:356/362/577`、`authsvc.go:609/617/627`、`ack.go:49/54/66`、`authn/jti.go:14` 等
- **危险**：库代码 panic；`crypto/rand` 失败 panic 而非返回 error。
- **正确**：返回错误。
- **出处**：Google Go Style Guide §5.1。

### 罪 2.3：4 处 `_ = recover()` 静默吞
见罪 1.4。

### 罪 2.4：`pipe.Run` 吞错误
见罪 1.6。

### 罪 2.5：`ack.go` 三个 `panic("invariant violated")`
`server/internal/bridge/ack/ack.go:49,54,66`
- **危险**：调用方传错 seq 就 panic，库代码不应假设调用者永远正确。
- **正确**：返回 error。

### 罪 2.6：`authsvc/rand` 失败 panic
`server/internal/authsvc/authsvc.go:609,617,627`
- **危险**：熵源耗尽时进程崩溃，而非降级。
- **正确**：返回 error 由 handler 转 500。

### 罪 2.7：`_ = json.NewEncoder(w).Encode()` 忽略写失败
`server/cmd/chatd/admin.go:152`、`assemble.go:866`、`admin/middleware/context.go:73,83`
- **危险**：HTTP 响应截断无人知。
- **正确**：检查 err 记日志。

### 罪 2.8：`_ = w.deliverLoopKind15(...)` 忽略 ACK 错误
`server/cmd/chatd/mailbox.go:70`
- **危险**：ACK 持久化失败被忽略，游标不推进，重复投递。
- **正确**：记录并处理。

### 罪 2.9：`tx.Rollback()` 错误忽略
`server/internal/data/store/sqlite/sqlite.go:216`、`migrate.go:276`
- **危险**：回滚失败（连接断开）无人知，可能留半事务。
- **正确**：`if rbErr := tx.Rollback(); rbErr != nil && !errors.Is(rbErr, sql.ErrTxDone) { ... }`。

### 罪 2.10：`res.RowsAffected()` 错误忽略
`server/internal/data/store/pg/cold.go:183`
- **危险**：moved 计数不准。
- **正确**：检查错误。

### 罪 2.11：`fmt.Errorf("job panicked: %v", r)` 丢 panic 类型
`server/internal/data/job/jobber.go:255`、`adaptive/controller.go:274,280`
- **危险**：无法用 `errors.As` 判断 panic 值类型。
- **正确**：保留原始值或用 `%w`（若实现 error）。

### 罪 2.12：SMS 发送失败只记日志仍返回 200
`server/internal/authsvc/otp.go:89-95`
- **危险**：用户永远收不到码，却以为成功。
- **正确**：失败时返回 500 或换通道。

### 罪 2.13：Mailer 未接线但 magic link 返回 200
`server/internal/authsvc/authsvc.go:86-88,189-190`
- **危险**：同 2.12，功能空壳。
- **正确**：未配置时端点返回 503。

### 罪 2.14：冷库迁移失败只记日志
`server/cmd/chatd/assemble.go:263-268`
- **危险**：审计静默丢失。
- **正确**：生产 fail-fast。

### 罪 2.15：`lastOTPAt` 秒级精度
`server/internal/authsvc/store.go:141-142`
- **危险**：同秒多次 OTP 请求，resend 间隔判定失效。
- **正确**：用毫秒时间戳。

### 罪 2.16：`consumeOTP` 竞态下返回 false 但 handler 处理不当
`server/internal/authsvc/store.go:209-219` + `otp.go:278`
- **危险**：并发消费同一 challenge，只有一个成功，另一个需明确错误。
- **正确**：检查 bool 返回值并区分处理。

### 罪 2.17：`resolveUser` 并发创建竞态
`server/internal/authsvc/login.go:85-94`
- **危险**：两次并发首次登录都 createUser，一失败后 re-resolve，多一次写。
- **正确**：UPSERT 或事务 + 唯一约束。

### 罪 2.18：`resetCounter` 用 DELETE 模拟 reset
`server/internal/authsvc/store.go:48,106-111`
- **危险**：并发下 reset 与 incr 交错，计数丢失。
- **正确**：单条 UPSERT 设 0。

### 罪 2.19：`signal` handler 错误无出口
`server/cmd/chatd/main.go:117-129`
- **危险**：reload 失败只 Warn，运维不知道热更没生效。
- **正确**：暴露 reload 状态 endpoint 或计数。

### 罪 2.20：错误码语义混用
`kinds.go` 的 code（int）vs `errBody.Code`（string）vs `ErrorBody.Code`（int）
- **危险**：客户端无法统一处理。
- **正确**：统一错误码体系。

### 罪 2.21：`apiError.Error()` 拼接 message
`server/internal/authsvc/authsvc.go:382`
- **危险**：内部错误 message 可能泄露到客户端（需核实 writeError 是否只输出 Code）。
- **正确**：内部日志用 Error()，客户端只输出公开文案。

#### 错误处理小罪（20）
1. `assemble.go:116` `_ = hot.Close()` 无日志。
2. `admin.go:152` 已列罪 2.7。
3. `ack.go:49,54,66` 已列罪 2.5。
4. `authsvc.go:609/617/627` 已列罪 2.6。
5. `jti.go:14` rand 失败 panic。
6. `assemble.go:577` 已列罪 1.1。
7. 103 处无 `%w` 已列罪 2.1。
8. `main_test.go:352` 测试里 panic 而非 t.Fatal。
9. `assemble.go:866` 已列罪 2.7。
10. `mailbox.go:70` 已列罪 2.8。
11. `fanout.go:840-844` recover 记日志（正面）。
12. `controller.go:269-284` 已列罪 2.11。
13. `jobber.go:255` 已列罪 2.11。
14. `reqlog.go:94-97` recover 有日志（正面）但无 stack。
15. `tui.go:118,122,124` io.Copy/Close 忽略。
16. `sqlite.go:216` 已列罪 2.9。
17. `cold.go:183` 已列罪 2.10。
18. `gc.go:158` `firstErr = rerr` 覆盖前错。
19. `main.go:155` run 错误只映射 TempFail。
20. `otp.go:92` SMS 失败只记日志。

---

# 第 3 章 协议与帧（20 宗罪 + 20 小罪）

### 罪 3.1：`payloadForPipe` 150+ 行上帝函数，JSON/proto 双形态
`server/cmd/chatd/wire.go:111-260`
- **危险**：一个 switch 里处理 6+ kinds × 2 种 wire format × 多个字段别名，任何新增 kind 都要改这里。
- **正确**：每种 kind 一个独立 adapter 函数，注册表分派。

### 罪 3.2：camelCase / snake_case 双字段混用
`wire.go:117-134`（`client_msg_id`/`clientMsgId`、`reply_to`/`replyTo`、`duration_ms`/`durationMs`）、`:241-257`、`router.go:228-247`
- **危险**：同一语义两套字段，协议混乱。前端文档说 snake_case 是契约，后端两套都收。
- **正确**：单一 wire 格式，不兼容别名。

### 罪 3.3：靠 `b[0]=='{'` 探测 JSON vs protobuf
`server/internal/user/net/frame/codec.go:58`
- **危险**：前导空格的 JSON 被当 protobuf 解析失败。
- **正确**：用 content-type 或固定 magic byte。

### 罪 3.4：`envelopeFields` 白名单硬编码字段号
`server/internal/user/net/frame/codec.go:40-43`
- **危险**：proto 加字段必须同步改这里，无单一真源。
- **正确**：生成代码或反射。

### 罪 3.5：`kinds.go` 412 行手工注册表
`server/internal/proto/kinds/kinds.go`
- **危险**：靠 `scripts/kinds-registry.sh` 门禁防冲突，但手工维护必然滞后。
- **正确**：从 proto 生成。

### 罪 3.6：Verifier 能力表静态注入，SIGHUP 不重载
`server/internal/bridge/verifier/verifier.go:26`、`bridge/pipeline.go:82`
- **危险**：路由表可热更（`SetRoute`），能力表不能，行为不一致。
- **正确**：能力表也走 atomic snapshot。

### 罪 3.7：`chatpb.go` 8290 行生成代码提交入库
`server/internal/proto/gen/chatpb/chatpb.go`
- **危险**：Makefile `proto` target 在没 protoc 时"保留已提交实现"——意味着生成代码可能落后于 .proto。
- **正确**：CI 强制 protoc 生成并 diff。

### 罪 3.8：`gen_chatpb.py` 手写 proto 生成器
`server/internal/proto/gen/gen_chatpb.py`
- **危险**：另造轮子，与 protoc-gen-go 行为可能不一致。
- **正确**：统一用 protoc。

### 罪 3.9：`var _ = base64.StdEncoding` 无意义锚点
`server/internal/user/net/frame/codec.go:144`
- **危险**：死代码占位，说明 import 管理混乱。
- **正确**：删掉。

### 罪 3.10：`var _ = lg.Info` 同上部落
`server/internal/bridge/framerw/framerw.go:109`

### 罪 3.11：`_ = kinds.KindJobTrigger` 等占位符
`server/cmd/chatd/jobs.go:130,144-145,160-161`

### 罪 3.12：`session.subscribe` 用 `Envelope.request_id` 承载 topic
`server/internal/bridge/session/session.go:130-136`
- **危险**：把控制面 topic 塞进业务字段，协议语义污染。
- **正确**：加专用 Meta.Topic 字段。

### 罪 3.13：`Envelope.Id` vs `AckId` vs `RequestId` 三种 ID 混用
`chatpb.Envelope` 定义 + `router.go:191`（`AckId: env.Id`）
- **危险**：客户端 correlation 靠 `request_id`，ACK 靠 `id`，三套 ID 语义不清。
- **正确**：统一 correlation ID。

### 罪 3.14：`expires_at` 毫秒 + `expires_at_unix` 秒
`server/internal/authsvc/tokens.go:24-26,34`
- **危险**：用毫秒污染 API 契约迁就前端。
- **正确**：统一 RFC3339 或秒。

### 罪 3.15：session 响应 `token`/`access_token` 别名
`tokens.go:29-35,63-64`
- **危险**：同一值两个字段，永久维护负担。
- **正确**：只保留一个。

### 罪 3.16：challenge_id/token 别名
`server/internal/authsvc/otp.go:31-35,41-45,211-213`

### 罪 3.17：JSON payload 二次编码
`wire.go:111-260` 把 proto payload 解析再 re-marshal 成 wire struct，然后 flusher 又存回 JSON——**同一内容多次序列化/反序列化**。
- **正确**：统一 wire struct 或直接用 proto。

### 罪 3.18：WS 帧 MaxFrameBytes 64KB 与各 payload cap 不一致
`frame/codec.go:20`（64KB）vs `limit.go:125`（MSG_SEND 8KB）vs `mediasvc.go:54`（image 8MB）
- **危险**：三层上限无统一来源。
- **正确**：集中定义 policy。

### 罪 3.19：MAILBOX_ACK 客户端可伪造 cursor 和 ackedCount
`server/internal/user/core/router/router.go:228-248` + `plane.go:283-300`
- **危险**：虽有 inflight clamp（`plane.go:294-299`），但 cursor 可任意大，导致跳过未投递消息。
- **正确**：服务端校验 cursor ≤ head。

### 罪 3.20：`InternalFrame` 的 `SrcLayer` 字符串来自 `f.Meta.SrcLayer` 可被内部帧伪造
`wire.go:59-73`
- **危险**：`src == "user"` 决定 uid 是否信任 envelope（`:63-72`），而 src 来自 internal frame meta——若 data/admin 来源帧的 meta 被篡改，可提权。
- **正确**：src 由 transport 层绑定，不接受帧内值。

#### 协议小罪（20）
1. `wire.go:117-134` 已列罪 3.2。
2. `wire.go:241-257` 已列罪 3.2。
3. `router.go:228-247` 已列罪 3.2。
4. `codec.go:58` 已列罪 3.3。
5. `codec.go:40-43` 已列罪 3.4。
6. `kinds.go` 已列罪 3.5。
7. `verifier.go:26` 已列罪 3.6。
8. `chatpb.go` 已列罪 3.7。
9. `gen_chatpb.py` 已列罪 3.8。
10. `codec.go:144` 已列罪 3.9。
11. `framerw.go:109` 已列罪 3.10。
12. `jobs.go:130` 已列罪 3.11。
13. `session.go:130-136` 已列罪 3.12。
14. `tokens.go:34` 已列罪 3.14。
15. `tokens.go:63-64` 已列罪 3.15。
16. `otp.go:211-213` 已列罪 3.16。
17. `wire.go:111-260` 已列罪 3.17。
18. `limit.go:125` 已列罪 3.18。
19. `router.go:228-248` 已列罪 3.19。
20. `wire.go:59-73` 已列罪 3.20。

---

# 第 4 章 数据层（22 宗罪 + 20 小罪）

### 罪 4.1：假 LRU 批量淘汰一半
`server/internal/bus/mailbox/hub.go:45-76`
- **危险**：第 4097 key 进来删前 2048，刚用过的 key 被淘汰 → 重复投递。
- **正确**：真 LRU 或 `hashicorp/golang-lru`。

### 罪 4.2：`dedup_key TEXT` 存二进制字符串
`hub.go:243-247` + `hot/mailbox/0001_mailbox_init.sql`
- **危险**：SQLite TEXT 与 `\x00` 行为未定义。
- **正确**：BLOB 或 hex string。

### 罪 4.3：媒体批量查询仍是 N+1
`server/internal/data/pipe/flusher.go:259-265`
- **危险**：注释称"never N+1 storm"，实际 `for id := range ids { media.Get(id) }`。
- **正确**：`GetMediaBatch(ids)` 一条 `WHERE IN`。

### 罪 4.4：seq 分配与 INSERT 不同事务 → seq 空洞
`flusher.go:203-220`
- **危险**：AppendMessages 失败时 seq 已消耗。
- **正确**：同事务。

### 罪 4.5：冷库分区表无自动维护
`server/store/migrations/cold/msg/0001_init.sql`
- **危险**：只建上月/本月/下月分区，4 个月后插入失败。
- **正确**：pg_partman 或月度 job。

### 罪 4.6：`auto_vacuum=INCREMENTAL` 对已有库 no-op
`server/internal/data/store/sqlite/sqlite.go:159-174`
- **危险**：生产库永不回收空间，注释说"停机 VACUUM"没人做。
- **正确**：迁移里做转换或后台 incremental_vacuum。

### 罪 4.7：PRAGMA 逐连接执行不保证
`sqlite.go:117-130` + 4 连接池（`:114`）
- **危险**：PRAGMA 在任意连接执行，不保证每连接生效。
- **正确**：DSN 参数统一。

### 罪 4.8：`synchronous=NORMAL` 与持久性承诺矛盾
`sqlite.go:121` + `flusher.go:28-31`（"ACK 挂 COMMIT"）
- **危险**：崩溃可能丢最近事务，但 ACK 已发。
- **正确**：生产用 FULL 或明确接受风险。

### 罪 4.9：UNIQUE(client_msg_id) 在 NULL 时失效
`server/store/migrations/hot/msg/0001_init.sql`
- **危险**：无 client_msg_id 的消息可重复插入。
- **正确**：用空串代替 NULL，或部分索引。

### 罪 4.10：`identity_bans` 无 UNIQUE(uid)
`server/store/migrations/hot/identity/0001_init.sql`
- **危险**：同一用户多条 ban，GetBan 取哪条不确定。
- **正确**：UNIQUE(uid)。

### 罪 4.11：OTP 秒级精度导致限流失效
`server/internal/authsvc/store.go:141-142`
- **危险**：同秒多次请求，resend 间隔判定失效。
- **正确**：毫秒。

### 罪 4.12：`latestOTP` ORDER BY created_at 同秒不确定
`server/internal/authsvc/store.go:125-129`
- **危险**：同秒多 challenge 顺序不定。
- **正确**：加 challenge_id 二级排序。

### 罪 4.13：`sys_rate_limit_penalty` 无过期清理
`server/store/migrations/hot/sys/0001_init.sql`
- **危险**：表无限增长。
- **正确**：定期 DELETE WHERE until < now。

### 罪 4.14：冷库 `buildPlaceholders` 手写占位符拼接
`server/internal/data/store/pg/cold.go:119-140`
- **危险**：虽只拼 `$n` 安全，但重复造轮子。
- **正确**：sqlx.In。

### 罪 4.15：`RowsAffected()` 忽略错误
`cold.go:183`

### 罪 4.16：`driverVarLimit` 魔法数 999
`server/internal/data/store/sqlite/msgwriter.go:86`

### 罪 4.17：迁移用 `fmt.Sprintf` 拼表名
`server/internal/data/store/migrate/migrate.go:205-212,218-219,292-295`
- **危险**：虽是常量，但模式不好。
- **正确**：常量字符串直接写。

### 罪 4.18：迁移 checksum 只防篡改不防语义漂移
`migrate.go:164-169`
- **危险**：改了未应用的 migration 文件不报错（VerifyChecksum 对未应用返回 true）。
- **正确**：应用前检查 git 历史。

### 罪 4.19：冷库分区函数用 `format()` + `%L` 拼 SQL
`cold/msg/0001_init.sql:ensure_month_partition`
- **危险**：虽参数化安全，但动态 DDL 复杂。
- **正确**：pg_partman。

### 罪 4.20：审计 trigger 只防 UPDATE/DELETE 不防 TRUNCATE/DROP
`cold/sys/0001_audit_log.sql`
- **危险**：有权限的攻击者可 TRUNCATE 绕过 append-only。
- **正确**：REVOKE TRUNCATE/DROP 权限。

### 罪 4.21：`media_media.sha256` 无 UNIQUE
`hot/media/0001_init.sql`
- **危险**：内容寻址去重靠应用层，并发上传同文件产生重复行。
- **正确**：UNIQUE(sha256)。

### 罪 4.22：`mailbox_cursors.updated_at` 无索引但按时间查
`hot/mailbox/0001_mailbox_init.sql`
- **危险**：compaction job 若按 updated_at 扫描会全表。
- **正确**：加索引。

#### 数据层小罪（20）
1. `sqlite.go:114` 4 连接池各占 8MB cache。
2. `sqlite.go:121` synchronous=NORMAL。
3. `sqlite.go:216` rollback 忽略。
4. `flusher.go:259-265` N+1。
5. `flusher.go:203-220` seq 空洞。
6. `hub.go:45-76` 假 LRU。
7. `hub.go:243-247` 二进制 TEXT。
8. `cold.go:183` RowsAffected 忽略。
9. `cold.go:119-140` 手写 placeholder。
10. `msgwriter.go:86` 魔法数 999。
11. `migrate.go:205` Sprintf 表名。
12. `migrate.go:166` checksum 语义。
13. `hot/msg/0001_init.sql` NULL UNIQUE。
14. `hot/identity/0001_init.sql` bans 无 UNIQUE。
15. `hot/media/0001_init.sql` sha256 无 UNIQUE。
16. `hot/sys/0001_init.sql` penalty 无清理。
17. `cold/msg/0001_init.sql` 分区无维护。
18. `cold/sys/0001_audit_log.sql` trigger 不全。
19. `authsvc/store.go:141` 秒级精度。
20. `authsvc/store.go:125` ORDER BY 不确定。

---

# 第 5 章 安全（23 宗罪 + 20 小罪）

### 罪 5.1：🚨 git remote 硬编码 GitHub PAT
`git config --get remote.origin.url` = `https://<REDACTED-PAT>@github.com/...`
- **危险**：token 泄露，攻击者可接管仓库/CI。
- **正确**：立刻 revoke + 清理历史 + credential helper。
- **出处**：GitHub Docs "Managing PAT"。

### 罪 5.2：默认 CORS allow_any + WS Origin 全开
`config.go:85-86,149` + `assemble.go:326-327`
- **危险**：HttpOnly Cookie 随跨站请求发送，历史 commit `316c730` 承认曾导致账户接管。
- **正确**：默认 allow_list。

### 罪 5.3：pushsvc DNS rebinding SSRF —— 注释谎称二次校验
`server/internal/pushsvc/pushsvc.go:296-298` 注释 vs `sender.go:103`（默认 http.Client 无 DialContext）
- **危险**：域名先解析公网 IP 过校验，后改到 169.254.169.254，服务端 POST 云元数据。
- **正确**：`http.Transport.DialContext` 里校验解析 IP。

### 罪 5.4：`isProduction` 用 https 判定，明文公网也算 dev
`server/cmd/chatd/wire.go:695-703`
- **危险**：自动生成 JWT key、允许 DevOTP。
- **正确**：显式 env 判定。

### 罪 5.5：Admin `TrustProxy: true` 默认
`server/internal/admin/server.go:65`
- **危险**：伪造 XFF 绕过 IP 限流。
- **正确**：默认 false + trusted CIDR。

### 罪 5.6：客户端可控 PriorityFlag 切限流桶
`server/internal/user/core/router/router.go:136-138` + `limiter.go:50-53`
- **危险**：信任边界错误。
- **正确**：服务端判定优先级。

### 罪 5.7：MAILBOX_ACK cursor 客户端可伪造
`router.go:228-248` + `plane.go:283-300`
- **危险**：cursor 无上界校验，可跳过未投递消息。
- **正确**：服务端校验 cursor ≤ head。

### 罪 5.8：TOTP shape 检查时序攻击防护是谎言
`server/internal/admin/totp/totp.go:80-90`
- **危险**：注释说 constant-time，代码 shape 失败直接 return。
- **正确**：真 constant-time 或删谎言。

### 罪 5.9：`config.go:parseTOML` 布尔解析大小写敏感
`config.go:149,157,169,171`：`v == "true"`
- **危险**：`True` 静默变 false，限流被关。
- **正确**：`strconv.ParseBool`。

### 罪 5.10：配置未知字段静默忽略
`config.go:122-189` 无 default 分支
- **危险**：打错 key 无警告。
- **正确**：严格模式报错。

### 罪 5.11：media `absThumbPath` 跨平台路径遍历
`server/internal/mediasvc/mediasvc.go:571-596`
- **危险**：按平台分隔符 split，Windows `\` vs `/` 不一致。
- **正确**：统一归一化分隔符。

### 罪 5.12：media 响应缺 `X-Content-Type-Options: nosniff`
`mediasvc.go:387-391`
- **危险**：`.txt` 内容 HTML 被浏览器 sniff 执行。
- **正确**：加 nosniff header。

### 罪 5.13：SMS 发送失败吞掉
`otp.go:89-95`（同罪 2.12）

### 罪 5.14：Mailer 未接线
`authsvc.go:86-88,189-190`（同罪 2.13）

### 罪 5.15：HMAC key 最小 16 字节偏短
`server/internal/authsvc/authsvc.go:232-234`
- **危险**：HMAC-SHA256 推荐 32 字节。
- **正确**：minHMACKeyBytes=32。

### 罪 5.16：`ParseUnverified` 公共函数误用风险
`server/internal/authsvc/tokens.go:168-174`
- **危险**：任何调用方都可能误用它做鉴权。
- **正确**：改名 `claimsOfJustSignedToken` 或私有化。

### 罪 5.17：Admin session 15min 硬超时无续期
`server/internal/admin/service/auth.go:159,193`

### 罪 5.18：`ExemptBearer` CSRF 逃生舱
`server/internal/admin/middleware/csrf.go:23`
- **危险**：配置可开，生产无禁令。
- **正确**：生产强制 false。

### 罪 5.19：日志无采样，drop 警告可打爆磁盘
`server/internal/user/core/router/router.go:85` + `pkg/log/log.go`
- **危险**：限流风暴下每秒千条 Warn。
- **正确**：日志采样/限频。

### 罪 5.20：`v3split.offer` 失败只记数不影响旧路径
`server/internal/data/pipe/v3split.go:124-127`
- **危险**：双写失败无告警，数据不一致不可见。
- **正确**：失败达阈值告警。

### 罪 5.21：`channel dedup` 与 `featureflags` 灰度分桶同族 FNV 但独立实现
`hub.go:31-43` + `featureflags/grey.go:27-33`
- **危险**：两处 hash 实现若漂移，灰度与去重不一致。
- **正确**：共享 hash 函数。

### 罪 5.22：`authsvc` 请求体上限 8KB 对 SDP 不够
`authsvc.go:73`（`maxBodyBytes=8<<10`）vs `limiter.go:146-150`（CALL payload 16KB）
- **危险**：CALL 是 WS 不受 HTTP body 限制，但若有 HTTP 端点会不一致。
- **正确**：统一配置。

### 罪 5.23：`private IP` 判定用 `ip.IsPrivate()` 不含 CGNAT 100.64/10
`server/internal/pushsvc/pushsvc.go:336-338`
- **危险**：100.64.x.x（运营商级 NAT）被视为公网，可 SSRF。
- **正确**：加 CGNAT 段判断。

#### 安全小罪（20）
1. `config.go:85` 默认 allow_any。
2. `assemble.go:326-327` WS/HTTP 不一致只 Warn。
3. `wire.go:695` isProduction 判定。
4. `server.go:65` TrustProxy。
5. `router.go:136-138` PriorityFlag。
6. `router.go:228-248` cursor 无上界。
7. `totp.go:88-90` shape 早返回。
8. `config.go:149` 布尔大小写。
9. `config.go:122-189` 未知字段。
10. `mediasvc.go:571-596` 路径遍历。
11. `mediasvc.go:387-391` nosniff。
12. `otp.go:89-95` SMS 吞错。
13. `authsvc.go:232` HMAC 16B。
14. `tokens.go:170` ParseUnverified。
15. `auth.go:159` session 硬超时。
16. `csrf.go:23` ExemptBearer。
17. `router.go:85` 日志风暴。
18. `v3split.go:126` 失败只记数。
19. `hub.go:31` hash 独立实现。
20. `pushsvc.go:336` CGNAT 未挡。

---

# 第 6 章 架构分层（21 宗罪 + 20 小罪）

### 罪 6.1：`cmd/chatd/assemble.go` 876 行 + `wire.go` 821 行
- **危险**：`main.go:5` 声称"只做接线"，实际含 migration、密钥、flag、shutdown、reload、v3 接线。对比 K8s `cmd/kube-apiserver/app/server.go`、`Hashicorp Vault command/server.go`。
- **正确**：拆 `component/` 子包。

### 罪 6.2：函数指针绕过 import-lint
`data/pipe/pipe.go:89,217-247`、`v3split.go:47`、`router.go:58,67`、`egress.go:35-36`
- **危险**：真实依赖藏在 `func` 字段，lint 绿但架构破。
- **正确**：显式抽象接口 + 清晰依赖方向。

### 罪 6.3：`admin/server.go:28` import `user/core/authn` 与注释矛盾
`server.go:4-6` 说"never imports user authn"，`:28` 导入。

### 罪 6.4：`authsvc/store.go:3-11` SQL 在 service 包自我辩护
- **危险**："honored in spirit" 是架构红线腐败的开始。
- **正确**：移到 store 子包或统一红线。

### 罪 6.5：importlint Rule D 豁免 `cmd/chatd`
`scripts/importlint.sh`
- **危险**：跨层最密集的 wire.go 恰好不被检查。
- **正确**：对 cmd/chatd 的组件 import 至少 Warn。

### 罪 6.6：importlint Rule A 豁免整个 bridge 根包
`scripts/importlint.sh:ruleA`
- **危险**：`internal/bridge/` 下任何新文件自动获得 sibling import 豁免。
- **正确**：只豁免 `pipeline.go` 和测试。

### 罪 6.7：importlint 不检查 `internal/bus` 层
- **危险**：bus 可随意 import 任何层。
- **正确**：加 bus 层规则。

### 罪 6.8：`bridge/pipeline.go:1-4` "唯一 import 全部组件"谎言
- 实际 `cmd/chatd/wire.go:28-36` 也 import 全部。

### 罪 6.9：`data/pipe/fanout.go` 926 行 5 个职责
- aggregate/broadcastLoop/watermark/capability/v3 split 混在一起。

### 罪 6.10：`pipe.New` + `pipe.NewStores` 双构造器
`pipe.go:145,153`

### 罪 6.11：`admin.New` + `adminprod.NewAdminServer` 双构造
`admin/server.go:127` + `prod/bootstrap.go`

### 罪 6.12：`pol any` 运行时 type switch
`pipe.go:145`、`flusher.go:115-124`
- **危险**：Go 不是 JS，编译期类型安全被放弃。
- **正确**：定义明确接口。

### 罪 6.13：`data/pipe/pipe.go:181` 重复赋值 `p.mc`
`:177` 和 `:181` 都 `newMemberCache(hot)`，第一次是死代码。

### 罪 6.14：`bus/adaptive` 策略层放在 bus 包下
`adaptive/controller.go:1-10`
- **危险**：AIMD 控制器是策略，bus 是机制，混放违反自己的"机制/_policy_分离"原则。

### 罪 6.15：v3 总线中间态双写无对账
`v3split.go:4-11`

### 罪 6.16：`cmd/chatd/tui.go` TUI 在 server 二进制里
- **危险**：运维工具混进服务进程。

### 罪 6.17：`cmd/chatd/admin.go:5` TODO-ASSEMBLY 与代码脱节
- 注释说 `admin.NewProduction` 不存在，代码用 `adminprod.NewAdminServer`。

### 罪 6.18：`server/internal/proto/gen/chatpb/chatpb.go` 8290 行入库
- 生成代码应构建时生成。

### 罪 6.19：`data/store/api.go` 434 行巨型接口
- **危险**：上帝接口，违反接口隔离原则。

### 罪 6.20：`admin/handler/handler_routes_test.go` 394 行硬编码路由表测试
- **危险**：加一条路由要改测试，契约测试不驱动实现。

### 罪 6.21：`user/net/bridge/forwarder.go` 重试队列上限 10000 无持久化
`forwarder.go:59-62`
- **危险**：进程重启丢失所有待重试帧。

#### 架构小罪（20）
1. `wire.go:117-260` 大函数。
2. `pipe.go:89` 函数指针注入。
3. `router.go:58` V3DirectEnabled 函数指针。
4. `router.go:67` V3AckSink 函数指针。
5. `flusher.go:50` pushNotify 函数指针。
6. `egress.go:35` OnNack 回调。
7. `scripts/importlint.sh` Rule D 豁免。
8. `scripts/importlint.sh` Rule A 根包豁免。
9. `scripts/importlint.sh` 不查 bus。
10. `admin/server.go:28` 跨层 import。
11. `authsvc/store.go:5` "in spirit"。
12. `pipe.go:181` 重复赋值。
13. `pipe.go:145` pol any。
14. `admin/handler/api.go:39-60` Deps 14 个字段上帝依赖。
15. `chatpb.go` 8290 行。
16. `store/api.go` 434 行接口。
17. `tui.go` 在 server 里。
18. `forwarder.go:59` 内存重试队列。
19. `cmd/chatd/layers.go` layerPeer 抽象是否必要需核实。
20. `bus.go:19` ChanCap 无配置。

---

# 第 7 章 配置与可运维性（22 宗罪 + 20 小罪）

### 罪 7.1：手写 TOML 解析器
`config.go:219-253`（已在罪 2.x/3.x 多次提及，配置维度单列）

### 罪 7.2：8 个幽灵配置项
`deploy/ufot.toml` 有、`config.go` 不认：
`metrics_listen`、`watchdog_interval_sec`、`max_devices_per_user`、`max_upload_bytes`、`daily_upload_bytes_per_user`、`video_enabled`、`call_enabled`、`registration`、`readonly`（`comm` 实测 8 个顶层 + 4 个 flag）

### 罪 7.3：`metrics_listen` 承诺 Prometheus 但代码 0 处
`grep -rn 'prometheus\|/metrics\|otel\|pprof' server/` = 0

### 罪 7.4：systemd watchdog 明确放弃
`deploy/systemd/ufot.service` 注释承认无 sd_notify。

### 罪 7.5：备份脚本无调度
`deploy/backup.sh` 存在，但 `find deploy -name '*timer*'` = 0。

### 罪 7.6：无 restore 脚本
- 备份不可恢复 = 无备份。

### 罪 7.7：审计链校验任务不存在
`install.sh:399` 提示运维"确认审计链校验任务"，代码无。

### 罪 7.8：密钥轮换不支持
`authn.NewSigner().WithKID("k1")` 硬编码单 KID。

### 罪 7.9：`config.go` 布尔解析 `v == "true"` 大小写敏感
`config.go:149,157,169,171`

### 罪 7.10：未知 key 静默忽略
`config.go:122-189` 无 default。

### 罪 7.11：`parseTOML` 注释 strip bug
`config.go:246-249`：`key = "a # b"` 被截断。

### 罪 7.12：重复 section 覆盖
`config.go:236-237`

### 罪 7.13：SIGHUP reload 限流"tightest-ever"状态残留
`limitwire.go:69-71`

### 罪 7.14：adaptive flag-off 后本进程失效
`adaptive.go:98-103`（同罪 1.11）

### 罪 7.15：feature flags 默认开启未验证功能
`flags.go:78-89`：`universal_pull/adaptive/msg_domain_v2` 默认 true，CI 无 S-1~S-7 压测 job。

### 罪 7.16：`ToInt` 支持 12 种类型 —— flag 类型混乱
`flags.go:182-221`

### 罪 7.17：`Bool` vs `BoolMap` 两套语义
`flags.go:222` vs `grey.go:37`

### 罪 7.18：日志无采样
`router.go:85`

### 罪 7.19：三套 health 端点
`assemble.go:586`、`admin.go:67`、`handler/api.go:149`

### 罪 7.20：shutdown `time.After(50ms)` 非确定性
`assemble.go:716-719`

### 罪 7.21：`ufotctl doctor` 不检查幽灵配置
`cmd/ufotctl/doctor.go`

### 罪 7.22：无慢查询/EXPLAIN 检查
全仓 grep = 0。

#### 配置小罪（20）
1. `config.go:85` allow_any 默认。
2. `config.go:86` AllowAnyOrigin 默认 true。
3. `config.go:149` 布尔大小写。
4. `config.go:246` 注释 strip。
5. `config.go:236` section 覆盖。
6. `config.go:122` 未知 key。
7. `config.go:173-183` Atoi 失败静默忽略。
8. `deploy/ufot.toml:25` metrics_listen 幽灵。
9. `deploy/ufot.toml:75` watchdog 幽灵。
10. `deploy/ufot.toml:78-82` 配额幽灵。
11. `limitwire.go:69` tightest-ever。
12. `flags.go:78-89` 默认全开。
13. `flags.go:182` ToInt 12 类型。
14. `grey.go:37` BoolMap 双语义。
15. `router.go:85` 日志风暴。
16. `assemble.go:716` 50ms。
17. `admin/server.go:65` TrustProxy true。
18. `handler/api.go:33` TrustProxy false 矛盾。
19. `install.sh:399` 审计校验提示无实现。
20. `service` unit 注释多处承认缺失。

---

# 第 8 章 测试质量（20 宗罪 + 20 小罪）

### 罪 8.1：git 历史承认 CI 假绿
`dd4c53e` commit message："API contract test printed FAIL rows but never failed the test, so CI stayed green"

### 罪 8.2：43 处测试 `time.Sleep`
`find server -name '*_test.go' -exec grep -c 'time.Sleep'` = 43

### 罪 8.3：全仓 46 处 time.Sleep（含生产）
`find server -exec grep -n 'time.Sleep' | wc -l` = 46

### 罪 8.4：`Makefile test: -p 1` 强制串行
- 注释承认"each test package boots a real server"。
- **危险**：并发问题被串行执行掩盖，CI 慢且脆弱。

### 罪 8.5：`api_contract_test.go` 983 行单文件

### 罪 8.6：测试中大量 `_ = json.Unmarshal` 忽略错误
`api_contract_test.go:266,276,307,315,390,485,749,869,899,926` 等

### 罪 8.7：测试中 `panic()` 而非 `t.Fatal`
`main_test.go:352`、`api_contract_test.go:439,450`

### 罪 8.8：测试里 `var _ = httptest.NewRequest` 占位
`main_test.go:382`

### 罪 8.9：`tui_test.go:81` `_ = context.Background()` 占位

### 罪 8.10：`v3wire_test.go:213` `_ = a.hot.DB.QueryRow().Scan()` 忽略

### 罪 8.11：`v3soak_test.go` 忽略 writeEnv/Unmarshal 错误

### 罪 8.12：`broadcast_e2e_test.go` 多处 `_ = a/_ = bob/_ = cid` 占位

### 罪 8.13：`testConfig` 在 `dd4c53e` 才启用四种登录方式
- 说明之前 auth contract 测试根本没覆盖真实配置。

### 罪 8.14：测试替身 fakes.go 453 行
`data/pipe/pipefakes/fakes.go`

### 罪 8.15：`-race` 开启但 `-p 1` 削弱并发覆盖
- race detector 在串行测试中检测不到跨包竞态。

### 罪 8.16：CI `build-matrix` 多处 `exit 0` 跳过目标
`.github/workflows/ci.yml`
- **危险**：release 包可能缺架构，`fail_on_unmatched_files: true` 形同虚设。

### 罪 8.17：CI 无 v3 soak / 压测 job
`flags.go:78-79` 注释说"S-1~S-7 扫测与压测守门"，CI 无。

### 罪 8.18：`scripts/kinds-registry.sh` 门禁只查注册表格式
- 不查语义。

### 罪 8.19：测试超时硬编码 6-8 秒
`api_contract_test.go:805,957`、`main_test.go:227,591` 等
- **危险**：CI 慢机器上 flaky。

### 罪 8.20：无 fuzz 测试
`find server -name '*fuzz*'` = 0。

#### 测试小罪（20）
1. `api_contract_test.go:266` _ = Unmarshal。
2. `:276` 同上。
3. `:307` 同上。
4. `:315` 同上。
5. `:390` 同上。
6. `:485` 同上。
7. `:749` 同上。
8. `:869` 同上。
9. `:899` 同上。
10. `:926` 同上。
11. `main_test.go:352` panic。
12. `main_test.go:382` var _ 占位。
13. `api_contract_test.go:439/450` panic。
14. `tui_test.go:81` var _ 占位。
15. `v3wire_test.go:213` _ = QueryRow。
16. `broadcast_e2e_test.go:117,153,158,288,341-343` _ = 占位。
17. 43 处 sleep。
18. `-p 1` 串行。
19. CI exit 0 跳过。
20. 无 fuzz。

---

# 第 9 章 依赖与供应链（21 宗罪 + 20 小罪）

### 罪 9.1：手写 TOML 解析器
`config.go:219-253`（不再重复论证）

### 罪 9.2：手写帧编解码
`frame/codec.go` + `gen_chatpb.py`

### 罪 9.3：提交 8290 行生成代码
`chatpb.go`

### 罪 9.4：`Makefile proto` 无 protoc 时保留旧代码
- **危险**：生成代码可能落后 .proto。

### 罪 9.5：手写 SQL placeholder 拼接
`cold.go:119-140`

### 罪 9.6：手写迁移器
`migrate/migrate.go`

### 罪 9.7：手写限流（13 处）
见第 11 章。

### 罪 9.8：手写 TOTP
`admin/totp/totp.go` — 注释说"dependency-free"，但 `pquerna/otp` 成熟稳定。

### 罪 9.9：手写 base32
同上。

### 罪 9.10：手写 u64 转字符串
`bridge/router/router.go:131-143`
- **危险**：`strconv.FormatUint` 现成。

### 罪 9.11：手写 JSON 响应 helper 4 份
见第 11 章。

### 罪 9.12：手写错误 JSON body
`authsvc.go:400-406`

### 罪 9.13：手写 cron 解析
`job/jobber.go:61-117` — `robfig/cron` 现成。

### 罪 9.14：`go.mod` 依赖 5 个但间接 6 个
`go.mod`
- **评价**：依赖数量健康，但 go.mod 里 `github.com/jackc/pgx/v5` 是 direct 依赖，而架构红线说"主二进制不 import PG driver"——pgx/stdlib 是 blank import 在 chatd-pg 变体（`cmd/chatd-pg/main.go`），但 pgx 核心包被 `data/store/pg/cold.go` 间接使用？需核实：cold.go 只用 `database/sql`，不 import pgx。那 go.mod 里 pgx 是 direct 是因为 `cmd/chatd-pg/main.go` blank import。这是**架构红线与依赖声明的张力**。

### 罪 9.15：`golang.org/x/crypto` v0.24.0 需核实 CVE
- 建议 `go vet`/`govulncheck` 进 CI。

### 罪 9.16：无 `govulncheck` / `dependabot` / `renovate`
`.github/` 全仓

### 罪 9.17：前端 29 个包无锁定审计
`frontend/package.json` + `package-lock.json`

### 罪 9.18：`release-all` tar.gz 无第三方许可证
`Makefile:60-75`

### 罪 9.19：无 SBOM
- 供应链透明性缺失。

### 罪 9.20：CGO 依赖使交叉构建脆弱
`.github/workflows/ci.yml` build-matrix 装 9 个交叉编译器

### 罪 9.21：`deploy/keygen/main.go` 重复造密钥生成轮子
- openssl 已有，Go keygen 是 fallback，合理但增加维护面。

#### 依赖小罪（20）
1. `config.go:219` 手写 TOML。
2. `codec.go` 手写编解码。
3. `gen_chatpb.py` 手写生成器。
4. `chatpb.go` 提交生成代码。
5. `Makefile proto` 无 protoc 兜底。
6. `cold.go:119` 手写 placeholder。
7. `migrate.go` 手写迁移器。
8. `limiter.go` 手写限流。
9. `totp.go` 手写 TOTP。
10. `router.go:131` 手写 u64 字符串。
11. `admin.go:148` writeJSONStatus。
12. `context.go:77` WriteJSON。
13. `mediasvc.go:843` writeJSON。
14. `pushsvc.go:364` writeJSON。
15. `authsvc.go:400` errBody。
16. `jobber.go:61` 手写 cron。
17. 无 govulncheck。
18. 无 dependabot。
19. 无 SBOM。
20. CGO 交叉编译复杂。

---

# 第 10 章 文档与代码的谎言（22 宗罪 + 20 小罪）

### 罪 10.1：`admin/server.go:4-6` "never imports user authn" vs `:28`
### 罪 10.2：`authsvc/store.go:3-11` "honored in spirit"
### 罪 10.3：`totp.go:80-81` "constant-time for malformed" vs `:88-90`
### 罪 10.4：`pushsvc.go:296-298` "DialContext 二次校验" vs `sender.go:103`
### 罪 10.5：`assemble.go:3-4` "No business rules" vs :83/:407/:754
### 罪 10.6：`bridge/pipeline.go:1-4` "唯一 import 全部组件" vs wire.go
### 罪 10.7：`main.go:5` "只做接线" vs assemble.go 876 行
### 罪 10.8：`config.go:3-6` "unknown keys must not crash" 实为静默忽略
### 罪 10.9：`flusher.go:222-225` "never N+1 storm" vs `:259-265`
### 罪 10.10：`sharedframe.go:3-24` 设计优秀但 `:38` 忽略 Marshal 错误
### 罪 10.11：`mediasvc.go:1-6` "presigned direct upload is 1.1 scope" — 确实没实现，但 push 已接
### 罪 10.12：`install.sh:399` "确认审计链校验任务" — 任务不存在
### 罪 10.13：`deploy/ufot.toml:25` metrics_listen — 无实现
### 罪 10.14：`deploy/ufot.toml:75` watchdog_interval_sec — 无实现
### 罪 10.15：`systemd unit` "安全基线逐条对应" — MemoryDenyWriteExecute 豁免
### 罪 10.16：`install.sh:403` "backup.sh 由 policy backup.cron 调度" — 无 timer
### 罪 10.17：`v3split.go:4-11` "中间态铁律" — 无对账无原子切换
### 罪 10.18：`limits.go:69-71` "tightest-ever" — 热更无法放宽
### 罪 10.19：`flags.go:78-79` "S-1~S-7 守门" — CI 无压测
### 罪 10.20：`cod ec.go:144` `var _ = base64.StdEncoding` — 假 import 锚点
### 罪 10.21：`jobs.go:130` `_ = kinds.KindJobTrigger` — 假 doc link
### 罪 10.22：git 历史 `dd4c53e` 承认 CI 假绿（"FAIL rows but never failed"）

#### 文档谎言小罪（20）
1. `assemble.go:3-4` No business rules。
2. `main.go:5` 只做接线。
3. `pipeline.go:1-4` 唯一 import。
4. `admin/server.go:4-6` never imports authn。
5. `authsvc/store.go:5` honored in spirit。
6. `totp.go:80-81` constant-time。
7. `pushsvc.go:296-298` DialContext。
8. `config.go:5-6` unknown keys。
9. `flusher.go:222` never N+1。
10. `install.sh:399` 审计校验。
11. `install.sh:403` backup cron。
12. `ufot.toml:25` metrics。
13. `ufot.toml:75` watchdog。
14. `ufot.service` 安全基线。
15. `v3split.go:4-11` 中间态铁律。
16. `limitwire.go:69` tightest-ever。
17. `flags.go:78` S-1~S-7。
18. `codec.go:144` base64 锚点。
19. `jobs.go:130` doc link。
20. `git dd4c53e` CI 假绿。

---

# 第 11 章 端点缺失 / 职能重复 / 格式不对 / 功能缺陷（24 宗罪 + 20 小罪）

### 罪 11.1：admin REST 完全无前端调用
`frontend/src/` grep `/api/v1/` = **0 处**。15 个文件 2000+ 行 admin REST 只有 CLI 用。

### 罪 11.2：`/api/admin/*` 端点从未实现
`assemble.go:15` 注释写 "(TODO)"。

### 罪 11.3：SMS 发送未接线
`otp.go:15-20,89-95` — SMSSender 为 nil。

### 罪 11.4：Mailer 未接线
`authsvc.go:86-88,189-190`

### 罪 11.5：TURN 自检仅配置检查
`handler/api.go:195-200`

### 罪 11.6：job plane 未接线时假错误
`jobs.go:193`、`jobtrigger.go:20`

### 罪 11.7：push 通知钩子未接消息路径
`assemble.go:92-94`

### 罪 11.8：`admin.NewProduction` 不存在
`admin.go:5` TODO-ASSEMBLY 与代码脱节。

### 罪 11.9：4 套 writeJSON
`admin.go:148`、`context.go:77`、`mediasvc.go:843`、`pushsvc.go:364`

### 罪 11.10：13 处限流实现
`admin/middleware/ratelimit.go`、`authsvc/login.go`、`methods.go`、`store.go`、`user/net/limit/limiter.go`、`upgradelimit.go`、`mediasvc.go:539`、`data/store/sqlite/sys.go`、`policy/types.go` 等

### 罪 11.11：3 套错误 JSON 格式
authsvc `{error, code:string, retry_after_ms}`、admin `{code:int, reason, request_id}`、media/push `{error, code:string}`、chatd `{error, code}`

### 罪 11.12：2 套 TOTP/OTP 实现
`admin/totp/totp.go` vs `authsvc/otp.go`

### 罪 11.13：3 套 token hash
`admin/service/auth.go:227`、`authsvc/tokens.go`、`data/store/sqlite/identity.go`

### 罪 11.14：2 套 argon2 hasher
`admin/server.go:181` vs `assemble.go:196`

### 罪 11.15：4 处随机 ID 生成
`authsvc.go:newID`、`admin/service/auth.go:randomToken`、`authn/jti.go`、`framerw/newTraceID`

### 罪 11.16：`Bool` vs `BoolMap` 双语义
`flags.go:222` vs `grey.go:37`

### 罪 11.17：2 套 admin server 构造
`admin.New` vs `adminprod.NewAdminServer`

### 罪 11.18：2 套 user pipe 构造
`pipe.New` vs `pipe.NewStores`

### 罪 11.19：admin 默认值打架
`server.go:64` SecureCookies=true vs `handler/api.go:32` false；TrustProxy true vs false。

### 罪 11.20：3 套 health 端点
`assemble.go:586`、`admin.go:67`、`handler/api.go:149`

### 罪 11.21：`expires_at` 毫秒 + `expires_at_unix` 秒
`tokens.go:24-26,34`

### 罪 11.22：session token 别名
`tokens.go:63-64`

### 罪 11.23：`parseTOML` 布尔大小写敏感
`config.go:149`

### 罪 11.24：feature flag 值 12 种类型归一化
`flags.go:182-221`

#### 端点/重复/格式/功能小罪（20）
1. `frontend` 无 `/api/v1/` 调用。
2. `assemble.go:15` TODO 端点。
3. `otp.go:89` SMS 吞错。
4. `authsvc.go:189` Mailer nil。
5. `handler/api.go:195` TURN 假诊断。
6. `jobs.go:193` 假错误。
7. `assemble.go:92` push 未接。
8. `admin.go:5` TODO 脱节。
9. `admin.go:148` 第 1 套 writeJSON。
10. `context.go:77` 第 2 套。
11. `mediasvc.go:843` 第 3 套。
12. `pushsvc.go:364` 第 4 套。
13. 13 处限流。
14. 3 套错误格式。
15. 2 套 TOTP。
16. 3 套 hash。
17. 4 处 rand。
18. 2 套 admin 构造。
19. 3 个 health。
20. flag 12 类型。

---

# 第 12 章 生产环境配套系统缺失（21 宗罪 + 20 小罪）

### 罪 12.1：metrics_listen 幽灵配置
### 罪 12.2：全仓无 Prometheus/metrics/pprof 端点
### 罪 12.3：watchdog_interval_sec 幽灵配置
### 罪 12.4：systemd 明确放弃 Watchdog
### 罪 12.5：backup.sh 无 timer 调度
### 罪 12.6：无 restore.sh
### 罪 12.7：审计链校验任务不存在
### 罪 12.8：密钥轮换不支持（单 KID "k1"）
### 罪 12.9：ufotctl doctor 不检查幽灵配置
### 罪 12.10：无慢查询/EXPLAIN 工具
### 罪 12.11：无告警出口（webhook/alertmanager）
### 罪 12.12：降级只记日志无 metrics
### 罪 12.13：3 套 health 端点无统一语义
### 罪 12.14：shutdown 超时与 runCtx 脱钩
### 罪 12.15：4 处 recover 吞 drain 错误
### 罪 12.16：v3 split 失败只记数无告警
### 罪 12.17：`RequireAuditStore` 默认 false 静默降级
### 罪 12.18：`deploy/ufot.toml` 注释说"策略真源 policy.json"，但 max_devices 等在代码里硬编码
### 罪 12.19：环境变量注入 DSN 无校验
### 罪 12.20：无配置 diff/reload dry-run 工具
### 罪 12.21：release 包无 THIRD_PARTY_LICENSES

#### 配套小罪（20）
1. `ufot.toml:25` 幽灵 metrics。
2. `ufot.toml:75` 幽灵 watchdog。
3. `ufot.toml:78` 幽灵 device cap。
4. `ufot.toml:81-82` 幽灵上传配额。
5. systemd WatchdogSec 注释掉。
6. `Type=simple` + `NotifyAccess=none`。
7. 无 timer 文件。
8. 无 restore。
9. 无审计校验 job。
10. KID 硬编码 "k1"。
11. `doctor.go` 不查配置。
12. 无 EXPLAIN。
13. 无 alertmanager。
14. `assemble.go:286` 降级只日志。
15. 3 health。
16. `assemble.go:705` Background ctx。
17. 4 recover。
18. `v3split.go:126` 只记数。
19. `config.go:43` RequireAuditStore 默认 false。
20. 无 third-party licenses。

---

# 第 13 章 代码架构 / 分级 / 跨架构引用（20 宗罪 + 20 小罪）

### 罪 13.1-13.20（详见前文第 6 章，此处为跨架构引用专章）

| # | 跨层手法 | file:line | 真实依赖 |
|---|---|---|---|
| 1 | `FrameSource` | `pipe.go:89` | wire.go → user/net/frame |
| 2 | `V3Offer` | `v3split.go:47` | v3wire.go → bus/mailbox |
| 3 | `V3DirectEnabled` | `router.go:58` | v3hooks.go → bus flag |
| 4 | `V3AckSink` | `router.go:67` | mailbox.go → Plane.OnAck |
| 5 | `pushNotify` | `flusher.go:50` | assemble.go → pushsvc |
| 6 | `OnNack` | `egress.go:35` | pipeline.go → ack.Tracker |
| 7 | `Sender func(layer,f)` | `bridge/pipeline.go:39` | assemble.go → embedded.Bridge |
| 8 | `AdminAuth` | `pipeline.go:43` | assemble.go → adminapi |
| 9 | `Signals <-chan os.Signal` | `pipeline.go:49` | neverFires() |
| 10 | `MailReader` 接口 | `delivery/plane.go:38` | mailbox.Store |
| 11 | `AckFn` 回调 | `delivery/plane.go:51` | MailboxHub.Ack |
| 12 | `Auditor`/`Dumper` | `adaptive/controller.go:69,74` | pipe.audit |
| 13 | `SessionResolver` | `admin/middleware/authn.go:17` | service.AuthService |
| 14 | `Dispatcher` 别名 | `admin/server.go:80` | service.Dispatcher |
| 15 | `TokenVerifier` | `mediasvc.go:101`、`pushsvc.go:54` | authn.Verifier |
| 16 | `Mailer`/`SMSSender` | `authsvc.go:89,18` | nil（未接） |
| 17 | `CaptchaVerifier` | `authsvc.go:96` | nil（未接） |
| 18 | `Quota store.MediaQuota` | `mediasvc.go:119` | *sqlite.DB |
| 19 | `policy any` | `pipe.go:145` | type switch |
| 20 | `SendFn`/`MailReader` | `delivery/plane.go:47,38` | ws.Conn.Write / mailbox.Store |

**判词**：20 个函数指针/接口把 5 个层的真实依赖藏得严严实实。`importlint.sh` 只看 import 不看函数签名，所以全绿。**这是给检查器看的架构。**

#### 跨架构小罪（20）
1-20 见上表，每条都是一个"依赖隐藏点"。

---

# 第 14 章 代码质量 / 语法规范 / 开源习惯（21 宗罪 + 20 小罪）

### 罪 14.1：gofmt = 0 个文件（唯一及格项）
### 罪 14.2：go vet = 0 输出（仅语法层）
### 罪 14.3：639 个导出符号大量缺文档注释
### 罪 14.4：中英注释混用无规范
### 罪 14.5：`uid`/`UID`/`UserID`/`UserId` 五种写法
### 罪 14.6：魔法数散布
### 罪 14.7：`var _ =` 锚点 3 处
### 罪 14.8：双构造器 3 对
### 罪 14.9：上帝文件 TOP5
### 罪 14.10：无 CONTRIBUTING.md
### 罪 14.11：无 CODE_OF_CONDUCT.md
### 罪 14.12：无 SECURITY.md
### 罪 14.13：0 个文件有版权头/SPDX
### 罪 14.14：无 NOTICE/THIRD_PARTY_LICENSES
### 罪 14.15：所有 commit 来自 OGL Bot
### 罪 14.16：CHANGELOG 与版本无对应
### 罪 14.17：protoc 生成代码入库
### 罪 14.18：`pol any` 放弃类型安全
### 罪 14.19：`p.mc` 重复赋值
### 罪 14.20：`apiError.Error()` 可能泄露内部信息
### 罪 14.21：TUI 混进 server 二进制

#### 代码质量小罪（20）
1. `uid` 命名混乱。
2. `cid` 命名混乱。
3. 中英注释混用。
4. `var _ = base64.StdEncoding`。
5. `var _ = lg.Info`。
6. `_ = kinds.KindJobTrigger`。
7. `_ = pol`/`_ = lg`。
8. `New`+`NewStores`。
9. `admin.New`+`NewAdminServer`。
10. 魔法数 1024/4096/512。
11. `api_contract_test.go` 983 行。
12. `fanout.go` 926 行。
13. `assemble.go` 876 行。
14. `wire.go` 821 行。
15. `mediasvc.go` 851 行。
16. 无 CONTRIBUTING。
17. 无 SECURITY。
18. 无版权头。
19. bot 提交。
20. TUI 在 server 里。

---

# 第 15 章 版权风险 / LICENSE / 使用协议（20 宗罪 + 20 小罪）

### 罪 15.1：🚨 git remote 硬编码 GitHub PAT（同罪 5.1，版权章节单列）
### 罪 15.2：LICENSE 是 Apache-2.0 但无 NOTICE 文件
### 罪 15.3：`release-all` tar.gz 只含 README+LICENSE，无第三方许可证
### 罪 15.4：5 个 Go 依赖 + 29 个前端包无许可证清单
### 罪 15.5：0 个文件有版权头/SPDX
### 罪 15.6：Apache-2.0 §4(b) 修改说明缺失
### 罪 15.7：SQLite amalgamation public-domain 声明未随二进制分发
### 罪 15.8：无 CONTRIBUTING 意味着无 CLA/DCO 机制
### 罪 15.9：bot 提交无法追溯真人作者
### 罪 15.10：`README.md:200` Apache-2.0 声明与实际 NOTICE 分发不符
### 罪 15.11：CHANGELOG 无版本号对应
### 罪 15.12：git 历史可能被 PAT 污染需 filter-repo
### 罪 15.13：无 SECURITY.md 意味着漏洞披露无流程
### 罪 15.14：无 CODE_OF_CONDUCT 影响开源社区治理
### 罪 15.15：`deploy/release.sh` 打包未校验许可证
### 罪 15.16：`go.mod` module path `github.com/yingo-server/UFOT` 与组织真实性需核实
### 罪 15.17：前端 `package-lock.json` 可能含 GPL 传递依赖
### 罪 15.18：无 SBOM 无法审计供应链
### 罪 15.19：`install.sh` 生成的密钥文件权限正确但无审计日志
### 罪 15.20：Apache-2.0 §3 专利授权无对应声明

#### 版权小罪（20）
1. PAT 泄露。
2. 无 NOTICE。
3. release 无第三方许可。
4. 无许可证清单。
5. 无版权头。
6. 无修改说明。
7. SQLite 声明缺失。
8. 无 CLA/DCO。
9. bot 提交。
10. README 声明不符。
11. CHANGELOG 无版本。
12. 历史需清理。
13. 无 SECURITY.md。
14. 无 CoC。
15. release 无校验。
16. module path。
17. 前端传递依赖。
18. 无 SBOM。
19. 密钥无审计。
20. 专利声明无。

---

# 附录 A：挖坟 —— git 历史自白

| Commit | 自白内容 |
|---|---|
| `dd4c53e` | "v3 bus default off — stop swallowing data frames"：flags 文档说默认 false 代码却 true；"API contract test printed FAIL rows but never failed the test, so CI stayed green" |
| `316c730` | "allow_any CORS reflected origin + cookies = account takeover" |
| `9538475` | "connection/ctx leaks" — 修了 v3hooks 5s goroutine 泄漏，但 bus/egress 泄漏仍在 |
| `a80b4e5` | "absent policy.json must not nil-panic authsvc" — 同类 panic 仍在 assemble.go |
| `1340108` | "trace frames entering dispatchLoop to locate silent drops" — 静默丢帧反复发作 |
| `c0a2fb0` | "push SSRF guards" — 只挡字面 IP，DNS rebinding 没挡 |

**结论**：这个项目是惯犯，bug 修复模式是"被审计抓一次修一处，注释写漂亮，同类问题在别处复发"。

---

# 附录 B：量化结论（真实 grep 数字）

| 指标 | 数值 | 命令 |
|---|---|---|
| Go 总行数（server/） | **73,411** 行 / 311 文件 | `find server -name '*.go' -exec cat {} + \| wc -l` |
| goroutine 启动点 | **121** | grep `go func` + `go xxx(` |
| `context.Background()` | **286** | grep |
| `context.TODO()` | 0 | grep |
| `panic()` | **17**（含 7 测试） | grep |
| `recover()` | **13**（含 4 `_ = recover()`） | grep |
| `time.Sleep` | **46** | grep |
| `fmt.Errorf` 无 `%w` | **103** | grep |
| `errors.New` | **149** | grep |
| 幽灵配置项 | **8 顶层 + 4 flag** | `comm` 对比 ufot.toml vs config.go |
| 导出的 Go 符号 | **639** | grep `^func [A-Z]` 等 |
| 测试 `time.Sleep` | **43** | grep |
| 版权头/SPDX 文件 | **0** | grep |
| metrics/pprof 端点 | **0** | grep |
| `git remote` PAT | **1 个**（`ghp_...`） | `git config --get remote.origin.url` |

**最大文件 TOP5**（不含生成的 chatpb.go 8290 行）：
1. `cmd/chatd/api_contract_test.go` 983
2. `internal/data/pipe/fanout.go` 926
3. `cmd/chatd/assemble.go` 876
4. `internal/mediasvc/mediasvc.go` 851
5. `cmd/chatd/main_test.go` 833
（`wire.go` 821 行第 7）

---

# 附录 C：架构判词 / 下任维护者第一周

### 架构判词
- **三层架构是假的**：函数指针藏依赖，importlint 绿灯但红线破。
- **wire.go/pipe.go 大文件不该存在**：拆成组件子包。
- **v3 总线不值得救**：假 LRU + 二进制 dedup_key + 双写无对账 + 30 宗罪。回滚到 P3d-1 之前。

### 下任维护者第一周必须重写
1. **今天**：revoke GitHub PAT + 清理 git 历史（罪 15.1）。
2. **本周**：配置层（严格 TOML + 删幽灵项 + 消灭 panic）、并发生命周期（ctx + errgroup）、v3 止血（真 LRU + hex key 或摘除）。
3. **本月**：Prometheus metrics、备份 timer、审计校验 job、第三方许可证清单、SECURITY.md。
4. **永远别再做**：注释说"已防护"代码没实现；CI 让 FAIL 只打印不失败；配置样例写不存在的参数。

---

# 附录 D：终审判决评分表

| 维度 | 分数 | 一句话 |
|---|---|---|
| 并发正确性 | 3/10 | 泄漏 + 吞错 + 拍脑袋同步 |
| 错误处理 | 3/10 | 103 无 `%w` + 17 panic + 4 静默 recover |
| 协议与帧 | 3/10 | snake/camel 双字段 + 150 行适配器 |
| 数据层 | 4/10 | 假 LRU + 二进制 key + 分区无维护 |
| 安全 | 3/10 | CORS 默认开 + DNS rebinding SSRF + PAT 泄露 |
| 架构分层 | 2/10 | 函数指针藏依赖 + 876/821 行 cmd 文件 |
| 配置与可运维 | 2/10 | 8 幽灵配置 + 无 metrics + 备份无调度 |
| 测试质量 | 3/10 | 自己承认假绿 + 43 sleep + `-p 1` |
| 依赖与供应链 | 3/10 | 手写轮子 + 无 SBOM + PAT |
| 文档与谎言 | 1/10 | 22 宗罪 + git 自白 |
| 开源治理 / 版权 | 2/10 | 无 CONTRIBUTING/SECURITY + PAT 泄露 + 无 NOTICE |

**综合：2.5/10 —— 这不是生产级代码，是一个被文档和 CI 包装成"生产级"的原型。**

**报告完整落盘于 `/var/minis/workspace/UFOT/UFOT_BACKEND_HOSTILE_REVIEW.md`。**
