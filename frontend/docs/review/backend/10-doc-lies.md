# 第 10 章 文档与代码的谎言（22 宗罪 + 20 小罪）

### 罪 10.1：`admin/server.go:4-6` "never imports user authn" vs `:28`
### 罪 10.2：`authsvc/store.go:3-11` "honored in spirit"
### 罪 10.3：`totp.go:80-81` "constant-time for malformed" vs `:88-90`
### 罪 10.4：`pushsvc.go:296-298` "DialContext 二次校验" vs `sender.go:103`
### 罪 10.5：`assemble.go:3-4` "No business rules" vs :83/:407/:754
### 罪 10.6：`bridge/pipeline.go:1-4` "唯一 import 全部组件" vs wire.go
### 罪 10.7：`main.go:5` "只做接线" vs assemble.go 876 行
### 罪 10.8：`config.go:3-6` "unknown keys must not crash" 实为静默忽略
### 罪 10.9：`flusher.go:222-225` "never N+1 storm" vs `:259-265`
### 罪 10.10：`sharedframe.go:3-24` 设计优秀但 `:38` 忽略 Marshal 错误
### 罪 10.11：`mediasvc.go:1-6` "presigned direct upload is 1.1 scope" — 确实没实现，但 push 已接
### 罪 10.12：`install.sh:399` "确认审计链校验任务" — 任务不存在
### 罪 10.13：`deploy/ufot.toml:25` metrics_listen — 无实现
### 罪 10.14：`deploy/ufot.toml:75` watchdog_interval_sec — 无实现
### 罪 10.15：`systemd unit` "安全基线逐条对应" — MemoryDenyWriteExecute 豁免
### 罪 10.16：`install.sh:403` "backup.sh 由 policy backup.cron 调度" — 无 timer
### 罪 10.17：`v3split.go:4-11` "中间态铁律" — 无对账无原子切换
### 罪 10.18：`limits.go:69-71` "tightest-ever" — 热更无法放宽
### 罪 10.19：`flags.go:78-79` "S-1~S-7 守门" — CI 无压测
### 罪 10.20：`cod ec.go:144` `var _ = base64.StdEncoding` — 假 import 锚点
### 罪 10.21：`jobs.go:130` `_ = kinds.KindJobTrigger` — 假 doc link
### 罪 10.22：git 历史 `dd4c53e` 承认 CI 假绿（"FAIL rows but never failed"）

#### 文档谎言小罪（20）
1. `assemble.go:3-4` No business rules。
2. `main.go:5` 只做接线。
3. `pipeline.go:1-4` 唯一 import。
4. `admin/server.go:4-6` never imports authn。
5. `authsvc/store.go:5` honored in spirit。
6. `totp.go:80-81` constant-time。
7. `pushsvc.go:296-298` DialContext。
8. `config.go:5-6` unknown keys。
9. `flusher.go:222` never N+1。
10. `install.sh:399` 审计校验。
11. `install.sh:403` backup cron。
12. `ufot.toml:25` metrics。
13. `ufot.toml:75` watchdog。
14. `ufot.service` 安全基线。
15. `v3split.go:4-11` 中间态铁律。
16. `limitwire.go:69` tightest-ever。
17. `flags.go:78` S-1~S-7。
18. `codec.go:144` base64 锚点。
19. `jobs.go:130` doc link。
20. `git dd4c53e` CI 假绿。

---

