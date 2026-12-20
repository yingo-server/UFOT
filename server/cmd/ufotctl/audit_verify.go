package main

// audit_verify.go: `ufotctl audit-verify` — cold-store audit chain verifier
// (罪 7.7: install.sh tells the operator to "确认审计链校验任务" but no code
// existed; this is that code, runnable from cron as well as by hand).
//
// Integrity model: each sys.audit_log row stores prev_hash + record_hash =
// SHA256(prev_hash || canonical(event)) with the same canonicalization the
// writer used (pg.RecordHash). The verifier recomputes the chain from the
// start row and fails on any mismatch — a tampered/reordered/deleted row
// breaks every subsequent link.

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"flag"
	"fmt"
	"strings"
	"time"
)

// auditRow is one journal record as read from the cold DB.
type auditRow struct {
	id         int64
	actor      string
	action     string
	subject    string
	detail     []byte
	prevHash   string
	recordHash string
	at         int64
}

const auditVerifyUsage = `audit-verify [--dsn DSN] [--from ID] [--limit N]

  --dsn DSN     cold store DSN (default UFOT_COLD_DSN)
  --from ID     start verifying at audit_log id >= ID (default 1)
  --limit N     max rows per verification run (default 100000)`

// cmdAuditVerify recomputes the hash chain of sys.audit_log and reports the
// first inconsistency (or OK). Exit codes follow the CLI contract:
// 0 = chain intact (or empty), 65 = unusable target (no DSN / table missing).
// A broken chain is reported on stdout and returned as a plain error (exit 1).
func cmdAuditVerify(ctx context.Context, e *environment, g globals, args []string) error {
	fs := flag.NewFlagSet("audit-verify", flag.ContinueOnError)
	dsnFlag := fs.String("dsn", "", "cold store DSN (default UFOT_COLD_DSN)")
	from := fs.Int64("from", 1, "start at audit_log id >= FROM")
	limit := fs.Int("limit", 100000, "max rows per run")
	if err := parseFlags(fs, e, "audit-verify", args, false); err != nil {
		return err
	}
	if fs.NArg() > 0 {
		return usagef("audit-verify: unexpected argument %q\n\n%s", fs.Arg(0), auditVerifyUsage)
	}

	dsn := strings.TrimSpace(*dsnFlag)
	if dsn == "" {
		dsn = strings.TrimSpace(e.getenv("UFOT_COLD_DSN"))
	}
	if dsn == "" {
		return deniedf("未配置冷库 DSN（--dsn 或 UFOT_COLD_DSN）——审计日志存于冷库，无法校验")
	}

	db, err := sql.Open("postgres", dsn)
	if err != nil {
		return notFoundf("打开冷库失败: %v", err)
	}
	defer db.Close()

	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()

	n, firstBad, err := verifyAuditChain(ctx, db, *from, int64(*limit))
	if err != nil {
		if strings.Contains(err.Error(), "does not exist") {
			return notFoundf("sys.audit_log 不存在（冷库迁移未执行？）: %v", err)
		}
		return fmt.Errorf("audit-verify: %w", err)
	}
	if firstBad != 0 {
		e.printf("audit chain BROKEN at id %d (rows scanned from %d: %d)\n", firstBad, *from, n)
		return fmt.Errorf("audit-verify: chain broken at id %d", firstBad)
	}
	e.printf("audit chain OK: %d rows verified (from id %d, prev_hash→record_hash 链完整)\n", n, *from)
	return nil
}

// verifyAuditChain walks the journal in id order and recomputes
// record_hash = pg.RecordHash(prev_hash, event). The genesis row's prev_hash
// is NULL/empty; every subsequent row must chain onto the previous
// record_hash. Returns rows scanned and the id of the first bad row (0 = OK).
func verifyAuditChain(ctx context.Context, db *sql.DB, from, limit int64) (int64, int64, error) {
	var (
		scanned  int64
		expectPv string
		firstBad int64
	)
	if from > 1 {
		// 增量校验的锚点：id < from 的最后一行的 record_hash。
		var prev sql.NullString
		err := db.QueryRowContext(ctx,
			`SELECT record_hash FROM sys.audit_log WHERE id < $1 ORDER BY id DESC LIMIT 1`, from).Scan(&prev)
		if err == nil {
			expectPv = prev.String
		} else if err != sql.ErrNoRows {
			return 0, 0, err
		}
	}
	rows, err := db.QueryContext(ctx, `SELECT id, actor, action, subject,
 COALESCE(detail::text, ''), COALESCE(prev_hash, ''), record_hash, at
FROM sys.audit_log WHERE id >= $1 ORDER BY id ASC LIMIT $2`, from, limit)
	if err != nil {
		return 0, 0, err
	}
	defer rows.Close()

	for rows.Next() {
		var r auditRow
		if err := rows.Scan(&r.id, &r.actor, &r.action, &r.subject,
			&r.detail, &r.prevHash, &r.recordHash, &r.at); err != nil {
			return scanned, firstBad, err
		}
		scanned++
		// 链连续性：prev_hash 必须等于上一行的 record_hash（首行期望空）。
		if r.prevHash != expectPv {
			if firstBad == 0 {
				firstBad = r.id
			}
			return scanned, firstBad, nil
		}
		// 哈希正确性：record_hash 必须等于重算值（防就地篡改）。
		want := coldRecordHash(r.prevHash, r.actor, r.action, r.subject, r.detail, r.at)
		if r.recordHash != want {
			if firstBad == 0 {
				firstBad = r.id
			}
			return scanned, firstBad, nil
		}
		expectPv = r.recordHash
	}
	if err := rows.Err(); err != nil {
		return scanned, firstBad, err
	}
	// 窗口恰好装满时，校验下一行是否接在本窗口末行之后（尾部截断检测）。
	if firstBad == 0 && scanned > 0 && scanned == limit {
		var nextID int64
		var nextPv sql.NullString
		if nerr := db.QueryRowContext(ctx,
			`SELECT id, COALESCE(prev_hash, '') FROM sys.audit_log WHERE id > ? ORDER BY id ASC LIMIT 1`,
			from+limit-1).Scan(&nextID, &nextPv); nerr == nil {
			if nextPv.String != expectPv {
				return scanned, nextID, nil
			}
		}
	}
	return scanned, firstBad, nil
}

// coldRecordHash mirrors pg.RecordHash (SHA256(prev_hash || canonical(event)))
// without importing the pg package (which would drag the migration tree in).
// The canonical separator (\x1f) and field order MUST stay byte-identical to
// the writer; if pg.RecordHash ever changes, change this too.
func coldRecordHash(prev, actor, action, subject string, detail []byte, at int64) string {
	canonical := fmt.Sprintf("%s\x1f%s\x1f%s\x1f%s\x1f%d", actor, action, subject, string(detail), at)
	sum := sha256.Sum256(append([]byte(prev), canonical...))
	return hex.EncodeToString(sum[:])
}
