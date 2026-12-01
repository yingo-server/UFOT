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

