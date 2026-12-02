-- sys domain (hot, SQLite). 0005: Web Push subscription registry (ADDITIVE ONLY).
--
-- Why (review B-14): pushsvc kept every subscription in a process-local
-- map, so a restart silently killed delivery for every user — the browser
-- believed it was subscribed ("204 on subscribe") while the server had
-- forgotten every endpoint, and nothing ever re-subscribed it.
--
-- Write time: POST /api/push/subscribe → upsert one row per endpoint.
-- Read time: process start → the whole table is loaded back into the
-- in-memory index (the table is tiny: one row per browser push endpoint).
-- Delete time: POST /api/push/unsubscribe, logout/revoke (all rows of a
-- uid), and dead-endpoint cleanup (push service answered 404/410).
--
-- Key design: the primary key is endpoint_hash alone — sha256(endpoint).
-- A browser push endpoint belongs to exactly ONE account at a time: if the
-- primary key also carried uid, the same browser (switching accounts)
-- would keep two live rows and account A's messages would be pushed to a
-- browser now used by account B. Upserting on endpoint_hash therefore
-- re-owns the endpoint (and refreshes the key material on key rotation).
--
-- endpoint_hash is a hash (not the URL) so the PK index stays short: the
-- endpoint is a long URL that may carry a one-shot secret. The plaintext
-- endpoint is still stored — delivery needs it.
--
-- created_at is unix ms of the FIRST registration and is deliberately NOT
-- bumped on re-subscribe: it answers "how long has this browser been
-- push-enabled", not "when did the key last rotate".
CREATE TABLE IF NOT EXISTS sys_push_subscriptions (
    uid           INTEGER NOT NULL,
    endpoint_hash TEXT    NOT NULL,
    endpoint      TEXT    NOT NULL,
    keys_p256dh   TEXT    NOT NULL,
    keys_auth     TEXT    NOT NULL,
    created_at    INTEGER NOT NULL,
    PRIMARY KEY (endpoint_hash)
);

-- Per-uid lookup (logout/revoke drops every row of one uid).
CREATE INDEX IF NOT EXISTS idx_sys_push_subscriptions_uid
    ON sys_push_subscriptions (uid);
