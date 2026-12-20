package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/yingo-server/UFOT/server/internal/data/store"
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
		// 只允许置顶本会话内真实存在的消息；每会话上限 100 条防表膨胀。
		var exists int
		if err := db.QueryRowContext(ctx,
			`SELECT 1 FROM msg_messages_hot WHERE cid = ? AND msg_id = ?`, cid, msgID).Scan(&exists); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return fmt.Errorf("sqlite: pin message cid=%d msg=%d: %w", cid, msgID, store.ErrNotFound)
			}
			return fmt.Errorf("sqlite: check pin message: %w", err)
		}
		var cnt int
		if err := db.QueryRowContext(ctx,
			`SELECT COUNT(*) FROM conv_message_pins WHERE cid = ? AND msg_id <> ?`, cid, msgID).Scan(&cnt); err == nil && cnt >= 100 {
			return fmt.Errorf("sqlite: pin message cid=%d: too many pinned messages", cid)
		}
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

// PinnedConversation reports whether uid pinned cid (221 PIN msg_id=0).
func (db *DB) PinnedConversation(ctx context.Context, cid, uid int64) (bool, error) {
	var one int
	err := db.QueryRowContext(ctx,
		`SELECT 1 FROM conv_user_pins WHERE cid = ? AND uid = ?`, cid, uid).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("sqlite: pinned conversation cid=%d uid=%d: %w", cid, uid, err)
	}
	return true, nil
}

// PinnedMessages returns pinned message ids for cid, newest first.
func (db *DB) PinnedMessages(ctx context.Context, cid int64) ([]int64, error) {
	rows, err := db.QueryContext(ctx,
		`SELECT msg_id FROM conv_message_pins WHERE cid = ? ORDER BY pinned_at DESC, msg_id DESC`, cid)
	if err != nil {
		return nil, fmt.Errorf("sqlite: pinned messages cid=%d: %w", cid, err)
	}
	defer rows.Close()
	var out []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

// ListBlocked returns the uids uid has blocked.
func (db *DB) ListBlocked(ctx context.Context, uid int64) ([]int64, error) {
	rows, err := db.QueryContext(ctx,
		`SELECT blocked_uid FROM identity_blocks WHERE uid = ? ORDER BY created_at DESC, blocked_uid`, uid)
	if err != nil {
		return nil, fmt.Errorf("sqlite: list blocked uid=%d: %w", uid, err)
	}
	defer rows.Close()
	var out []int64
	for rows.Next() {
		var v int64
		if err := rows.Scan(&v); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

// ----------------------------------------------------------------- presign (300-304)

// CreatePresign reserves a media_id for a WS-presigned upload.
func (db *DB) CreatePresign(ctx context.Context, mediaID string, uid int64, mime string, maxSize, now, expiresAt int64) error {
	if _, err := db.ExecContext(ctx,
		`INSERT INTO media_presigns (media_id, uid, mime, max_size, created_at, expires_at, used)
VALUES (?, ?, ?, ?, ?, ?, 0)`, mediaID, uid, mime, maxSize, now, expiresAt); err != nil {
		return fmt.Errorf("sqlite: create presign %s: %w", mediaID, err)
	}
	return nil
}

// GetPresign returns the pending reservation or ErrNotFound.
func (db *DB) GetPresign(ctx context.Context, mediaID string) (uid int64, mime string, maxSize, expiresAt int64, used int, err error) {
	err = db.QueryRowContext(ctx,
		`SELECT uid, mime, max_size, expires_at, used FROM media_presigns WHERE media_id = ?`, mediaID).
		Scan(&uid, &mime, &maxSize, &expiresAt, &used)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, "", 0, 0, 0, fmt.Errorf("sqlite: presign %s: %w", mediaID, store.ErrNotFound)
	}
	if err != nil {
		return 0, "", 0, 0, 0, fmt.Errorf("sqlite: get presign %s: %w", mediaID, err)
	}
	return
}

// MarkPresignUsed atomically consumes an unused, unexpired reservation.
// Returns ErrNotFound when another upload already consumed it or it expired.
func (db *DB) MarkPresignUsed(ctx context.Context, mediaID string) error {
	res, err := db.ExecContext(ctx,
		`UPDATE media_presigns SET used = 1 WHERE media_id = ? AND used = 0 AND expires_at >= ?`,
		mediaID, time.Now().Unix())
	if err != nil {
		return fmt.Errorf("sqlite: use presign %s: %w", mediaID, err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return fmt.Errorf("sqlite: use presign %s: %w", mediaID, store.ErrNotFound)
	}
	return nil
}

// DeletePresign removes a reservation (MEDIA_EXPIRE 303), owner-scoped.
func (db *DB) DeletePresign(ctx context.Context, mediaID string, uid int64) error {
	if _, err := db.ExecContext(ctx,
		`DELETE FROM media_presigns WHERE media_id = ? AND uid = ?`, mediaID, uid); err != nil {
		return fmt.Errorf("sqlite: delete presign %s: %w", mediaID, err)
	}
	return nil
}

// ------------------------------------------------------------ pins / blocks read

// ListMessagePins returns the pinned messages of cid, newest pin first.
func (db *DB) ListMessagePins(ctx context.Context, cid int64) ([]store.PinRow, error) {
	rows, err := db.QueryContext(ctx,
		`SELECT msg_id, pinned_by, pinned_at FROM conv_message_pins WHERE cid = ? ORDER BY pinned_at DESC, msg_id DESC`, cid)
	if err != nil {
		return nil, fmt.Errorf("sqlite: list pins cid=%d: %w", cid, err)
	}
	defer rows.Close()
	var out []store.PinRow
	for rows.Next() {
		var r store.PinRow
		if err := rows.Scan(&r.MsgID, &r.PinnedBy, &r.PinnedAt); err != nil {
			return nil, fmt.Errorf("sqlite: scan pin: %w", err)
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// IsConvPinned reports whether uid pinned conversation cid.
func (db *DB) IsConvPinned(ctx context.Context, cid, uid int64) (bool, error) {
	var one int
	err := db.QueryRowContext(ctx,
		`SELECT 1 FROM conv_user_pins WHERE cid = ? AND uid = ?`, cid, uid).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("sqlite: is conv pinned: %w", err)
	}
	return true, nil
}

// ListBlocks returns the uids the user has blocked (451 list).
func (db *DB) ListBlocks(ctx context.Context, uid int64) ([]int64, error) {
	rows, err := db.QueryContext(ctx,
		`SELECT blocked_uid FROM identity_blocks WHERE uid = ? ORDER BY created_at DESC, blocked_uid ASC`, uid)
	if err != nil {
		return nil, fmt.Errorf("sqlite: list blocks uid=%d: %w", uid, err)
	}
	defer rows.Close()
	var out []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("sqlite: scan block: %w", err)
		}
		out = append(out, id)
	}
	return out, rows.Err()
}
