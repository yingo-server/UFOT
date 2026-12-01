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

