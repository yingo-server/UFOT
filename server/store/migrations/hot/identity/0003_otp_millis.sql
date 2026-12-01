-- identity domain (hot, SQLite). 0003: OTP timestamp precision + deterministic order.
--
-- 0002 的 identity_otp 用秒级 created_at：同秒多次请求的 resend 间隔判定
-- 失效。本迁移把 OTP 时间列改为毫秒级（expires_at/consumed_at 同列毫秒），
-- 并新增毫秒 resend 索引。0002 已 deployed，不能改 checksum；这里走与
-- identity_bans 相同的表重建路径。
--
-- 旧数据迁移：created_at/expires_at/consumed_at 非零值 ×1000 转成毫秒，
-- 0 保持 0（哨兵）。迁移窗口内正在使用的 challenge 会在重启后失效
-- （旧代码秒级 expiry 与新代码毫秒 expiry 语义不同），但 OTP TTL 只有
-- 5 分钟，且部署窗口通常短暂；这是必要的语义切换代价。
CREATE TABLE IF NOT EXISTS identity_otp_new (
    challenge_id TEXT    PRIMARY KEY,
    id_type      INTEGER NOT NULL,
    subject      TEXT    NOT NULL,
    code_hash    TEXT    NOT NULL,
    attempts     INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 5,
    created_at   INTEGER NOT NULL,          -- unix ms
    expires_at   INTEGER NOT NULL,          -- unix ms
    consumed_at  INTEGER NOT NULL DEFAULT 0, -- unix ms, 0 = unused
    revoked      INTEGER NOT NULL DEFAULT 0,
    ip_hash      TEXT    NOT NULL DEFAULT '',
    device_id    TEXT    NOT NULL DEFAULT ''
);

INSERT INTO identity_otp_new
(challenge_id, id_type, subject, code_hash, attempts, max_attempts,
 created_at, expires_at, consumed_at, revoked, ip_hash, device_id)
SELECT challenge_id, id_type, subject, code_hash, attempts, max_attempts,
       created_at * 1000, expires_at * 1000,
       CASE WHEN consumed_at = 0 THEN 0 ELSE consumed_at * 1000 END,
       revoked, ip_hash, device_id
FROM identity_otp;

DROP TABLE identity_otp;
ALTER TABLE identity_otp_new RENAME TO identity_otp;
CREATE INDEX IF NOT EXISTS idx_identity_otp_subject ON identity_otp (id_type, subject, created_at);
CREATE INDEX IF NOT EXISTS idx_identity_otp_ip ON identity_otp (ip_hash, created_at);
