# 第 4 章 数据层（22 宗罪 + 20 小罪）

### 罪 4.1：假 LRU 批量淘汰一半
`server/internal/bus/mailbox/hub.go:45-76`
- **危险**：第 4097 key 进来删前 2048，刚用过的 key 被淘汰 → 重复投递。
- **正确**：真 LRU 或 `hashicorp/golang-lru`。

### 罪 4.2：`dedup_key TEXT` 存二进制字符串
`hub.go:243-247` + `hot/mailbox/0001_mailbox_init.sql`
- **危险**：SQLite TEXT 与 `\x00` 行为未定义。
- **正确**：BLOB 或 hex string。

### 罪 4.3：媒体批量查询仍是 N+1
`server/internal/data/pipe/flusher.go:259-265`
- **危险**：注释称"never N+1 storm"，实际 `for id := range ids { media.Get(id) }`。
- **正确**：`GetMediaBatch(ids)` 一条 `WHERE IN`。

### 罪 4.4：seq 分配与 INSERT 不同事务 → seq 空洞
`flusher.go:203-220`
- **危险**：AppendMessages 失败时 seq 已消耗。
- **正确**：同事务。

### 罪 4.5：冷库分区表无自动维护
`server/store/migrations/cold/msg/0001_init.sql`
- **危险**：只建上月/本月/下月分区，4 个月后插入失败。
- **正确**：pg_partman 或月度 job。

### 罪 4.6：`auto_vacuum=INCREMENTAL` 对已有库 no-op
`server/internal/data/store/sqlite/sqlite.go:159-174`
- **危险**：生产库永不回收空间，注释说"停机 VACUUM"没人做。
- **正确**：迁移里做转换或后台 incremental_vacuum。

### 罪 4.7：PRAGMA 逐连接执行不保证
`sqlite.go:117-130` + 4 连接池（`:114`）
- **危险**：PRAGMA 在任意连接执行，不保证每连接生效。
- **正确**：DSN 参数统一。

### 罪 4.8：`synchronous=NORMAL` 与持久性承诺矛盾
`sqlite.go:121` + `flusher.go:28-31`（"ACK 挂 COMMIT"）
- **危险**：崩溃可能丢最近事务，但 ACK 已发。
- **正确**：生产用 FULL 或明确接受风险。

### 罪 4.9：UNIQUE(client_msg_id) 在 NULL 时失效
`server/store/migrations/hot/msg/0001_init.sql`
- **危险**：无 client_msg_id 的消息可重复插入。
- **正确**：用空串代替 NULL，或部分索引。

### 罪 4.10：`identity_bans` 无 UNIQUE(uid)
`server/store/migrations/hot/identity/0001_init.sql`
- **危险**：同一用户多条 ban，GetBan 取哪条不确定。
- **正确**：UNIQUE(uid)。

### 罪 4.11：OTP 秒级精度导致限流失效
`server/internal/authsvc/store.go:141-142`
- **危险**：同秒多次请求，resend 间隔判定失效。
- **正确**：毫秒。

### 罪 4.12：`latestOTP` ORDER BY created_at 同秒不确定
`server/internal/authsvc/store.go:125-129`
- **危险**：同秒多 challenge 顺序不定。
- **正确**：加 challenge_id 二级排序。

### 罪 4.13：`sys_rate_limit_penalty` 无过期清理
`server/store/migrations/hot/sys/0001_init.sql`
- **危险**：表无限增长。
- **正确**：定期 DELETE WHERE until < now。

### 罪 4.14：冷库 `buildPlaceholders` 手写占位符拼接
`server/internal/data/store/pg/cold.go:119-140`
- **危险**：虽只拼 `$n` 安全，但重复造轮子。
- **正确**：sqlx.In。

### 罪 4.15：`RowsAffected()` 忽略错误
`cold.go:183`

### 罪 4.16：`driverVarLimit` 魔法数 999
`server/internal/data/store/sqlite/msgwriter.go:86`

### 罪 4.17：迁移用 `fmt.Sprintf` 拼表名
`server/internal/data/store/migrate/migrate.go:205-212,218-219,292-295`
- **危险**：虽是常量，但模式不好。
- **正确**：常量字符串直接写。

### 罪 4.18：迁移 checksum 只防篡改不防语义漂移
`migrate.go:164-169`
- **危险**：改了未应用的 migration 文件不报错（VerifyChecksum 对未应用返回 true）。
- **正确**：应用前检查 git 历史。

### 罪 4.19：冷库分区函数用 `format()` + `%L` 拼 SQL
`cold/msg/0001_init.sql:ensure_month_partition`
- **危险**：虽参数化安全，但动态 DDL 复杂。
- **正确**：pg_partman。

### 罪 4.20：审计 trigger 只防 UPDATE/DELETE 不防 TRUNCATE/DROP
`cold/sys/0001_audit_log.sql`
- **危险**：有权限的攻击者可 TRUNCATE 绕过 append-only。
- **正确**：REVOKE TRUNCATE/DROP 权限。

### 罪 4.21：`media_media.sha256` 无 UNIQUE
`hot/media/0001_init.sql`
- **危险**：内容寻址去重靠应用层，并发上传同文件产生重复行。
- **正确**：UNIQUE(sha256)。

### 罪 4.22：`mailbox_cursors.updated_at` 无索引但按时间查
`hot/mailbox/0001_mailbox_init.sql`
- **危险**：compaction job 若按 updated_at 扫描会全表。
- **正确**：加索引。

#### 数据层小罪（20）
1. `sqlite.go:114` 4 连接池各占 8MB cache。
2. `sqlite.go:121` synchronous=NORMAL。
3. `sqlite.go:216` rollback 忽略。
4. `flusher.go:259-265` N+1。
5. `flusher.go:203-220` seq 空洞。
6. `hub.go:45-76` 假 LRU。
7. `hub.go:243-247` 二进制 TEXT。
8. `cold.go:183` RowsAffected 忽略。
9. `cold.go:119-140` 手写 placeholder。
10. `msgwriter.go:86` 魔法数 999。
11. `migrate.go:205` Sprintf 表名。
12. `migrate.go:166` checksum 语义。
13. `hot/msg/0001_init.sql` NULL UNIQUE。
14. `hot/identity/0001_init.sql` bans 无 UNIQUE。
15. `hot/media/0001_init.sql` sha256 无 UNIQUE。
16. `hot/sys/0001_init.sql` penalty 无清理。
17. `cold/msg/0001_init.sql` 分区无维护。
18. `cold/sys/0001_audit_log.sql` trigger 不全。
19. `authsvc/store.go:141` 秒级精度。
20. `authsvc/store.go:125` ORDER BY 不确定。

---

