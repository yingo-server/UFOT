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

