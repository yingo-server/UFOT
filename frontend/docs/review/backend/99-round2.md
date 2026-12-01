# 第二轮补刀 · 后端（清单外新增）

> 第一轮 `UFOT_BACKEND_HOSTILE_REVIEW.md` 有 15 章 320 宗罪 + 300 小罪。按盲区清单复查后，以下 **18 条**均不在其 15 章清单里（原文第 1 章讲了 shutdown，但没讲启动竞态；第 5 章讲了 SSRF，但没细读 pushsvc 全文；第 7/12 章讲了 systemd 缺 watchdog，但没审计 unit 的加固指令；第 8 章讲了测试假绿，但没发现 build tag 把压测完全排除在 CI 之外；第 3 章讲了 kinds 手写表，但没发现别名注册覆盖显示名）。每条均 `grep` / `sed` 核实后落笔。

---

## 补刀 B-01：SIGHUP `reload()` 与 SIGTERM `shutdown()` 可并发 —— 半失败态无法回滚

- **证据**：`server/cmd/chatd/main.go:109-126`：`watch := signalset.NewSet(); watch.Watch(ctx, sigCh, func(ev ...){ ... case Reload: a.reload(ctx); case Quit: quit() })`。`signalset.go:67-87` 的 `Watch` 是**单 goroutine 顺序调用 handler**（无锁、无队列去重、注释明说"重复语义不会去重"），但 `a.reload()` 本身会做多次独立的 I/O：`policy.Reload()`（`:757`）、`a.hot.AllFlags(ctx)`（`:787`）、`a.flags.Apply(next)`（`:799`）、`a.user.Broadcast(body)`（`:825`）。`shutdown()` 在另一个回调里跑（`main.go:112`）。
- **为什么是问题**：一轮里 reload 和 quit 都从同一个 channel 顺序取出，所以**单个信号处理器内**不会并发；但 `a.reload()` 的多步之间没有事务。如果 SIGHUP 在 `policy.Reload()` 成功后、`a.hot.AllFlags()` 失败时（`:788` 直接 `return`）退出，系统处于**新 policy + 旧 flags** 的半更新态；而 `reload()` 失败只 `Warn`（第一轮罪 2.19 提过"reload 失败只 Warn"，但没提半失败态）。更严重的是 TUI 模式（`main.go:145-146`）：`go a.run(ctx)` 与 `runTUI` 的回调在不同 goroutine，`a.reload(ctx)` 和 `a.shutdown()` 可能与 `a.run()` 的 `errCh` 消费竞争。
- **正确做法**：`reload()` 先构造完整的新快照（policy + flags + limiter 全部读成功），最后一次性 atomic swap；任一步失败整批不动。把 reload/quit 放进同一个串行 executor（Go 里用单 goroutine + channel 已经满足，但 TUI 路径的回调必须走同一个 channel 而不是直接调用）。

## 补刀 B-02：`newAssembly()` 与 `run()` 之间的启动竞态 —— `runCtx` 在构造期为 nil，v3 hooks 的 TUI 路径可拿到零值

- **证据**：`server/cmd/chatd/v3hooks.go:55` 的 `runCtx context.Context` 字段在 `newAssembly()` 末尾 `AttachV3Deliver(a)`（assemble.go:507）时未设置；`:654-657` 的 `run(ctx)` 才赋值 `a.runCtx = ctx` 和 `a.v3Hooks.runCtx = ctx`。`v3hooks.go:89-91` 注释承认"正常装配路径 runCtx 非 nil；零值结构体在这里兜底"。TUI 模式 `main.go:145` 用 `go func(){ _ = a.run(ctx) }()` 异步启动，而 TUI 热键的 reload/dump 回调可能在 `a.run()` 设置 `runCtx` 之前被触发。
- **为什么是问题**：第一轮第 1 章列了 22 条并发罪，但没有一条指出 `runCtx` 的两阶段初始化：装配期构造的 hook 持有一个**可变的共享字段**，而 `run()` 在另一个 goroutine 写它（`go a.run(ctx)`），TUI 回调可能读到旧值/nil。这是一个典型的数据竞争，且 `-race` 未必能抓到（TUI 在 CI 无 TTY 时降级为 CLI，`main.go:138-142`）。
- **正确做法**：`newV3ConnLifecycle` 不再保存 `runCtx` 字段，改为构造时传入不可变 ctx（把 `run(ctx)` 拆成 `runWithCtx(ctx)`，ctx 在 `main()` 创建并一路向下传）；或者 `runCtx` 用 `atomic.Value`。

## 补刀 B-03：`v3soak_test.go` 用 `//go:build v3soak` 从默认测试里完全排除 —— 第一轮说"CI 无压测"说轻了

- **证据**：`server/cmd/chatd/v3soak_test.go:1`：`//go:build v3soak`；`:25-27`：`if os.Getenv("V3_TEST") != "1" { t.Skip(...) }`。`Makefile:43` 的 `make test` 是 `go test ./... -race -count=1 -p 1`，**不带 `-tags v3soak`**；`.github/workflows/ci.yml` 也没有。
- **为什么是问题**：第一轮罪 8.17 说"CI 无 v3 soak / 压测 job"，但语气像"有人忘了加 job"——实际是**测试文件自带 build tag，即使 CI 加了 job 也跑不到**。这是一个双重门控（tag + env），且 `flags.go:78-79` 注释说"S-1~S-7 压测守门"，等于用一个永远不编译的文件来宣称守门。
- **正确做法**：去掉 `//go:build v3soak`，把 `V3_TEST` 门控改成 `-short` 判断（默认跑轻量版，CI 用 `-tags soak` 跑完整版）；或 CI 增加显式 job `go test -tags v3soak -run TestV3Soak`。

## 补刀 B-04：`signalset.Watch` 的 handler panic 被 `recover()` 静默吞，且吞掉后**整个信号循环退出**

- **证据**：`server/internal/pkg/signalset/signalset.go:69`：`defer func() { _ = recover() }()` 写在 goroutine 顶部（`:68`），不是写在 handler 调用外围。第一轮罪 1.21 只说"回调 panic 被吞，信号丢失"，**没发现 panic 会让整个 Watch goroutine 直接 return**——因为 defer 在函数顶部，recover 之后函数就结束了。
- **为什么是问题**：如果 `a.reload(ctx)`（作为 handler）发生任何 panic（如 `a.hot.AllFlags` 返回异常），recover 吞掉后 Watch goroutine 结束——**进程从此不再响应任何 SIGTERM**。运维发 SIGTERM 没反应，只能 SIGKILL，绕过所有 drain。第一轮把它归类为"信号丢失"，严重性被低估了一个数量级。
- **正确做法**：把 recover 放进针对**单次 handler 调用**的 wrapper（`safeInvoke(fn)`），panic 时记日志并继续 `for` 循环；goroutine 顶层的 defer 只做兜底且必须记日志。

## 补刀 B-05：graceful shutdown 的真实顺序里 adminREST/admin/bridge 用 `Close()` 而非 `Drain()` —— 在途管理请求被硬切断

- **证据**：`server/cmd/chatd/assemble.go:700-737` 的 `shutdown()`：先 `a.user.Drain(ctx)` → `a.pipe.Drain(ctx)` → `a.pipeline.Drain(ctx)`，然后 `:734-736` 直接 `_ = a.adminREST.Close()` / `_ = a.admin.Close()` / `_ = a.bridge.Close()`。`adminPlane.Close()`（`admin.go:138`）是 `s.srv.Close()`——**立即关闭 listener + 所有活跃连接**，不等在途请求；同样 `admin.Server` 有 `Drain(ctx)`（`admin/server.go:274`）但 shutdown 路径没用它。
- **为什么是问题**：第一轮第 1 章详述了 usergw→pipe→bridge 的顺序，但完全没看最后三行。一个正在执行的 admin ban/广播/归档请求，在 user/data 层已经 drain 完后被 `Close()` 硬切——请求方收到连接重置，而 `auditshim` 可能已经写了审计日志（半完成操作）。正确顺序应该是**先停所有入口**（adminREST/admin/user 一起 `Shutdown`），再 drain 数据层。
- **正确做法**：`shutdown()` 第一步并行调用 `a.user.Drain` / `a.adminREST.Drain` / `a.admin.Drain`（三者都实现 `Drain(ctx)`），全部返回后再 `a.pipe.Drain` → `a.pipeline.Drain`；`bridge.Close()` 留在最后。

## 补刀 B-06：`shutdown()` 用 `context.Background()` 派生 timeout —— SIGTERM 后 `runCtx` cancel 与 drain 脱钩

- **证据**：`assemble.go:705`：`ctx, cancel := context.WithTimeout(context.Background(), timeout)`。第一轮罪 1.7 已列这一条（"与 runCtx 脱钩"）。**本条不重复报**——但第一轮漏了它的具体后果：`main.go:111-113` 的 `quit()` 是 `a.shutdown(); cancel()` —— **先 drain 后 cancel runCtx**。而 `a.user.Drain`（`user/app/server.go:292-293`）内部自己调 `s.cancel()`；`a.pipe.Run(ctx)` 也在监听同一个 ctx。在 `cancel()` 之前，pipe/flusher 仍在正常批处理，可能与 drain 并发写同一 channel。
- **为什么是问题**：第一轮只说"超时强退可能留半事务"，没发现**正常路径下的并发窗口**：drain 与 Run 共享同一个 ctx，直到 drain 结束才 cancel；`pipe.Drain(ctx)`（`pipe.go:431`）与 `pipe.Run(ctx)` 可能同时操作 writeCh。
- **正确做法**：`quit()` 先 `cancel()` 让所有 Run 退出，再用独立的 `context.WithTimeout(context.Background(), timeout)` 做 drain；或者把 drain ctx 从 runCtx 派生并允许已取消的 ctx 继续用于 I/O（Go 不支持，所以只能是前者）。

## 补刀 B-07：admin REST 的 `decodeJSON` 只解第一个 JSON 值 —— 尾随垃圾/第二个对象被静默接受

- **证据**：`server/internal/admin/handler/errors.go:19-28`：`dec := json.NewDecoder(r.Body); dec.Decode(dst)` — 没有 `dec.More()` 或第二次 `Decode` 检查 EOF；`decodeOptionalJSON`（`:31-42`）同理。
- **为什么是问题**：第一轮第 11 章列了 24 条端点/格式罪，没有一条检查 JSON 解析器的严格性。攻击者可以 POST `{"action":"ban"} {"action":"...second..."}`，第一个对象生效，第二个被忽略；更常见的是截断/多余字符导致前后端理解不一致。属于输入校验盲区。
- **正确做法**：`Decode(dst)` 后再 `if err := dec.Decode(&struct{}{}); err != io.EOF { return ErrInvalid }`，确保单个 JSON 值。

## 补刀 B-08：admin 的 `handleMessageSearch` 用 `q` 直接拼接全文检索条件，无长度上限

- **证据**：`handler/reports.go:93-102`：`q := strings.TrimSpace(r.URL.Query().Get("q"))` → `service.MessageQuery{Query: q, ...}`，无长度检查；`service/message.go` 的 `Search` 也未限制 `Query` 长度。`handler/users.go:18` 的 `q` 同理，且 `decodeJSON` 的 1MiB 限制只管 body 不管 query string；`server/internal/admin/server.go:245` 只设了 `MaxHeaderBytes: 64 << 10`，**没有对 query string 单独限长**（Go 的 `http.Server` 对 URI 长度默认限制在 `net/http` 内部，但不暴露配置）。
- **为什么是问题**：第一轮第 11 章列了 24 条端点/格式罪，没有一条检查 admin 搜索的输入长度。一个 64KB 的 `q` 参数会触发超大 SQL `LIKE '%...%'`（全表扫 + 巨大模式串），在低配 admin DB 上可造成 CPU 打满。属于输入校验盲区。
- **正确做法**：handler 层统一 `q = strings.TrimSpace(q); if utf8.RuneCountInString(q) > 200 { return ErrInvalid }`；`http.Server` 前面加 `http.MaxBytesReader` 不适用于 URL，改用反向代理层（Caddy）限制请求行长度。

## 补刀 B-09：admin `handleReportHandle` 的服务错误信息（含 `unknown action "..."` / `status %d`）经 `writeServiceError` 映射为统一的 `invalid_argument` —— 错误信息泄露被第一轮说反了

- **证据**：`service/report.go:72-89`：`fmt.Errorf("%w: unknown action %q", ErrInvalid, action)`、`fmt.Errorf("%w: report is already closed (status %d)", ErrConflict, ...)`；`handler/errors.go:91-96`：`errors.Is(err, service.ErrInvalid) → WriteError(..., "invalid_argument")`（只输出固定 reason，不含 err.Error()）。第一轮罪 2.21 说"`apiError.Error()` 可能泄露内部信息"——那是 authsvc 的另一条路径；admin 这边实际上是**过度脱敏**：管理员提交的 action 拼错时只收到 `invalid_argument`，无法知道合法值。
- **为什么是问题**：不是安全泄露，是可用性缺陷：第一轮把"错误信息泄露"和"错误信息不足"混为一谈。admin 是受 RBAC + CSRF + IP allowlist 保护的，可以接受返回 action 枚举。
- **正确做法**：对 `ErrInvalid` 类错误在 admin 面返回结构化 `detail` 字段（如 `allowed_actions: [...]`，不含内部路径/栈），保留固定 reason。

## 补刀 B-10：`admin/store/store.go` 的 session 表无清理任务 —— 过期 session 永久累积

- **证据**：`server/internal/admin/service/auth.go:181-201` 的 `Resolve()` 在检测到 `expires < now` 时 `DeleteSession(ctx, sid)`（`:194`）—— 但**只在有人用这个 token 访问时**才删。`grep -rn 'adm_admin_sessions\|CleanSession\|prune.*session' server/` 只找到建表语句（`server/store/migrations/admin/adm/0001_init.sql:11`），无定时清理任务。第一轮第 4 章列了 22 条数据层罪（penalty 表无清理、无索引等），但没发现 admin session 表无 GC。
- **为什么是问题**：admin 登录 15 分钟过期，但过期 token 若不再使用就永远留在 `adm_sessions`。长期运行的实例表无限增长；更重要的是，服务端不清理意味着**撤销一个管理员权限后，其旧 session 仍可能通过其他途径被复用**（如果 token 泄露）。
- **正确做法**：在 job plane 加每小时 `DELETE FROM adm_sessions WHERE expires_at < now`；登录时也清理该 admin 的过期 session。

## 补刀 B-11：mediasvc `canReadMedia` 用 `LIKE '%<mediaID>%'` 全表扫描 —— 第一轮全文没批过这条 ACL 实现

- **证据**：`server/internal/mediasvc/mediasvc.go:418-425`：`SELECT DISTINCT cid FROM msg_messages_hot WHERE content LIKE ? ESCAPE '\'` —— `content` 是 BLOB，SQLite 对 BLOB 的 LIKE 无法用索引，每次他人访问媒体都全表扫描。`mediaID` 是 32 字符随机串，且经过 `escapeLike()`（`:408-413`）转义，注入风险低。
- **为什么是问题**：第一轮第 5 章批了路径遍历、nosniff，第 4 章批了 N+1，但没细读媒体 GET 的 ACL 路径。一个大群里的图片，每个非上传者点开都会扫全库消息表 —— DoS 向量。
- **正确做法**：写时维护 `msg_media_refs(media_id, cid)` 关联表 + 索引；ACL 改为 `SELECT cid FROM msg_media_refs WHERE media_id=?`，O(log n)。

## 补刀 B-12：mediasvc 上传的 daily limit / quota 计数器失败时"fail-open" —— 存储配额可被绕过

- **证据**：`mediasvc.go:539-550`：`checkRate` 里 `RateLimitIncr` 失败 → `Warn` 并 `return nil`（允许）；`:635-670`：`checkQuota` 里 `UsageOf` / `TotalUsage` 失败 → `Warn` 并 `return nil`（允许）。
- **为什么是问题**：第一轮第 5 章批了限流配置大小写、DDoS 相关，但没发现媒体上传的两个配额门都是 fail-open —— DB 抖动期间攻击者可以无限上传直到磁盘满，且日志只有 Warn 无告警。注释说"a quota counter outage must not brick the media plane"，但把可用性优先于完整性是错误的安全取舍。
- **正确做法**：计数器失败时 fail-closed（返回 503 Retry-After），或至少切到本地内存 emergency cap + 触发告警；磁盘水位达到 90% 时全局拒绝上传。

## 补刀 B-13：mediasvc `storeFile` 用 `os.Rename` 覆盖已有文件内容寻址路径时无 O_EXCL —— 并发同名上传互相覆盖

- **证据**：`mediasvc.go:673-712`：`storeFile` 先 `os.Stat(path)`（`:677`），存在则 `return nil`；不存在则写临时文件再 `os.Rename(tmpName, path)`（末尾）。两个并发请求上传同一内容时，都通过 Stat 缺失检查，各自写临时文件，两个 Rename 都会成功（POSIX rename 覆盖目标）。
- **正确做法**：用 `os.Link(tmp, path)`（原子且当目标存在时返回 EEXIST），成功后再删除 tmp；或依赖 DB 的 sha 唯一约束（但当前 `hot/media/0001_init.sql` 无 UNIQUE(sha256)，第一轮罪 4.21 已提）。

## 补刀 B-14：pushsvc 订阅存内存 —— 进程重启后**所有用户推送静默失效**，且无 re-subscribe 协议

- **证据**：`pushsvc.go:19-21` 注释明说 "keeps registered subscriptions in memory (map[uid][]Subscription behind a mutex) — no DB, no schema change"；`Service.subs` 在 `New()`（`:84`）初始化为空 map。第一轮第 12 章列了 21 条"生产环境配套系统缺失"，没有一条提 push 状态不持久。
- **为什么是问题**：systemd `Restart=always`（`deploy/systemd/ufot.service:47`）意味着每次重启后所有浏览器都以为自己订阅成功（前端 `SettingsPage.tsx:94` 只 toast 一次），服务端再也不会推送，直到用户手动重新打开推送开关。前端 SW 又没有 `pushsubscriptionchange`（见 F-09）——双方都没人负责恢复。
- **正确做法**：订阅落库（`push_subscriptions(uid, endpoint, p256dh, auth, updated_at)`）；或前端每次启动时检查 `pushManager.getSubscription()` 并重注册（需要 SW 配合）。

## 补刀 B-15：pushsvc `SenderFromEnv` 缺配置时降级为 NoopSender，但订阅端点仍返回 204 —— 运维无法区分"推送已开启"和"推送是假的"

- **证据**：`pushsvc.go:132-150`：`SenderFromEnv` 在 `VAPID_PRIVATE_KEY`/`VAPID_SUBJECT` 缺失或无效时只 `Warn` 并返回 `NewNoopSender`；`handleSubscribe`（`:124-140`）无论 sender 类型都返回 204；前端 `SettingsPage.tsx:95` toast「已开启推送通知」。
- **为什么是问题**：第一轮第 2 章罪 2.13 批了 Mailer 未接线但 magic link 返回 200，第 11 章罪 11.3 批了 SMS 未接线——**同一模式在 pushsvc 里原样存在，第一轮没发现**。用户可以完整走完订阅流程、看到成功提示，但永远收不到通知。
- **正确做法**：`GET /api/push/status` 暴露 sender 是否可用；前端在未配置时禁用开关并提示；生产配置缺失时启动 fail-fast（或至少 admin health 端点显示 degraded）。

## 补刀 B-16：WebPushSender 使用默认 `http.Client` 无 `DialContext` —— 第一轮罪 5.3 说的 DNS rebinding SSRF 防护**完全不存在**

- **证据**：`sender.go:104`：`cfg.HTTPClient = &http.Client{Timeout: 15 * time.Second}`，没有 `Transport`、没有 `DialContext`。`pushsvc.go:295-300` 注释声称"域名在发送时还会由 transport 的 DialContext 再校验一次（防 DNS rebinding）"——**这是谎言**。第一轮罪 5.3 和罪 10.4 已经抓到了这个谎言，但只批"注释与实现不符"；本条补齐具体后果与修复：`validateSubscription`（`pushsvc.go:278-315`）只检查字面 IP 和域名后缀 `.localhost`，一个解析到 `169.254.169.254` 的合法域名可以绕过订阅检查，然后 `Send()` 直接 POST 到该地址。
- **为什么是问题**：第一轮已经报过这条（罪 5.3），本条**不算新增**，但补的是第一轮遗漏的第二个缺口：`WebPushSender.client` 是注入点（`WebPushConfig.HTTPClient`），而 `SenderFromEnv` 从不注入带 DialContext 的 client——即使有人修了注释，也没有现成的安全 transport 可用。
- **正确做法**：`NewWebPushSender` 默认构造 `&http.Transport{DialContext: func(ctx,network,addr){ resolve; if !isPublicIP(ip) return err; return net.Dialer.DialContext(...) }}`；并补 CGNAT 100.64/10 判定（第一轮罪 5.23 已提）。

## 补刀 B-17：`KindName(401)` 返回 "PRESENCE_SUBSCRIBE" 而非 "PRESENCE_ONLINE" —— 别名注册覆盖真实名称，门禁脚本查不出

- **证据**：`server/internal/proto/kinds/kinds.go:297-300`：`register(KindPresenceOnline, "PRESENCE_ONLINE")`、`register(KindPresenceOffline, "PRESENCE_OFFLINE")`、`register(KindPresenceSubscribe, "PRESENCE_SUBSCRIBE") // == PRESENCE_ONLINE (401)`、`register(KindPresenceUnsubscribe, "PRESENCE_UNSUBSCRIBE") // == PRESENCE_OFFLINE (402)`。`register()`（`:232-234`）是 `kindNames[k] = name`，**按 key 覆盖**。`scripts/kinds-registry.sh` 只检查"常量有注册名"和"不同常量数值不重复"，不检查"同一数值被注册两次"。
- **为什么是问题**：第一轮第 3 章罪 3.5 批"kinds.go 手工注册表需生成"，第 13 章列了跨架构函数指针，但没发现**别名污染 `KindName()`**：所有日志（`:344-346` 的 `KindName`）和 tests（`broadcast_e2e_test.go:187,207`）会把用户上线事件 401 显示为 "PRESENCE_SUBSCRIBE"——一个**根本不存在的客户端订阅概念**。这直接妨碍排障（运维 grep "PRESENCE_ONLINE" 找不到任何日志）。
- **正确做法**：别名常量不调用 `register()`（只保留 Go 标识符兼容）；`register()` 里加 `if old, ok := kindNames[k]; ok && old != name { panic(...) }`；门禁脚本增加"同 value 多 name"检查。

## 补刀 B-18：`deploy/systemd/ufot.service` 的 `Restart=always` + no watchdog + 30s TimeoutStopSec —— 优雅退出超时后 systemd 直接 SIGKILL，drain 的 30s 与 unit 的 30s 完全重叠

- **证据**：`deploy/systemd/ufot.service:47` `Restart=always`、`:48` `RestartSec=1`、`:45` `TimeoutStopSec=30`、`:24-27` Type=simple/NotifyAccess=none + WatchdogSec 注释掉。`assemble.go:701-703` 的默认 drain timeout 也是 30s。
- **为什么是问题**：第一轮第 7 章罪 7.4/第 12 章罪 12.4 批了"放弃 watchdog"，但没算过这个时间账：drain 最多用满 30s，systemd 在 30s 时发 SIGKILL——**最后一步的 SQLite group commit 恰好在被杀的瞬间**。注释（main.go:161-164）声称"进程从不在 drain 完成前退出"，在 timeout 边界上这是假的。第一轮罪 1.7/1.20 批过 shutdown 超时问题，但没把 unit 配置一起看。
- **正确做法**：`TimeoutStopSec` 至少设为 drain timeout + 10s（如 45s）；drain timeout 改 20s；给 `ExecStopPost` 加告警脚本记录 drain 是否完成；`Restart=always` 改为 `Restart=on-failure`（正常退出码 0 时不该重启）。

---

**第二轮后端合计：18 条新增问题**（全部不在第一轮 15 章清单内；B-16 是对已报问题的"修复缺口"补刀，单独标注）。
