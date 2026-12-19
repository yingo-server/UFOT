-- identity domain (hot, SQLite). 0004: directed user blocks (451/452).
CREATE TABLE IF NOT EXISTS identity_blocks (
    uid         INTEGER NOT NULL,
    blocked_uid INTEGER NOT NULL,
    created_at  INTEGER NOT NULL,
    PRIMARY KEY (uid, blocked_uid)
);
CREATE INDEX IF NOT EXISTS idx_identity_blocks_target ON identity_blocks (blocked_uid);
