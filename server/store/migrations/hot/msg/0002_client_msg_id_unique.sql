-- msg domain (hot, SQLite). 0002: partial unique index for client_msg_id.
--
-- 0001 已 deployed 且 checksum 被 runner 校验，不可修改；本迁移以新增索引的
-- 方式修复 UNIQUE(cid, sender_id, client_msg_id) 在 client_msg_id IS NULL
-- 时失效的问题（SQLite NULL 互不相等，UNIQUE 约束放行多条 NULL）。
--
-- 部分索引只约束非 NULL 的 client_msg_id，语义与 0001 的原 UNIQUE 一致，
-- 只是把"空值"纳入幂等键；已存在的重复 NULL 行不会被本次迁移删除（数据
-- 修复属运维，迁移只建立机制），新写入从此被约束。
CREATE UNIQUE INDEX IF NOT EXISTS uidx_msg_cid_sender_cmid_nonnull
    ON msg_messages_hot (cid, sender_id, client_msg_id)
    WHERE client_msg_id IS NOT NULL;
