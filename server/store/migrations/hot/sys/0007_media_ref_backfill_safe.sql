-- sys domain (hot, SQLite). 0007: safe re-run of media reference backfill.
-- 0006 must stay byte-identical (checksum recorded); scalar $.media values
-- are skipped here via json_each's own j.type (json_extract would throw).

-- sys domain (hot, SQLite). 0006: media reference chain backfill (P0-1).
--
-- Why: media_media.ref_count is the Trimmer's only "still in use" signal
-- (hot/media DELETE ... WHERE created_at < ? AND ref_count = 0). Nothing ever
-- wrote it, and nothing ever wrote sys_media_refs either (the 0004 table was
-- only populated opportunistically by the media ACL's legacy LIKE fallback),
-- so every media row looked unreferenced and was deleted 7 days after upload
-- while its messages still pointed at it — broken attachments / dead files.
--
-- The live write path now maintains both structures inside the message-commit
-- transaction (sqlite.msgWriter.applyMediaRefs). This file repairs the rows
-- that predate that fix:
--
--   1. rebuild sys_media_refs from the hot message contents (JSON array
--      "media" of objects carrying mediaId or media_id);
--   2. recompute ref_count as COUNT(*)-of-refs per media, which is the exact
--      invariant the write path keeps: one count per referencing
--      conversation, not per message.
--
-- Unknown / dangling media ids are NOT inserted (the EXISTS-equivalent
-- `IN (SELECT media_id ...)` filter): a bogus id in a client payload must not
-- become an ACL grant. json_valid() guards rows whose content is not JSON
-- (or not JSON at all), so a single malformed row cannot abort the migration.
--
-- One-time cost: a full pass over msg_messages_hot (JSON parse per row). It
-- runs exactly once per deployment, inside the migration transaction.

INSERT OR IGNORE INTO sys_media_refs (media_id, cid, created_at)
SELECT DISTINCT
       COALESCE(json_extract(j.value, '$.mediaId'), json_extract(j.value, '$.media_id')),
       m.cid,
       m.sent_at
FROM msg_messages_hot AS m, json_each(m.content, '$.media') AS j
WHERE m.content IS NOT NULL
  -- Cheap prefilter: content is a BLOB (bound []byte) so LIKE would never
  -- match; CAST + instr skips the JSON parser for text-only messages while
  -- still examining every row exactly once.
  AND instr(CAST(m.content AS TEXT), '"media"') > 0
  AND json_valid(m.content)
  AND j.type = 'object'
  AND COALESCE(json_extract(j.value, '$.mediaId'), json_extract(j.value, '$.media_id')) IS NOT NULL
  AND COALESCE(json_extract(j.value, '$.mediaId'), json_extract(j.value, '$.media_id')) <> ''
  AND COALESCE(json_extract(j.value, '$.mediaId'), json_extract(j.value, '$.media_id'))
      IN (SELECT media_id FROM media_media);

UPDATE media_media
SET ref_count = (
    SELECT COUNT(*) FROM sys_media_refs AS r WHERE r.media_id = media_media.media_id
)
WHERE ref_count <> (
    SELECT COUNT(*) FROM sys_media_refs AS r WHERE r.media_id = media_media.media_id
);
