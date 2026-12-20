-- media domain (hot, SQLite). 0006: WS MEDIA_PRESIGN (300-304) pending uploads.
CREATE TABLE IF NOT EXISTS media_presigns (
    media_id   TEXT    PRIMARY KEY,
    uid        INTEGER NOT NULL,
    mime       TEXT    NOT NULL,
    max_size   INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    used       INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_media_presigns_uid ON media_presigns (uid);
