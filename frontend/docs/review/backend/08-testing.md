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

