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

