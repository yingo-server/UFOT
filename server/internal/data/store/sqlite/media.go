package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"github.com/yingo-server/UFOT/server/internal/data/store"
)

// mediaStore implements store.MediaStore over media_media.
//
// Red line: Status!=1 media is unusable — that judgment is the CALLER's; the
// store just stores. RefCount deltas may be negative (message deleted).

type mediaStore struct{ db *sql.DB }

const insertMediaSQL = `INSERT INTO media_media
(media_id, uid, mtype, name, size, mime, width, height, duration_ms, status, sha256, created_at, ref_count, thumb_data, thumb_path, waveform)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`

func (s *mediaStore) Insert(ctx context.Context, m *store.Media) error {
	if m == nil {
		return fmt.Errorf("sqlite: Insert: nil media")
	}
	rc := m.RefCount
	if _, err := s.db.ExecContext(ctx, insertMediaSQL,
		m.MediaID, m.UID, m.MType, m.Name, m.Size, m.Mime, m.Width, m.Height,
		m.DurationMS, m.Status, m.SHA256, m.CreatedAt, rc, m.ThumbData, m.ThumbPath, m.Waveform); err != nil {
		if isDup(err) {
			return fmt.Errorf("sqlite: media %s exists: %w", m.MediaID, store.ErrDuplicate)
		}
		return fmt.Errorf("sqlite: insert media %s: %w", m.MediaID, err)
	}
	return nil
}

func (s *mediaStore) Get(ctx context.Context, mediaID string) (*store.Media, error) {
	var m store.Media
	err := s.db.QueryRowContext(ctx,
		`SELECT media_id, uid, mtype, name, size, mime, width, height, duration_ms, status, sha256, created_at, ref_count, thumb_data, thumb_path, waveform
FROM media_media WHERE media_id = ?`, mediaID).
		Scan(&m.MediaID, &m.UID, &m.MType, &m.Name, &m.Size, &m.Mime, &m.Width, &m.Height,
			&m.DurationMS, &m.Status, &m.SHA256, &m.CreatedAt, &m.RefCount, &m.ThumbData, &m.ThumbPath, &m.Waveform)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("sqlite: media %q: %w", mediaID, store.ErrNotFound)
	}
	if err != nil {
		return nil, fmt.Errorf("sqlite: get media %q: %w", mediaID, err)
	}
	return &m, nil
}

// GetBySHA256 finds an existing row by content hash (duplicate upload path).
func (s *mediaStore) GetBySHA256(ctx context.Context, sha string) (*store.Media, error) {
	var m store.Media
	err := s.db.QueryRowContext(ctx,
		`SELECT media_id, uid, mtype, name, size, mime, width, height, duration_ms, status, sha256, created_at, ref_count, thumb_data, thumb_path, waveform
FROM media_media WHERE sha256 = ? AND sha256 <> '' LIMIT 1`, sha).
		Scan(&m.MediaID, &m.UID, &m.MType, &m.Name, &m.Size, &m.Mime, &m.Width, &m.Height,
			&m.DurationMS, &m.Status, &m.SHA256, &m.CreatedAt, &m.RefCount, &m.ThumbData, &m.ThumbPath, &m.Waveform)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("sqlite: media sha %s: %w", sha, store.ErrNotFound)
	}
	if err != nil {
		return nil, fmt.Errorf("sqlite: media by sha %s: %w", sha, err)
	}
	return &m, nil
}

// mediaSelectCols is the single projection shared by Get and GetMediaBatch —
// adding a column to media_media must only change this constant.
const mediaSelectCols = `media_id, uid, mtype, name, size, mime, width, height, duration_ms, status, sha256, created_at, ref_count, thumb_data, thumb_path, waveform`

// GetMediaBatch resolves ALL ids with one WHERE IN query (chunked to stay
// under SQLite's bind-parameter ceiling). Missing ids are simply absent from
// the result; a partial failure returns the error so callers can fall back to
// uplink-only media data rather than claiming store fields are authoritative.
func (s *mediaStore) GetMediaBatch(ctx context.Context, ids []string) (map[string]*store.Media, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	out := make(map[string]*store.Media, len(ids))
	const chunkSize = 500 // 16 columns/row × 500 = 8000 binds, safe on pre-3.32 SQLite
	for start := 0; start < len(ids); start += chunkSize {
		end := start + chunkSize
		if end > len(ids) {
			end = len(ids)
		}
		part := ids[start:end]
		ph := make([]string, len(part))
		args := make([]any, len(part))
		for i, id := range part {
			ph[i] = "?"
			args[i] = id
		}
		q := `SELECT ` + mediaSelectCols + ` FROM media_media WHERE media_id IN (` +
			strings.Join(ph, ",") + `)`
		rows, err := s.db.QueryContext(ctx, q, args...)
		if err != nil {
			return nil, fmt.Errorf("sqlite: batch get media: %w", err)
		}
		for rows.Next() {
			var m store.Media
			if err := rows.Scan(&m.MediaID, &m.UID, &m.MType, &m.Name, &m.Size, &m.Mime, &m.Width, &m.Height,
				&m.DurationMS, &m.Status, &m.SHA256, &m.CreatedAt, &m.RefCount, &m.ThumbData, &m.ThumbPath, &m.Waveform); err != nil {
				_ = rows.Close()
				return nil, fmt.Errorf("sqlite: batch scan media: %w", err)
			}
			out[m.MediaID] = &m
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return nil, fmt.Errorf("sqlite: batch rows media: %w", err)
		}
		_ = rows.Close()
	}
	return out, nil
}

func (s *mediaStore) UpdateStatus(ctx context.Context, mediaID string, status int) error {
	res, err := s.db.ExecContext(ctx,
		`UPDATE media_media SET status = ? WHERE media_id = ?`, status, mediaID)
	if err != nil {
		return fmt.Errorf("sqlite: update media status %q: %w", mediaID, err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return fmt.Errorf("sqlite: media %q: %w", mediaID, store.ErrNotFound)
	}
	return nil
}

func (s *mediaStore) IncRefCount(ctx context.Context, mediaID string, delta int64) error {
	res, err := s.db.ExecContext(ctx,
		`UPDATE media_media SET ref_count = ref_count + ? WHERE media_id = ?`, delta, mediaID)
	if err != nil {
		return fmt.Errorf("sqlite: inc ref %q: %w", mediaID, err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return fmt.Errorf("sqlite: media %q: %w", mediaID, store.ErrNotFound)
	}
	return nil
}

// AddRef is IncRefCount(+1) with existence asserted.
func (s *mediaStore) AddRef(ctx context.Context, mediaID string) error {
	return s.IncRefCount(ctx, mediaID, 1)
}

// UsageOf returns the total bytes owned by one user (SUM(size)) — the
// per-user quota basis. A user with no rows reports 0, not an error.
func (s *mediaStore) UsageOf(ctx context.Context, uid int64) (int64, error) {
	var n sql.NullInt64
	if err := s.db.QueryRowContext(ctx,
		`SELECT SUM(size) FROM media_media WHERE uid = ?`, uid).Scan(&n); err != nil {
		return 0, fmt.Errorf("sqlite: media usage uid=%d: %w", uid, err)
	}
	return n.Int64, nil
}

// TotalUsage returns the total bytes across ALL users (the global quota
// basis). An empty table reports 0.
func (s *mediaStore) TotalUsage(ctx context.Context) (int64, error) {
	var n sql.NullInt64
	if err := s.db.QueryRowContext(ctx,
		`SELECT SUM(size) FROM media_media`).Scan(&n); err != nil {
		return 0, fmt.Errorf("sqlite: media total usage: %w", err)
	}
	return n.Int64, nil
}
