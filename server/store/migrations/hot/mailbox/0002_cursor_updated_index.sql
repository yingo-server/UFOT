-- mailbox 分域（hot, SQLite）。0002：compaction 按 updated_at 扫描游标。
--
-- mailbox_cursors 现有主键只有 user_id；compaction job 若按 updated_at
-- 查找长期未推进的游标会全表扫描。新增索引覆盖该访问路径。
CREATE INDEX IF NOT EXISTS idx_mailbox_cursors_updated
    ON mailbox_cursors (updated_at);
