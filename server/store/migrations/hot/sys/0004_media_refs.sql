-- sys domain (hot, SQLite). 0004: media→conversation reference table
-- (ADDITIVE ONLY).
--
-- Why: canReadMedia (mediasvc ACL) previously resolved "which conversations
-- may read this media" with a LIKE '%<media_id>%' full scan over
-- msg_messages_hot (content BLOB — no index possible). Every non-uploader
-- GET became a full table scan: a DoS vector on a large hot DB.
--
-- Write time (Upload / media ready): one row per (media_id, cid) reference.
-- Read time (ACL): SELECT cid FROM sys_media_refs WHERE media_id = ?
-- with the PK index → O(log n). Old LIKE scan remains as fallback only
-- when the table is empty (pre-existing uploads are backfilled by the
-- media GC / trim job owner on next touch; ACL stays fail-closed either way).
CREATE TABLE IF NOT EXISTS sys_media_refs (
    media_id TEXT    NOT NULL,
    cid      INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (media_id, cid)
);
