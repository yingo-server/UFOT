-- media domain (hot, SQLite). 0005: content-addressed dedup at DB level.
--
-- media_media.sha256 原无 UNIQUE，并发上传同一内容会写入重复行（应用层
-- 去重不足）。本迁移新增部分唯一索引：只约束非空 sha256（历史行可能有
-- NULL/空串，不参与内容寻址）。已存在的重复 sha256 不会被删除；新写入
-- 被约束并映射为 store.ErrDuplicate。
CREATE UNIQUE INDEX IF NOT EXISTS uidx_media_sha256
    ON media_media (sha256)
    WHERE sha256 IS NOT NULL AND sha256 <> '';
