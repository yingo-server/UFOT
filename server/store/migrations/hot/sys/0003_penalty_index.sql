-- sys domain (hot, SQLite). 0003: expire rate-limit penalties.
--
-- 0001 的 sys_rate_limit_penalty 没有过期清理，逐 subject/penalty upsert
-- 会让表无限增长。SQLite 无法给表加 TTL 机制；本迁移只建立清理索引
-- （按 until 范围删除走索引），真正的 DELETE 由 trimmer 的 built-in 规则
-- 定期执行（job 层，strategy/policy 分离）。
CREATE INDEX IF NOT EXISTS idx_sys_rate_limit_penalty_until
    ON sys_rate_limit_penalty (until);
