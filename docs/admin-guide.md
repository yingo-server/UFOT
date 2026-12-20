# UFOT 管理员指南

面向自部署 UFOT 的服务器管理员。

## 部署

### 要求

- Linux 服务器（2C2G 起），systemd
- 域名，TLS 由 Caddy 自动管理
- 外部 PostgreSQL（冷存储）

### 初始化

```bash
# 生成临时密码文件（0600）后交互安装；首个管理员只能经 install.sh 显式引导创建
umask 077; printf '%s' '至少14位的强密码' > /tmp/ufot-admin.pass
sudo ./deploy/install.sh --admin-user admin --admin-pass-file /tmp/ufot-admin.pass --cold-dsn 'postgres://...'
rm -f /tmp/ufot-admin.pass
sudoedit /etc/ufot/ufot.toml      # 填写域名、冷库连接、供应商等
sudo systemctl enable --now ufot
```

**首个管理员不是由用户注册产生的**（用户面 `/api/auth/register` 只创建聊天账号）：首启引导读取 `UFOT_ADMIN_USER` / `UFOT_ADMIN_PASS_FILE`，创建 `adm_admins` 记录并把一次性 TOTP secret **只打印一次到 journald**；随后安装脚本把密码文件复制为 `/etc/ufot/admin-bootstrap.pass`，首启成功后服务端删除该文件。请在首次启动日志中取得 `otpauth://`，立即在认证器登记 TOTP，然后从 `/etc/ufot/env` 中移除 `UFOT_ADMIN_USER` / `UFOT_ADMIN_PASS_FILE`（`systemctl restart ufot`）。管理面无浏览器后台：请使用 `adminctl` / `opchat` / 管理 REST（默认 `127.0.0.1:7781`，经 Caddy 白名单反代）。

## 日常运维

```bash
ufotctl status          # systemd unit 状态 + SIGUSR1 dump 摘要 + 热库统计（消息数/最新时间/文件大小）
ufotctl backup          # 立即备份（热库 + 配置 + 密钥清单）
journalctl -u ufot -f   # 跟随日志；-g trace_id=xxx 排查单条消息
```

热库 SQLite 保留最近 90 天，每日 04:00 自动归档至冷库，备份每日 05:30 自动执行（策略见 `/etc/ufot/policy.json`，改完 `systemctl reload ufot` 生效）。`ufot-audit-verify.timer` 需要 `UFOT_COLD_DSN`（`--cold-dsn`）；未配置冷库 DSN 时安装脚本**不会启用**该 timer，`ufotctl audit-verify` 也会以退出码 77 明确报“未配置冷库 DSN”，而不是假装校验通过。

## 内容治理

- **封禁/解封**：`ufotctl ban <uid> --level 2 --days 7` / `ufotctl unban <uid>`（或 `adminctl`）。封禁撤销其 refresh 家族，既有 access 会在过期/下次刷新时被拒绝
- **举报**：`adminctl reports list|handle` 查看与管理举报队列；普通举报 24h 内处理，涉未成年人/人身威胁 2h 内升级
- **紧急下架**：值班管理员可经管理 REST/CLI 立即撤回消息并封禁；事后 24h 补双人复核并核对审计链
- **广播/公告/维护**：`adminctl broadcast preview --text "..."` 预览触达人数，`adminctl broadcast send --text "..."` 发送；公告/维护通过管理 REST `POST /api/v1/announce` / `/api/v1/maintenance`，均写审计

## 应急

| 场景 | 操作 |
|---|---|
| 注册被刷 | `ufotctl flags set auth.methods.password=false`（或用管理 REST 设开关；游客开关 `auth.methods.guest` 同步关闭） |
| 数据事故 | 先备份热库，再按需关闭写入相关开关并排查；`ufotctl doctor` + 日志 |
| 安全事故 | `sudo systemctl stop ufot`，防火墙只留 SSH，通知用户并保留 `/var/lib/ufot` 证据 |
| 单用户盗号 | `ufotctl ban <uid> --level 2 --days 7` 封禁并撤销 refresh 家族，联系用户核实后解封 |

以上开关须 5 分钟内可执行；全部管理操作写入审计日志（防篡改哈希链；配置冷库 DSN 后由 timer 周期校验）。

## 合规要点

- 审计日志保留 5 年；登录日志 180 天；用户注销有 15 天冷静期
- 用户申请数据导出须在规定时间内响应（后台导出队列）
- 举报证据加密保全，不可被普通删除流程清除

## 升级与回滚

> `server/cmd/ufotctl/upgrade.go` 有升级计划实现与单测，但 `ufotctl` 的 `main.go` **未接入 `upgrade` 子命令**（直接调用会按未知命令退出 64）；`docs/cli-reference.md` 也按此记录。日常升级/回滚请使用已发布的 `deploy/release.sh` 流程（保留 `current` 与 `last` 两个 release 目录，健康检查失败自动回滚）：

```bash
# 升级（在仓库/发布机上，带自动回滚）
./deploy/release.sh --target root@chat.example.com --skip-build   # 发布包已构建时

# 手工回滚：切换 current 到 last 后重启
sudo ln -sfn /opt/ufot/releases/<上一版本> /opt/ufot/current.new
sudo mv -Tf /opt/ufot/current.new /opt/ufot/current
sudo systemctl restart ufot
```

安装布局中不存在 `/opt/ufot/previous` 目录；回滚点是 `/opt/ufot/last` 指向的 release。

详细架构与开发信息见 [开发文档](README.md)。

## 供应商接入与 TURN 自检（v1.4）

### 供应商适配器（短信 / 邮件 / 验证码）

三个通道均为**通用 HTTP webhook**：POST JSON 到配置 URL，超时 3 秒，非 2xx 即失败。阿里云/腾讯云等云厂商 SDK 不内置——自建轻量 relay 持有云厂商密钥，UFOT 只见 webhook。示例模板见 `deploy/providers.example.toml`（不含真实密钥）。

部署步骤：
1. 复制示例并填入 relay 地址：`sudo install -m 0640 deploy/providers.example.toml /etc/ufot/providers.toml`
2. 在 `/etc/ufot/ufot.toml` 加一行 `providers_path = "/etc/ufot/providers.toml"`，然后 `systemctl reload ufot`
3. 未配置该文件（或某通道 url 为空）时，该通道保持 **fail-closed**：短信/邮件验证码照常签发但不投递，图形验证码请求按 `CAPTCHA_REQUIRED` 拒绝——绝不 panic，也绝不静默放行

### TURN 连通性自检

通话沿用「自备 TURN」策略。管理面诊断端点（`GET /api/v1/diagnostics/turn`，需 `metrics.read` 权限，经管理 REST 调用）：

1. 在 chatd 配置加 `turn_url = "turn:turn.example.com:3478?transport=udp"`（或 `turns:`）
2. `systemctl reload ufot` 后用 `adminctl`/curl 调管理 REST `GET /api/v1/diagnostics/turn` 测试 TURN 连通性；TCP 探测为一次成功连接，UDP 探测发送一个最小 STUN Binding Request，收到任意合法应答即视为存活
3. 整体预算 3 秒；结果（ok / transport / addr / detail / duration_ms）只在管理面显示，不暴露凭据、不影响用户面
4. 未配置 `turn_url` 时返回 `ok=false, detail="turn not configured"`，不会报错
