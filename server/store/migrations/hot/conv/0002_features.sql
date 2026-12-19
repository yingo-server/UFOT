-- conv domain (hot, SQLite). 0002: reserved-kind feature tables
-- (220 MUTE uses the existing conv_members.muted_until column).

-- 221 PIN: per-message pins (any member may pin/unpin) and per-user
-- conversation pins (msg_id=0 in the wire payload maps to conv_user_pins).
CREATE TABLE IF NOT EXISTS conv_message_pins (
    cid        INTEGER NOT NULL,
    msg_id     INTEGER NOT NULL,
    pinned_by  INTEGER NOT NULL,
    pinned_at  INTEGER NOT NULL,
    PRIMARY KEY (cid, msg_id)
);
CREATE TABLE IF NOT EXISTS conv_user_pins (
    cid        INTEGER NOT NULL,
    uid        INTEGER NOT NULL,
    pinned_at  INTEGER NOT NULL,
    PRIMARY KEY (cid, uid)
);

-- 231 DRAFT: one draft row per (conversation, user).
CREATE TABLE IF NOT EXISTS conv_drafts (
    cid        INTEGER NOT NULL,
    uid        INTEGER NOT NULL,
    text       TEXT    NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (cid, uid)
);
