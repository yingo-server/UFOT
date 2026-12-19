package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// features.go: storage for the formerly-reserved WS kinds.
// Methods are on *DB (not on the embedded per-domain structs) so adding them
// never changes the store.*Store interfaces used by older fakes; the pipe
// reaches them through small optional interfaces (type assertions).

// SetMemberMutedUntil sets conv_members.muted_until (seconds; 0 = unmuted)
// for one member. Row must exist (membership was checked by the domain).
func (db *DB) SetMemberMutedUntil(ctx context.Context, cid, uid, until int64) error {
	res, err := db.ExecContext(ctx,
		`UPDATE conv_members SET muted_until = ? WHERE cid = ? AND uid = ?`, until, cid, uid)
	if err != nil {
		return fmt.Errorf("sqlite: set muted_until cid=%d uid=%d: %w", cid, uid, err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return fmt.Errorf("sqlite: set muted_until: member cid=%d uid=%d not found", cid, uid)
	}
	return nil
}

// SetMessagePin pins/unpins either a message (msgID > 0, conversation-wide)
// or a conversation for one user (msgID == 0, pinner = by).
func (db *DB) SetMessagePin(ctx context.Context, cid, msgID, by int64, pinned bool) error {
	now := time.Now().Unix()
	if msgID == 0 {
		if pinned {
			_, err := db.ExecContext(ctx,
				`INSERT INTO conv_user_pins (cid, uid, pinned_at) VALUES (?, ?, ?)
ON CONFLICT(cid, uid) DO UPDATE SET pinned_at = excluded.pinned_at`, cid, by, now)
			if err != nil {
				return fmt.Errorf("sqlite: pin conversation cid=%d uid=%d: %w", cid, by, err)
			}
			return nil
		}
		if _, err := db.ExecContext(ctx,
			`DELETE FROM conv_user_pins WHERE cid = ? AND uid = ?`, cid, by); err != nil {
			return fmt.Errorf("sqlite: unpin conversation cid=%d uid=%d: %w", cid, by, err)
		}
		return nil
	}
	if pinned {
		_, err := db.ExecContext(ctx,
			`INSERT INTO conv_message_pins (cid, msg_id, pinned_by, pinned_at) VALUES (?, ?, ?, ?)
ON CONFLICT(cid, msg_id) DO UPDATE SET pinned_by = excluded.pinned_by, pinned_at = excluded.pinned_at`,
			cid, msgID, by, now)
		if err != nil {
			return fmt.Errorf("sqlite: pin message cid=%d msg=%d: %w", cid, msgID, err)
		}
		return nil
	}
	if _, err := db.ExecContext(ctx,
		`DELETE FROM conv_message_pins WHERE cid = ? AND msg_id = ?`, cid, msgID); err != nil {
		return fmt.Errorf("sqlite: unpin message cid=%d msg=%d: %w", cid, msgID, err)
	}
	return nil
}

// SetDraft upserts the (cid, uid) draft; empty text deletes the row.
func (db *DB) SetDraft(ctx context.Context, cid, uid int64, text string) error {
	if text == "" {
		if _, err := db.ExecContext(ctx,
			`DELETE FROM conv_drafts WHERE cid = ? AND uid = ?`, cid, uid); err != nil {
			return fmt.Errorf("sqlite: clear draft cid=%d uid=%d: %w", cid, uid, err)
		}
		return nil
	}
	if _, err := db.ExecContext(ctx,
		`INSERT INTO conv_drafts (cid, uid, text, updated_at) VALUES (?, ?, ?, ?)
ON CONFLICT(cid, uid) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at`,
		cid, uid, text, time.Now().Unix()); err != nil {
		return fmt.Errorf("sqlite: set draft cid=%d uid=%d: %w", cid, uid, err)
	}
	return nil
}

// BlockUser records uid → blocked (idempotent).
func (db *DB) BlockUser(ctx context.Context, uid, target int64) error {
	if _, err := db.ExecContext(ctx,
		`INSERT INTO identity_blocks (uid, blocked_uid, created_at) VALUES (?, ?, ?)
ON CONFLICT(uid, blocked_uid) DO NOTHING`, uid, target, time.Now().Unix()); err != nil {
		return fmt.Errorf("sqlite: block uid=%d target=%d: %w", uid, target, err)
	}
	return nil
}

// UnblockUser removes uid → target (idempotent).
func (db *DB) UnblockUser(ctx context.Context, uid, target int64) error {
	if _, err := db.ExecContext(ctx,
		`DELETE FROM identity_blocks WHERE uid = ? AND blocked_uid = ?`, uid, target); err != nil {
		return fmt.Errorf("sqlite: unblock uid=%d target=%d: %w", uid, target, err)
	}
	return nil
}

// IsBlocked reports whether uid has blocked target.
func (db *DB) IsBlocked(ctx context.Context, uid, target int64) (bool, error) {
	var one int
	err := db.QueryRowContext(ctx,
		`SELECT 1 FROM identity_blocks WHERE uid = ? AND blocked_uid = ?`, uid, target).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("sqlite: is blocked uid=%d target=%d: %w", uid, target, err)
	}
	return true, nil
}
