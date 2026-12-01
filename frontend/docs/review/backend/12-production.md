# 第 12 章 生产环境配套系统缺失（21 宗罪 + 20 小罪）

### 罪 12.1：metrics_listen 幽灵配置
### 罪 12.2：全仓无 Prometheus/metrics/pprof 端点
### 罪 12.3：watchdog_interval_sec 幽灵配置
### 罪 12.4：systemd 明确放弃 Watchdog
### 罪 12.5：backup.sh 无 timer 调度
### 罪 12.6：无 restore.sh
### 罪 12.7：审计链校验任务不存在
### 罪 12.8：密钥轮换不支持（单 KID "k1"）
### 罪 12.9：ufotctl doctor 不检查幽灵配置
### 罪 12.10：无慢查询/EXPLAIN 工具
### 罪 12.11：无告警出口（webhook/alertmanager）
### 罪 12.12：降级只记日志无 metrics
### 罪 12.13：3 套 health 端点无统一语义
### 罪 12.14：shutdown 超时与 runCtx 脱钩
### 罪 12.15：4 处 recover 吞 drain 错误
### 罪 12.16：v3 split 失败只记数无告警
### 罪 12.17：`RequireAuditStore` 默认 false 静默降级
### 罪 12.18：`deploy/ufot.toml` 注释说"策略真源 policy.json"，但 max_devices 等在代码里硬编码
### 罪 12.19：环境变量注入 DSN 无校验
### 罪 12.20：无配置 diff/reload dry-run 工具
### 罪 12.21：release 包无 THIRD_PARTY_LICENSES

#### 配套小罪（20）
1. `ufot.toml:25` 幽灵 metrics。
2. `ufot.toml:75` 幽灵 watchdog。
3. `ufot.toml:78` 幽灵 device cap。
4. `ufot.toml:81-82` 幽灵上传配额。
5. systemd WatchdogSec 注释掉。
6. `Type=simple` + `NotifyAccess=none`。
7. 无 timer 文件。
8. 无 restore。
9. 无审计校验 job。
10. KID 硬编码 "k1"。
11. `doctor.go` 不查配置。
12. 无 EXPLAIN。
13. 无 alertmanager。
14. `assemble.go:286` 降级只日志。
15. 3 health。
16. `assemble.go:705` Background ctx。
17. 4 recover。
18. `v3split.go:126` 只记数。
19. `config.go:43` RequireAuditStore 默认 false。
20. 无 third-party licenses。

---

