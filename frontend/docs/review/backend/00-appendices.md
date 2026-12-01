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
