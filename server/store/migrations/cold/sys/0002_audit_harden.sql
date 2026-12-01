-- sys domain (cold, PostgreSQL). 0002: harden audit-log append-only enforcement.
--
-- 0001 installed BEFORE UPDATE OR DELETE row triggers. A superuser or a role
-- with TRUNCATE/DROP privilege can bypass row triggers entirely (TRUNCATE
-- does not fire row-level triggers; DROP removes them). Defense in depth:
-- revoke those privileges from PUBLIC and from the application role, and add
-- a statement-level trigger for TRUNCATE. The hash chain itself (prev_hash /
-- record_hash) is a further integrity signal verified by the audit job.
--
-- NOTE: REVOKE from a specific app role is deployment-specific; this
-- migration locks down PUBLIC (everyone) and documents the app-role step in
-- docs/deploy.md. A role granted TRUNCATE explicitly after this migration
-- can still bypass — operators must keep that grant reviewed.

-- Statement-level trigger fires for TRUNCATE (row triggers do not).
CREATE OR REPLACE FUNCTION sys.audit_log_block_truncate() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'sys.audit_log is append-only (TRUNCATE blocked)';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_log_no_truncate ON sys.audit_log;
CREATE TRIGGER trg_audit_log_no_truncate
    BEFORE TRUNCATE ON sys.audit_log
    FOR EACH STATEMENT EXECUTE FUNCTION sys.audit_log_block_truncate();

-- PUBLIC is the default grantee of table privileges on newly created tables
-- in many clusters; remove any blanket truncate/delete/update/write access.
REVOKE TRUNCATE, DELETE, UPDATE ON sys.audit_log FROM PUBLIC;
