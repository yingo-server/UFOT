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

