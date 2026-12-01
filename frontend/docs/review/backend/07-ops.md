# 第 7 章 配置与可运维性（22 宗罪 + 20 小罪）

### 罪 7.1：手写 TOML 解析器
`config.go:219-253`（已在罪 2.x/3.x 多次提及，配置维度单列）

### 罪 7.2：8 个幽灵配置项
`deploy/ufot.toml` 有、`config.go` 不认：
`metrics_listen`、`watchdog_interval_sec`、`max_devices_per_user`、`max_upload_bytes`、`daily_upload_bytes_per_user`、`video_enabled`、`call_enabled`、`registration`、`readonly`（`comm` 实测 8 个顶层 + 4 个 flag）

### 罪 7.3：`metrics_listen` 承诺 Prometheus 但代码 0 处
`grep -rn 'prometheus\|/metrics\|otel\|pprof' server/` = 0

### 罪 7.4：systemd watchdog 明确放弃
`deploy/systemd/ufot.service` 注释承认无 sd_notify。

### 罪 7.5：备份脚本无调度
`deploy/backup.sh` 存在，但 `find deploy -name '*timer*'` = 0。

### 罪 7.6：无 restore 脚本
- 备份不可恢复 = 无备份。

### 罪 7.7：审计链校验任务不存在
`install.sh:399` 提示运维"确认审计链校验任务"，代码无。

### 罪 7.8：密钥轮换不支持
`authn.NewSigner().WithKID("k1")` 硬编码单 KID。

### 罪 7.9：`config.go` 布尔解析 `v == "true"` 大小写敏感
`config.go:149,157,169,171`

### 罪 7.10：未知 key 静默忽略
`config.go:122-189` 无 default。

### 罪 7.11：`parseTOML` 注释 strip bug
`config.go:246-249`：`key = "a # b"` 被截断。

### 罪 7.12：重复 section 覆盖
`config.go:236-237`

### 罪 7.13：SIGHUP reload 限流"tightest-ever"状态残留
`limitwire.go:69-71`

### 罪 7.14：adaptive flag-off 后本进程失效
`adaptive.go:98-103`（同罪 1.11）

### 罪 7.15：feature flags 默认开启未验证功能
`flags.go:78-89`：`universal_pull/adaptive/msg_domain_v2` 默认 true，CI 无 S-1~S-7 压测 job。

### 罪 7.16：`ToInt` 支持 12 种类型 —— flag 类型混乱
`flags.go:182-221`

### 罪 7.17：`Bool` vs `BoolMap` 两套语义
`flags.go:222` vs `grey.go:37`

### 罪 7.18：日志无采样
`router.go:85`

### 罪 7.19：三套 health 端点
`assemble.go:586`、`admin.go:67`、`handler/api.go:149`

### 罪 7.20：shutdown `time.After(50ms)` 非确定性
`assemble.go:716-719`

### 罪 7.21：`ufotctl doctor` 不检查幽灵配置
`cmd/ufotctl/doctor.go`

### 罪 7.22：无慢查询/EXPLAIN 检查
全仓 grep = 0。

#### 配置小罪（20）
1. `config.go:85` allow_any 默认。
2. `config.go:86` AllowAnyOrigin 默认 true。
3. `config.go:149` 布尔大小写。
4. `config.go:246` 注释 strip。
5. `config.go:236` section 覆盖。
6. `config.go:122` 未知 key。
7. `config.go:173-183` Atoi 失败静默忽略。
8. `deploy/ufot.toml:25` metrics_listen 幽灵。
9. `deploy/ufot.toml:75` watchdog 幽灵。
10. `deploy/ufot.toml:78-82` 配额幽灵。
11. `limitwire.go:69` tightest-ever。
12. `flags.go:78-89` 默认全开。
13. `flags.go:182` ToInt 12 类型。
14. `grey.go:37` BoolMap 双语义。
15. `router.go:85` 日志风暴。
16. `assemble.go:716` 50ms。
17. `admin/server.go:65` TrustProxy true。
18. `handler/api.go:33` TrustProxy false 矛盾。
19. `install.sh:399` 审计校验提示无实现。
20. `service` unit 注释多处承认缺失。

---

