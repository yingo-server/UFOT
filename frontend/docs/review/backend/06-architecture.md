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

