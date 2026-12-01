# UFOT 敌意评审 · 重组索引

> 本目录把两份原始敌意评审报告拆成可导航的目录结构。**原文逐字保留**（仅删除跨文件重复的大标题/前言），第二轮补刀单独成文件。全程只读源码，除本目录外未写任何文件；所有新增引用先用 `grep`/`sed` 核实行号。

---

## 目录结构

```
frontend/docs/review/
├── README.md                       ← 本文件：索引 + 全局统计
├── frontend/
│   ├── 01-crimes.md                ← 原 20 宗罪
│   ├── 02-details.md               ← 原 80 细节
│   ├── 03-feature-gaps.md          ← 功能坟场
│   └── 04-round2.md                ← 第二轮补刀：14 条清单外新增
└── backend/
    ├── 00-summary.md               ← 原总评 + 15 章目录 + 三颗雷
    ├── 01-concurrency.md           ← 第 1 章 并发正确性（22 宗罪 + 20 小罪）
    ├── 02-errors.md                ← 第 2 章 错误处理（21 + 20）
    ├── 03-protocol.md              ← 第 3 章 协议与帧（20 + 20）
    ├── 04-data.md                  ← 第 4 章 数据层（22 + 20）
    ├── 05-security.md              ← 第 5 章 安全（23 + 20）
    ├── 06-architecture.md          ← 第 6 章 架构分层（21 + 20）
    ├── 07-ops.md                   ← 第 7 章 配置与可运维性（22 + 20）
    ├── 08-testing.md               ← 第 8 章 测试质量（20 + 20）
    ├── 09-dependencies.md          ← 第 9 章 依赖与供应链（21 + 20）
    ├── 10-doc-lies.md              ← 第 10 章 文档与代码的谎言（22 + 20）
    ├── 11-endpoints.md             ← 第 11 章 端点缺失/职能重复（24 + 20）
    ├── 12-production.md            ← 第 12 章 生产配套缺失（21 + 20）
    ├── 13-cross-arch.md            ← 第 13 章 跨架构引用（20 + 20）
    ├── 14-code-quality.md          ← 第 14 章 代码质量/开源习惯（21 + 20）
    ├── 15-license.md               ← 第 15 章 版权与 LICENSE（20 + 20）
    ├── 00-appendices.md            ← 原附录 A-D（git 挖坟/量化/判词/评分表）
    └── 99-round2.md                ← 第二轮补刀：18 条清单外新增
```

---

## 各文件摘要

### 前端

| 文件 | 摘要 |
|---|---|
| `01-crimes.md` | 20 宗罪：图片只显示文件名、搜索框没接逻辑、转发默认选中、四个写操作盲发、输入法回车、离线补拉缺失、乐观 key 突变等。排序按"用户当场卸载概率"。 |
| `02-details.md` | 80 条细节：UI/视觉、交互/功能、CSS/Token/架构。含对比度踩线、aria 缺失、硬编码中文、死类等。 |
| `03-feature-gaps.md` | 对照 Telegram/WhatsApp/微信的功能坟场：无联系人、无图片显示、无语音、无视频、无草稿、无置顶同步、无前台通知等。 |
| `04-round2.md` | **第二轮新增 14 条**：`main.tsx` 初始化顺序、无 ErrorBoundary、键盘可达性、aria-live 滥用、outline 用错语义色、监听器泄漏、SW 通知跳转/订阅变更/版本协商、无 manifest、bundle 静音、消息列表无虚拟化、i18n 结构性缺陷。 |

### 后端

| 文件 | 摘要 |
|---|---|
| `00-summary.md` | 总评 + 15 章目录 + 三颗雷（PAT 泄露 / CI 假绿 / push SSRF）。 |
| `01-concurrency.md` | 22 宗罪：启动 panic、goroutine 泄漏、锁顺序、`errCh` 容量错配、timer 非确定性同步。 |
| `02-errors.md` | 21 宗罪：103 处无 `%w`、17 处 panic、4 处静默 recover、错误吞掉。 |
| `03-protocol.md` | 20 宗罪：150 行 payloadForPipe、snake/camel 双字段、`b[0]=='{'` 探测、kinds 手工表。 |
| `04-data.md` | 22 宗罪：假 LRU、二进制 dedup_key、N+1、seq 空洞、SQLite 连接池/PRAGMA 问题。 |
| `05-security.md` | 23 宗罪：PAT 泄露、CORS 默认全开、DNS rebinding SSRF、TOTP 假 constant-time。 |
| `06-architecture.md` | 21 宗罪：876/821 行 cmd 文件、函数指针藏依赖、importlint 豁免、双构造器。 |
| `07-ops.md` | 22 宗罪：手写 TOML、8 个幽灵配置、无 metrics、SIGHUP 状态残留。 |
| `08-testing.md` | 20 宗罪：CI 假绿自白、43 处 sleep、`-p 1`、无 fuzz、build tag 排除压测（第二轮 B-03 细化）。 |
| `09-dependencies.md` | 21 宗罪：大量手写轮子、无 govulncheck/SBOM、CGO 交叉构建脆弱。 |
| `10-doc-lies.md` | 22 宗罪：代码注释与实现系统性脱节，git 历史自白。 |
| `11-endpoints.md` | 24 宗罪：admin REST 无前端调用、4 套 writeJSON、13 处限流实现。 |
| `12-production.md` | 21 宗罪：无 metrics/watchdog/restore/告警、密钥轮换缺失。 |
| `13-cross-arch.md` | 20 个函数指针/接口隐藏跨层依赖的清单。 |
| `14-code-quality.md` | 21 宗罪：命名混乱、魔法数、无 CONTRIBUTING/SECURITY。 |
| `15-license.md` | 20 宗罪：Apache-2.0 合规缺口、无 NOTICE/SPDX/SBOM。 |
| `00-appendices.md` | 附录 A-D：git 挖坟、量化结论、下任维护者第一周、评分表（2.5/10）。 |
| `99-round2.md` | **第二轮新增 18 条**：reload/shutdown 竞态、启动 runCtx 初始化、build tag 排除压测、信号循环 panic 致命化、admin 用 Close 而非 Drain、JSON 严格性、搜索输入无长度限制、admin session 无 GC、媒体 ACL 全表扫描、配额 fail-open、并发重命名覆盖、push 状态不持久/假成功、kinds 别名污染、unit 超时重叠。 |

---

## 全局统计

| 维度 | 第一轮 | 第二轮（新增） | 合计 |
|---|---|---|---|
| 前端"宗罪" | 20 | 14 | 34 |
| 前端细节 | 80 | （含在 14 条内） | 80+14 |
| 后端"宗罪" | 301 | 18 | 319 |
| 后端"小罪" | 289 | — | 289 |
| **总问题数** | **690** | **32** | **722** |

### 按严重度分布（人工分级，仅第二轮新增项）

| 严重度 | 前端 F-01~14 | 后端 B-01~18 | 合计 |
|---|---|---|---|
| 🔴 致命（可致数据丢失/白屏/SSRF） | F-02（无 ErrorBoundary）、F-08（SW 通知跳转错误） | B-01（半失败态）、B-04（信号循环退出）、B-05（在途请求硬切）、B-16（SSRF 修复缺口） | 6 |
| 🟠 高（功能实质失效） | F-03、F-04、F-09、F-10、F-11、F-12、F-14 | B-02、B-03、B-06、B-12、B-14、B-15、B-17、B-18 | 15 |
| 🟡 中（体验/可维护性） | F-01、F-05、F-06、F-07、F-13 | B-07、B-08、B-09、B-10、B-11、B-13 | 11 |

### 两轮差异

| 差异维度 | 第一轮 | 第二轮 |
|---|---|---|
| 范围 | 前端 44 文件 + 后端全仓抽查 | 按盲区清单定向深读：a11y / 性能 / SW / PWA / 错误边界 / i18n；bootstrap / SIGHUP / admin 整体 / mediasvc+pushsvc 全文 / kinds 注册表 / 测试门控 / shutdown 顺序 / SQLite / systemd |
| 方法 | `grep` 死代码 + 逐章列举 | `grep` 验证每条新增引用 + 与原清单逐条比对去重 |
| 严重性校准 | 前端把"五连按钮"列为罪⑤（当前代码已修为 hover/长按隐藏），把"typing 永动机"列为罪⑦（当前已加 6s 超时） | 第二轮先核实当前代码状态，避免对已修问题重复开火；转而攻击真正未被覆盖的盲区 |
| 新增量 | — | 前端 14 条 / 后端 18 条，共 32 条清单外问题 |

---

## 使用说明

- 想看原文全貌：前端读 `01-crimes.md`→`02-details.md`→`03-feature-gaps.md`；后端从 `00-summary.md` 的目录跳到对应章节。
- 想修 bug：先看 `04-round2.md` 和 `99-round2.md` 的 🔴 致命项。
- 所有引用均为 `file:line` 格式，可直接 `sed -n '<line>p' <file>` 复核。
- 原文中已过时的批评（如前端罪⑤"五连按钮永远可见"、罪⑦"typing 永动机"、罪⑱"按 sentAt 排序"）在实际源码中已被修复，第二轮报告对此有明确标注。**保留原文是为了审计轨迹完整，不代表其每条指控仍成立。**
