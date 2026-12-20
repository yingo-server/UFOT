-- media domain (hot, SQLite). 0007: index supporting trim of expired presigns.
CREATE INDEX IF NOT EXISTS idx_media_presigns_expires_at ON media_presigns (expires_at);
