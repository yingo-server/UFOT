-- msg domain (cold, PostgreSQL). 0002: automatic monthly partition maintenance.
--
-- 0001 creates only previous/current/next month partitions. Four months later
-- inserts fail with "no partition of relation found for row". A full
-- pg_partman deployment is out of scope (no extension dependency allowed);
-- this migration provides the mechanism half: an idempotent function that
-- ensures partitions for [now-1m, now+3m] exist. The archiver job calls it
-- at every run (see server/cmd/chatd/jobs.go) — with pgx's simple protocol
-- it is safe to call repeatedly.
CREATE OR REPLACE FUNCTION msg.ensure_recent_partitions()
RETURNS void AS $$
DECLARE
    k SMALLINT;
BEGIN
    FOR k IN -1..3 LOOP
        PERFORM msg.ensure_month_partition(date_trunc('month', now() + (k || ' month')::interval));
    END LOOP;
END;
$$ LANGUAGE plpgsql;

-- Ensure the next two months exist immediately too (0001 created -1/0/+1).
SELECT msg.ensure_month_partition(date_trunc('month', now() + INTERVAL '2 months'));
SELECT msg.ensure_month_partition(date_trunc('month', now() + INTERVAL '3 months'));
