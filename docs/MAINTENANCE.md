# UFOT 项目维护文档

> 面向接手 UFOT 的维护者与贡献者：仓库里有什么、怎么跑、怎么改、怎么发、踩过哪些坑。
> 基于 2026-12 的仓库状态（HEAD `fdb6405` 品牌改造，后端最新 tag `v2.5.6`）。文档与代码冲突时以代码为准，并请顺手回来修正本文件。

---

## 1. 项目是什么

UFOT（**Unfettered Freedom Of Thought**，不受束缚的思想自由）是一套**自托管的开源即时通讯系统**：一个 Go 后端（单二进制，含 WebSocket 网关、消息总线、SQLite 热库、可选 PostgreSQL 冷库、管理面 REST、运维 CLI）+ 一个独立的 React Web 客户端（同仓库 `frontend/`）。目标是「数据留在自己的服务器上」「一套契约让第三方客户端平等接入」「容量数字有实测、缺口如实写」。

它不是 Slack 替代品：单进程 SQLite 的容量边界明确写在 `docs/known-issues.md`（2 核稳定工作点 ≈ 512 并发连接 / ~3,500 msg/s；大群靠「水位线 + 客户端拉取」而不是逐成员扇出）。

**仓库边界（先弄清，避免改错地方）：**

| 目录 | 内容 |
|---|---|
| `server/` | 后端，Go 1.22，模块 `github.com/yingo-server/UFOT`；约 220 个非测试 Go 文件 5.3 万行，另约 2.6 万行测试（618 个 `Test*` 函数，55 个包） |
| `frontend/` | Web 客户端，React 19 + TS 5.8 + Vite 6 + zustand 5 + FontAwesome 6 + Tailwind 3.4；约 45 个 TS/TSX，7,300 行 |
| `proto/chat.proto` | 协议唯一真源；`server/internal/proto/gen/chatpb` 是提交进仓库的生成物（无 protoc 也能构建） |
| `deploy/` | 部署脚本与模板：`install.sh`、`install-interactive`、`release.sh`、`restore.sh`、`backup.sh`、`systemd/`（ufot + backup + audit-verify 的 service/timer）、`policy.json`、`ufot.toml`、`Caddyfile`、`providers.example.toml` |
| `scripts/` | 压测 `stress/`（Go，支持 universal-pull、慢消费者注入、重启风暴、adaptive 对照）与门禁脚本 `importlint.sh`、`kinds-registry.sh`、`doccheck.sh`、`release-check.sh` |
| `docs/` | 45 份文档（Diátaxis 四象限组织，入口 `docs/README.md`）+ 评审记录 `review-server.md`、`review-security.md` 等 |
| `.github/workflows/` | `ci.yml`（测试 + 构建矩阵 + Release）、`stress.yml`（压测 dispatch）、`deploy-sim.yml`（部署仿真） |
| `config/` | 示例 `chatd.toml`、`policy.json` |
| `brand/` | 字标 SVG（品牌资产） |

> 注意：`docs/architecture.md` 等旧文档写着「UFOT 是纯后端仓库、仓库不含前端」——那是 v2.1 的 ADR 决策；v2.5 起前端已并入本仓库 `frontend/`，旧文档尚未全面改写，以本文件与代码为准。

---

## 2. 后端结构地图

```
server/cmd/
  chatd/      主程序：单进程 embedded 模式（bridge + user + data + admin 四层进程内 channel 直连）
  chatd-pg/   内嵌 pgx 冷库 driver 的变体（同一份代码链不同 driver；普通 chatd 不 import pgx）
  opchat/     终端管理台 TUI（SSH 里快速处理）
  ufotctl/    脚本化运维 CLI：status / doctor / backup / restore / flags / archive / upgrade /
              ban / unban / audit-verify / migrate
  adminctl/   管理面 REST 的 CLI 客户端（users / broadcast / reports / flags）
  ufot/       v3 辅助入口

server/internal/
  bridge/     WS 接入层：router / session / ack / verifier / egress / framerw / supervisor / adminapi
  bus/        消息总线：mailbox（v3 消息箱）、delivery、adaptive（AIMD 双维自适应控制器）
  data/       pipe（flusher 批写、fanout、readrouter、v3split、seqalloc、dedup）、
              store/sqlite（热库 + 迁移）、store/pg（冷库）、job（trim/archive/gc）、
              policy（配置类型）、cache、domain
  authsvc/    认证域：register / password / phone / email / guest / refresh / logout / password/set
  mediasvc/   媒体：上传下载（魔数白名单、配额、/api/media/*）
  pushsvc/    Web Push（VAPID）
  admin/      管理面 REST（handler / middleware / RBAC / TOTP / 审计哈希链 / diagnostics / prod 适配）
  pkg/        通用：featureflags、metrics、log、cors、httputil、i18n、exitcodes、hashx、signalset
  transport/  层间传输（embedded 内存通道；外部管理面走 HTTP 是唯一例外）
```

**架构铁律**（`scripts/importlint.sh` 在 CI 强制，对应 `docs/bridge-design.md §4.1`）：bridge 不直接依赖 data 实现细节、pkg 不反向依赖业务域等。改跨层调用前先 `make importlint`。

**入口**：`chatd --config /etc/ufot/ufot.toml`。退出码语义见 `internal/pkg/exitcodes`（sysexits：78 = 配置错误，143 = SIGTERM）。**embedded-only**：历史上 split 多进程的 systemd 单元已删除，不要再写多进程部署指引。

---

## 3. 前端结构

```
frontend/src/
  app/      router.tsx（路由懒加载：/login /terms /privacy /chats/:convId /me /debug）、
            boot.tsx（启动：恢复会话→探测登录方式→连 WS）、ErrorBoundary.tsx
  core/     config/env.ts（VITE_API_BASE / VITE_WS_URL / VITE_VAPID_PUBLIC_KEY 解析与 ws:// 降级告警）、
            net/http.ts（fetch 封装：默认 20s 超时、ApiError、userMessage() 错误收敛）、
            net/ws/{client,codec,kinds}.ts（帧编解码、心跳、指数退避重连、连接超时）、
            store/{auth,conv,msg,bridge,ui}.ts（zustand：会话/消息/连接状态/UI）、
            i18n/messages.ts（唯一文案字典 zh/en，t() + userErrorKey()）、
            debug/db.ts（IndexedDB 调试日志：HTTP/WS 全量脱敏，上限 5000 条自动裁剪）
  features/ auth/{LoginPage,LegalPage}、chat/{ChatLayout,ChatPage,ConversationList,MessageList,
            Composer,EditDialog,ForwardDialog,ImageLightbox,MessageActionSheet,clipboard,drafts,
            replyStore,timeUtil,titleUtil}、settings/SettingsPage、debug/DebugPage
  ui/       layout/AppShell.tsx（桌面 rail + 手机底部 tab + visualViewport 键盘修正）、
            primitives/{controls,BrandMark,Dialog,Toast,confirm,Icon}.tsx
  styles/   tokens.css（视觉唯一真假源）、base.css、ui.css、layout.css、features.css、touch.css、tailwind.css
```

**视觉系统（2026-12 品牌改造后）**——改 UI 前必读 `tokens.css` 顶部注释：

- **品牌标记** `BrandMark.tsx`：开环（顶部留约 110° 缺口）+ 逃逸点（余烬橙小圆点），「未被束缚的思想」的隐喻。登录页、桌面 rail、空状态、favicon 四处同源；`public/` 下 `favicon.svg`、`icon-512.png`、`icon-maskable-512.png`（带安全区）、`apple-icon.png`。
- **品牌色「余烬橙」**：`--primary #c24e2a`（白字 4.75:1，作按钮/气泡底）、暗态文字 `--primary-text #e85d2a`（on `--surface-2` 4.74:1）、`--primary-soft` 选中淡底；危险红 `#dc2626` 与它色相拉开。原先的 Tailwind 默认蓝 `#2563eb` 已全部弃用。
- **中性色冷调四阶**：暗色 `--bg #0b0c0f → --surface #14161a → --surface-2 #1c1f26`；亮色仍 `#f5f5f5 / #ffffff / #ececec`。
- **排版**：字号阶梯 `12/14/16/20/24/32`；行高 `--lh-body 1.5 / --lh-title 1.25 / --lh-caption 1.4`；字标负字距 `-0.03em` + 字重 700；圆角 8（控件）/12（卡片）/16（弹窗）。
- **信任层**：登录页 shield 图标 + 「连接全程 TLS 加密，密码以 Argon2id 存储」+ `/terms`、`/privacy` 链接（LegalPage，匿名可访问，文案为**事实性表述**，改后端能力时须同步改文案）。
- **空状态引导**：首次空态 = 品牌标记 64px 容器 + 标题 + 描述 + 「粘贴会话 ID」CTA（聚焦底部输入框）；搜索空态给「清除搜索」。

**前端约定**：

- **禁止本地构建**（`npm run build` / `vite build`）：CI 的 `frontend` job 与 Netlify 是唯一构建出口。本地只允许 `npx tsc -b --noEmit`。
- 文案一律走 `t('key')`，zh/en 同步加；用户层**不得**出现 HTTP 状态码或后端原始 `message`——错误统一经 `userMessage()` 收敛。
- `core/store/bridge.ts` 是 WS 帧 → store 分派与请求配对表（三种配对：`request_id`、`(kind,convId,msgId)`、`forward_from`）。
- 已固化的交互细节：乐观消息 `seq=0` 必须排在已确认消息**之后**（`compareMessages`）；回显按 `clientMsgId` 就地合并；已读回执按 `msgId` 水位去重；切换会话 `MessageList` 以 `key={convId}` 重置滚动；发送中打字状态 2.5s 节流；输入框 16px 字号防 iOS 缩放。

---

## 4. 本地开发与门禁

```bash
# 后端
go vet ./server/...
gofmt -l server/                          # CI lint gate：有输出就失败
go test ./server/... -count=1             # 全量 55 包；CI 用 -race -p 4
go test -race -count=1 -p 4 ./...         # 等价 make test
make test-serial                          # 排查跨包干扰
make importlint kinds                     # 红线门禁

# 前端
cd frontend && npm ci
npx tsc -b --noEmit                       # 只允许类型检查
npm run dev                               # 本地开发服务器（.env.local 填 VITE_API_BASE/WS_URL）
```

**铁律（违反会导致事故）**：

1. 构建只允许 CI（tag → Release）或 Netlify（push main）；本地与生产服务器**禁止** `go build` / `npm run build`。
2. 不下载/不安装 SDK 工具链；`protoc` 缺失时 `make proto` 保留已提交的 chatpb，属正常。
3. 品牌资产（UFOT / Unfettered Freedom Of Thought）不得改；任何 UI 文案不得含 emoji。
4. 凭证（SSH 密码、GitHub PAT）不得写入脚本/仓库/记忆；历史脚本里明文残留的凭证应删除并轮换。

**常见坑**：

- CI `go` job 因 `gofmt` 有过输出而整条失败（lint gate）——提交前 `gofmt -w`。
- 测试 `TestCORE3GreySwitchNoDoubleDelivery` 等对时序敏感：必须等 v3 fanout 完成计数（Offered+Deduped+Bypassed + legacySkipped）稳定后切 flag，**不能用固定 sleep 掩盖竞态**（修复见 `74843b8`）。
- `tsc -b` 会产生 `tsconfig.tsbuildinfo`，已在 gitignore 中，别提交。
- 前端 `ChatPage`/`ImageLightbox` 等在懒加载分包里：线上验证要抓对应 chunk，只扫入口 bundle 会误判「没上线」。
- Netlify 偶发部署 `state: error`（如 12-02 几次），API 不暴露原因，重推即可。

---

## 5. 核心协议与不变量（改后端前必读）

- **WS 帧**：JSON 文本帧，外层 snake_case；`payload` 为 base64 编码的 JSON；帧 `id` 必须为数字；`conv_id` 与 `user_id` 互斥，同设判坏帧（见 `docs/ws-protocol.md`、`server/internal/proto/kinds`，共 82 个 kind）。
- **kind 号段**：唯一来源 `server/internal/proto/kinds`；新增 kind 必须过 `scripts/kinds-registry.sh`（号段冲突 + v3 号段锁定）。
- **消息写入**：`data/pipe/flusher.go`——批量提交（默认 batch 500 / 50ms），ACK 只挂在 COMMIT 之后，过期即整批 500（除 `store.ErrDuplicate`：触发 `flushDuplicate` 逐行重放旧 ACK，这是幂等第二层保险，P0 修复）。
- **媒体引用**：`sys_media_refs` 与 `media_media.ref_count` 和消息 INSERT 同事务更新；`uniqueMediaIDs` 去重防 ref_count 通胀；7 天裁剪只删 `ref_count=0`。
- **补拉**：`SYNC_REQUEST(sinceSeq, limit)` 应答是**逐条 102**；`hasMore` 必须做真实存在性探测，不能由 `len(rows)<limit` 反推（已修）。
- **v3 灰度双写**：`v3_bus_enabled / v3_bus_percent` 控制 mailbox 旁路；三态统计 `Offered / Deduped / Bypassed` 互斥（见 `v3split.go` 注释）。生产当前 `v3_bus_enabled=true`、`v3_bus_percent=100`、`universal_pull_enabled=true`。
- **鉴权**：登录后 `Set-Cookie access_token`（HttpOnly；跨站生产 `SameSite=None; Secure`）；HTTP 也接受 `Authorization: Bearer`；**WS 握手只认 Cookie**（或 `Sec-WebSocket-Protocol: bearer, <token>`），不接受 URL query token。
- **注册端点**：`POST /api/auth/register`（email + username + password，密码 ≥10 位，Argon2id 哈希）。门禁**只有** `policy.json` 的 `auth.methods.password`；关闭返回 403 `METHOD_DISABLED`。`sys_feature_flags.registration` 这个 flag **当前不被读取**（不生效），改它不会关注册。
- **限流与惩罚**：分层限流见 `docs/security-spec.md`；登录失败有 `lockRemaining/noteFailure` 升级链（5 → 15m/1h/24h）；`ip` 维度升级限流器（upgradelimit）含 10 轮重置（soak 探针依赖）。
- **可选登录方式**：phone（短信验证码）/ email（魔法链接）/ password / guest，由 `GET /api/auth/methods` 探测；生产当前 `password:true, guest:true, phone:false, email:false`。

---

## 6. 配置与功能开关

- 主配置 `/etc/ufot/ufot.toml`（模板 `deploy/ufot.toml`）：`listen`、`tls_cert/tls_key`、`public_origin`、`cors_mode/cors_origins/allow_any_origin`、`cookie_same_site`、`hot_db`、`admin_db`、`media_dir`、`jwt_key_path`、`pii_hmac_key_path`、`cold_dsn`、`policy_path`、`log_level`、`admin_listen 127.0.0.1:7780`、`metrics_listen 127.0.0.1:9090`。
- 策略 `policy.json`（`/etc/ufot/policy.json`）：`auth.methods.{phone,email,password,guest}`、`rate_limit`、`write_path`（batch_size/flush_interval_ms）、`hot_retention_days`、`archive/backup/trim` 作业、`capacity`。
- 运行时 flags 在热库 `sys_feature_flags`（`ufotctl flags list` / `flags set k=v`），另有 `[feature_flags]` 段兜底。关键：`v3_bus_enabled`、`v3_bus_percent`、`universal_pull_enabled`、`msg_domain_v2_enabled`、`adaptive_control_enabled`、`registration`（不生效）。
- **热重载**：`systemctl reload ufot`（SIGHUP）重读 policy + flags，**改 policy.json 不必重启**。
- 密钥 `/etc/ufot/keys/`：`jwt_sign_key.pem`、`admin_jwt_key.pem`（Ed25519），`ipc_key/hmac_key/pii_key/phone_lookup_key/download_key/upload_secret/audit_chain_key/backup.key`（32B hex）。**缺失时程序启动自动生成并打 WARN**；`install.sh` 的「已存在不覆盖」是刻意的，轮换是独立流程。权限：pem 0640 ufot:ufot，对称密钥 0600 ufot:ufot。
- TLS 证书 `/etc/ufot/tls/`（生产用 Let's Encrypt，从 nginx-proxy-manager 的 archive 拷贝）；管理面仅回环可达，公网不可达。
- 冷库 `cold_dsn` 指向 `db.internal`（无 DNS 时优雅降级 `cold:false`，核心 IM 不受影响；日志出现 "audit store degraded" ERROR 属预期）。

---

## 7. 发布与部署

**唯一合法构建出口**：

1. `git push origin main` → CI 跑 `go`（vet / gofmt / importlint / kinds / test / build）、`soak`（v3 探针）、`frontend`（typecheck / build / dist 包）、`build`（多平台交叉编译）、`src-package`。
2. 打 tag：`git tag vX.Y.Z && git push origin vX.Y.Z` → `release` job 产出 9 个资产（`ufot-vX.Y.Z-linux-{386,amd64,arm,arm64}.tar.gz`、`windows-*.zip`、`src.tar.gz`、`web-dist.tar.gz`、`SHA256SUMS`）。
3. 生产部署（手工流程，服务器不编译）：
   - 下载 amd64 包 + `SHA256SUMS` → `sha256sum -c` 校验；
   - 解包到 `/opt/ufot/releases/vX.Y.Z/bin/` → `ln -sfn` + `mv -Tf` **原子切换** `/opt/ufot/current` 符号链接（旧版本保留可回滚）；
   - `systemctl restart ufot`；**验证必须看** `/proc/<pid>/exe` 指向新 release + md5 与 Release 一致 + `/api/auth/methods` 200 + `journalctl -u ufot` 无 error。
   - **踩过的坑**：`systemctl is-active` 显示 active 不代表换了新二进制（曾因 SSH DNS 抖动导致切换步骤没执行）；必须核 `/proc/<pid>/exe`。
- 前端：`netlify.toml` 绑定本仓库 main（`base=frontend`，`publish=dist`，`command="npm ci && npm run build"`，构建期 env 写死 `VITE_API_BASE/VITE_WS_URL`）；push main 后 Netlify 自动部署，验证要抓懒加载 chunk。
- 首次安装/全新手工部署：`sudo ./deploy/install-interactive`（无 TTY 自动降级参数模式）或按 `docs/deploy.md` 手工：建 `ufot` 用户 → 建目录 → openssl 生成密钥 → 装二进制 → 写 toml/policy → 装 unit → `systemctl enable --now ufot`。空库启动会自动 migrate 建表；首次启动会打印一次性 TOTP 密钥（`journalctl -u ufot | grep otpauth`）。

**当前生产参考**：后端 `server.344977.xyz:3004`（`v2.5.6`，手工部署在 `/opt/ufot/releases/manual-v2.5.6`，全新密钥 + 空库）；前端 `discord.344977.xyz`（Netlify 项目 `makediscord`，最新 `fdb6405`）。

**运维常用**：

| 命令 | 用途 |
|---|---|
| `ufotctl status` / `doctor` | 服务状态 / 体检（DB 完整性、磁盘、冷库连通、审计存储） |
| `ufotctl backup [--dry-run]` | 备份热库与配置（`/var/lib/ufot/backup`） |
| `ufotctl flags list` / `flags set k=v` | 查看 / 修改功能开关 |
| `ufotctl archive --dry-run` / `--run` | 归档预演 / 执行（冷库 PostgreSQL） |
| `ufotctl ban <uid> --days 7` / `unban <uid>` | 封禁 / 解封 |
| `ufotctl audit-verify` | 审计哈希链校验 |
| `opchat` / `adminctl users list --q 张` / `adminctl broadcast send --text "..."` | 终端管理台 / 脚本化 REST CLI |
| `journalctl -u ufot -f`；`kill -USR1 $(pidof ufot)` | 日志；dump 内部状态 |

**生产依赖（不允许动）**：同机 caddy、postgresql、sshd、cron 与 7 个 docker 容器。UFOT 的清除/部署只能碰 `/opt/ufot`、`/etc/ufot`、`/var/lib/ufot`、`/etc/systemd/system/ufot.service`、`ufot` 用户。

---

## 8. 常见任务怎么做

- **加一个 HTTP 端点**：在对应 service（`authsvc` / `mediasvc` / `admin`）写 handler → 在 `assembly_http.go` / `adminrest.go` 注册路由 → 更新 `docs/api-reference.md` 与 `api_contract_*_test.go` 的契约测试（契约测试会统计通过数，缺项会 FAIL）。
- **加一个 WS kind**：改 `proto/chat.proto` → `make proto`（无 protoc 时手改 `chatpb` 或依赖已提交实现）→ `server/internal/proto/kinds/kinds.go` 注册（`make kinds` 会查冲突）→ bridge router / user 层处理 → 更新 `docs/ws-protocol.md` → 写 e2e 测试。
- **改前端路由页**：`app/router.tsx` 加 lazy 路由 → feature 目录写组件 → 文案加 `messages.ts` → `tsc -b --noEmit` → push 让 Netlify 构建。
- **加功能开关**：`internal/pkg/featureflags` 注册 key（有默认值）→ 消费点每次读 `flags.Bool(key, default)` 快照（保证 SIGHUP 热重载）→ `ufotctl flags set` 可改。
- **调部署策略（CORS/限流/登录方式）**：改 `/etc/ufot/policy.json` → `systemctl reload ufot` → `curl /api/auth/methods` 验证。不要改代码重新发版。
- **清理/重装实例**：停服务 → 删 `/opt/ufot`、`/etc/ufot`、`/var/lib/ufot`、unit、`ufot` 用户 → 按 §7 手工重建；先在别处备份（`ufotctl backup` 或 sqlite3 `.backup`）。

---

## 9. 已知缺口与债务（如实记录）

- **容量**：S-1（500 人群 × 1000 在线）与 S-2（1000 × 50）未达标，属单进程 SQLite 的物理包络；破局路径是拉取模式 + v3 总线（`docs/architecture-reset-v2-plan.md`）。
- **`sys_feature_flags.registration`**：flag 存在但注册端点只认 `auth.methods.password`，此 flag 不生效。要么接线，要么在文档写明。
- **冷库未配**：当前生产无 audit 落盘（`cold:false`）。
- **Web Push**：生产未配 VAPID，订阅可注册但不投递（WARN）；`pushsvc` 在未配置时 fail-closed。
- **SW 缓存**：`public/sw.js` 的预缓存清单仍是旧资源名（新 PNG 图标未入缓存），等下次 SW 版本更新时刷。
- **`msg_domain_v2_enabled` / `adaptive_control_enabled`** 等 flag 默认关闭，按 `docs/known-issues.md` 的「flag 门控」纪律推进；未压测项不宣称达标。
- 历史遗留：`docs/architecture.md` 等仍写「纯后端仓库」（已过时）；`FORAGENT.md` 的版本基线是 v2.3.1。
- 安全提醒：历史部署脚本 `/var/minis/workspace/ssh_deploy_final.sh` 等**明文含 SSH 密码与旧 GitHub PAT**，应删除并轮换。

---

## 10. 安全基线（改代码别破坏）

- 错误信息分层：用户层只显示本地化文案（`userMessage()`），原始 code/reason 只进日志/`#/debug`（IndexedDB 脱敏）。
- 注册有限速/封禁检查（`authsvc/register.go`）；登录失败有锁定链；不要绕过。
- 媒体上传有魔数白名单 + 大小上限（图 8MB / 音频 2MB / 文件 20MB）+ 每日配额；`wantsJSON` 只由 `?meta=1` 或严格协商触发，不要用 `Accept` 包含判断（已修）。
- 管理端 TOTP 必须有；`admin.DefaultConfig()` 从零值起步的坑已修，勿回退。
- CORS 生产为 `allow_list`（`https://discord.344977.xyz`、`https://makediscord.netlify.app`）；`allow_any` 不发 `Allow-Credentials`。
- 审计哈希链 + append-only，`ufotctl audit-verify` 可校验。
- 前端：无 `dangerouslySetInnerHTML`、无 `any`/`@ts-ignore`、无 `console.log` 残留（仅 `console.debug` 走 debug 通道）；用户层不硬编码中文（语言切换按钮除外）。
- 上传、推送（SSRF 防护，DNS rebinding dial 校验）、multipart 总量限制等安全修复见 `docs/review-security.md`。

---

## 11. 文档索引与维护约定

- 开发入口：`docs/README.md`（Diátaxis 四象限：教程 / How-to / 参考 / 解释）。
- 必读：`docs/architecture.md`（四层 + ADR）、`docs/client-contract.md`（客户端接入一切）、`docs/ws-protocol.md`（帧 / kind 全表）、`docs/api-reference.md`（HTTP 端点）、`docs/known-issues.md`（缺口）、`docs/brand-guidelines.md`（品牌）、`docs/deploy.md`（部署）、`docs/admin-guide.md`（管理）、`docs/security-spec.md`（安全）。
- 评审记录：`docs/review-server.md`、`docs/review-security.md`、`docs/review/`（多轮敌意评审与修复台账）。
- 变更日志：`CHANGELOG.md`（Keep a Changelog 风格，每次发布更新）；版本号语义化（`vX.Y.Z` tag）。
- 代码约定：Go `gofmt`；TS 无 lint 配置，以 `tsc -b --noEmit` 为准；提交信息「type(scope): 摘要」（如 `fix(chat): ...`、`feat(ui): ...`、`fix(ci): ...`）。
- 发版流程：改代码 → 本地 `go vet` / `go test ./server/... -count=1` / `npx tsc -b --noEmit` → push main 等 CI 全绿 → 打 tag → 下载 Release 校验 → 原子切换 → 验证 → 更新 `CHANGELOG.md` / `docs/known-issues.md`。
- 改 `server/` 的任何协议/字段：同步更新 `docs/client-contract.md` 与（如影响）`FORAGENT.md` 事实速查。

---

*本文档是维护者视角的总览，不替代 `docs/` 下的逐项契约文档。发现与代码不一致处，请以代码为准并回修本文档。*

---

## 12. 故障排查速查

- **服务起不来**：`journalctl -u ufot --since "-5 min"` 找 `"level":"ERROR"`。常见原因：密钥权限（`/etc/ufot/keys/*` 必须 ufot 可读，pem 0640、对称 0600）、`tls_cert/tls_key` 路径不对、`listen` 端口被占（`ss -tlnp | grep 3004`）、配置键拼错（启动日志会打 `key "..." is not implemented by this build (ignored)`，非致命）。
- **能登录但收不到消息**：先看 WS 是否连上（`#/debug` 里应有 `ws-recv kind=5` 心跳回包）；再看 `v3_bus_enabled`——v3 开启时帧走 mailbox，若 `mailbox_entries` 无行或 `v3split` 的 `Offered=0`，检查 `v3_bus_percent` 与 uid 分桶（`InBucket`）。
- **`/api/auth/methods` 返回 403/404**：403 是该方法被 policy 关了（看 `auth.methods`）；404 多半是 CORS 域名不在 `allow_list` 或前端 `VITE_API_BASE` 没注入（Netlify 构建期 env）。
- **`audit store degraded / cold DB unavailable`**：冷库 `cold_dsn` 连不上（`db.internal` 无 DNS）。核心 IM 不受影响；要审计落盘先配冷库。
- **浏览器看到旧版本**：Netlify 已 ready 但 SW 缓存了旧资源——清站点数据（`caches.delete`）或等 SW 更新；验证时抓懒加载 chunk。
- **`database is locked`**：SQLite 并发写；测试里有界重试已处理；生产遇高写入优先调 `write_path.batch_size / flush_interval_ms`（policy 热重载）。
- **注册被拒 `WEAK_PASSWORD`**：密码下限 10 位（硬规则，不可配置）。
- **打包/发布缺资产**：CI `release` 校验步骤需 `cd dist`（曾因 glob 未命中误报 missing，已修）；必需包清单须与 build matrix 对齐。

---

## 13. 测试地图

- **契约测试**：`server/cmd/chatd/api_contract_*_test.go`（user / admin / ws）——枚举 HTTP 端点与 WS 帧，缺项会 `t.Fatalf`（曾出现「打印 FAIL 表格但测试 PASS」的假绿，已修）。改端点务必同步。
- **e2e**：`broadcast_e2e_test.go`、`call_e2e_test.go`、`sync_e2e_test.go`、`json_wire_e2e_test.go`——起真实 assembly + 临时 DB / 端口。
- **v3 / 灰度**：`core3_test.go`（`TestCORE3GreySwitchNoDoubleDelivery`，注意 §4 的时序等待）、`v3wire_test.go`、`v3soak_test.go`（`V3_SOAK_ROUNDS=50 go test ./server/cmd/chatd/ -run TestV3Soak`）。
- **存储层**：`server/internal/data/store/sqlite/*_test.go`（迁移、裁剪、ref_count）、`media_refs_test.go`。
- **认证安全**：`authsvc/*_test.go`（注册风控、OTP 限流、封禁链）。
- **部署仿真**：`.github/workflows/deploy-sim.yml` + `scripts/deploy-interactive-sim.py`；`scripts/release-check.sh`。
- **压测**：`scripts/stress/main.go`（`--conv-members` 调扇出宽度、`--universal-pull`、`--slow-ratio`、`--adaptive-compare`；`-ladder start=256` 自动倍增到可用性 <70%）。
- **前端**：无测试框架；以 `tsc -b --noEmit` + 浏览器实测（登录 / 会话 / 设置 / debug 四页 + `#/terms`）为准。

---

## 14. 变更要点（2026-12 这批维护工作，给后来者留个上下文）

- **前端深度优化**（`5f24edb` → `030300e` → `398fddd` → `c7a7367` → `93900e1` → `63ffdfa` → `1c808b6` → `1891abe` → `34b76ad` → `43070ea` → `9bd7bd9`）：Promise 化确认弹窗替换 `window.confirm`；密码显隐；转发 / 编辑弹窗组件化；HTTP 默认 20s 超时；WS 陈旧 socket 守卫 + 连接超时；运行期令牌自动续期；错误文案统一收敛（不再外泄状态码）；乐观消息排序修复；已读回执水位去重；输入框自适应 / 拖拽 / 粘贴 / 多文件上传；a11y（焦点陷阱、aria-describedby、visibility 隐藏、prefers-contrast）；图片灯箱缩放平移；首屏主题防闪。
- **后端深查修复**（`1af80f3`）：媒体 `ref_count` 断链（7 天后丢附件）修复——`sys_media_refs` + 同事务引用；durable dedup 死代码接线（`flushDuplicate` 逐行重放旧 ACK）；登录挑战 DoS（`latestOTP` 兜底限定、错误 token 不 revoke 原挑战）；注册绕过封禁（接入 `checkBan`）；`hasMore` 恒真导致翻页死循环；`upsertDevice` 设备归属劫持；`wantsJSON` 严格协商；`randomCode` 拒绝采样；`client_msg_id` 空值校验；`v3split` 三态统计；`upgradelimit` prune 等。
- **发版链路**：`3391626` gofmt 两个文件（修 CI lint gate）；`74843b8` 测试时序确定化；`v2.5.6` 发布（amd64 SHA256 `f7a47ba7…`，二进制 md5 `4bd9184c…`）→ 手工部署到 `/opt/ufot/releases/manual-v2.5.6`（清除旧实例 + 空库 + 全新密钥，验证通过：空库自动建表、注册 / 登录 / WS / 心跳往返全通）。
- **品牌系统**（`fdb6405`）：开环 + 逃逸点标记、余烬橙 `#c24e2a / #e85d2a`、字号阶梯 12/14/16/20/24/32、信任层（TLS/Argon2id 说明 + `/terms` `/privacy`）、空状态引导化、favicon 三件套生成（含 maskable 安全区）。
- **账号现状**：生产库 2 个用户——`manual-test@ufot.dev`(id=1) 与 `3449776312@qq.com`(id=2，用户名 `3449776312`)。

---

## 15. 新维护者上手清单（第一天做完这些就够）

1. 读本文件的 §1、§3、§5；再翻 `docs/architecture.md` 的总体架构图和 `docs/client-contract.md` 的目录。
2. `go test ./server/... -count=1` 跑一遍（约 1 分钟），`cd frontend && npx tsc -b --noEmit` 跑一遍，确认环境正常。
3. 在浏览器打开 `https://discord.344977.xyz` 登录一个测试账号，打开 `#/debug` 看一遍 HTTP / WS 日志的形态，知道「正常」长什么样。
4. 改一个小东西走一遍完整流程：加一条文案 → `tsc` → push main → 等 Netlify ready → 浏览器验证；再加一个 flag 或 policy 改动 → `systemctl reload ufot` → 验证。走完一次，发布链路就熟了。
5. 记住三件「不要做」：不要本地/服务器构建；不要改品牌；不要把凭证写进任何文件。
