// store.go: push subscription persistence (hot DB, sys_push_subscriptions).
//
// Pattern mirrors the mailbox store (internal/bus/mailbox/store.go): the
// SQLite handle is INJECTED by the assembly layer (the same hot DB handle
// the data layer opens), so this package depends on database/sql only and
// never imports internal/data/*.
//
// The DDL lives in the migration tree
// (server/store/migrations/hot/sys/0005_push_subscriptions.sql); this file
// is the only place that talks to that table.
package pushsvc

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"fmt"
	"time"
)

// SubscriptionStore persists push subscriptions.
//
// The interface exists so the service can be tested without a database; the
// concrete implementation is Store (SQLite). A nil store means "in-memory
// only" (degraded mode): subscriptions still work, but they are lost on
// restart — the assembly always injects a real store.
type SubscriptionStore interface {
	// Upsert registers (or refreshes) one subscription of a uid.
	Upsert(ctx context.Context, uid int64, sub Subscription) error
	// Delete removes one subscription of a uid (no-op if absent).
	Delete(ctx context.Context, uid int64, endpoint string) error
	// DeleteAll removes every subscription of a uid (logout / device revoke).
	DeleteAll(ctx context.Context, uid int64) error
	// List returns every stored subscription (startup restore).
	List(ctx context.Context) ([]StoredSubscription, error)
}

// StoredSubscription is one row of sys_push_subscriptions.
type StoredSubscription struct {
	UID       int64
	Endpoint  string
	P256DH    string
	Auth      string
	CreatedAt int64 // unix ms of the first registration
}

// Store is the SQLite implementation of SubscriptionStore.
type Store struct {
	db *sql.DB
	// now is overridable in tests (no clock mocking in this package).
	now func() time.Time
}

// NewStore builds the SQLite-backed store over an injected hot DB handle.
func NewStore(db *sql.DB) *Store {
	return &Store{db: db, now: time.Now}
}

// SQL statements (parameterized; the package never concatenates SQL text).
const (
	upsertSubSQL = `INSERT INTO sys_push_subscriptions
		(uid, endpoint_hash, endpoint, keys_p256dh, keys_auth, created_at)
		VALUES (?, ?, ?, ?, ?, ?)
ON CONFLICT(endpoint_hash) DO UPDATE SET
		uid = excluded.uid,
		endpoint = excluded.endpoint,
		keys_p256dh = excluded.keys_p256dh,
		keys_auth = excluded.keys_auth`

	deleteSubSQL = `DELETE FROM sys_push_subscriptions
		WHERE uid = ? AND endpoint_hash = ?`

	deleteSubsByUIDSQL = `DELETE FROM sys_push_subscriptions WHERE uid = ?`

	listSubsSQL = `SELECT uid, endpoint, keys_p256dh, keys_auth, created_at
		FROM sys_push_subscriptions ORDER BY uid, endpoint_hash`
)

// endpointHash is the primary key of a subscription row: sha256(endpoint)
// in lowercase hex. The endpoint itself is a long URL that may carry a
// one-shot secret, so the index key is a hash, not the URL.
func endpointHash(endpoint string) string {
	sum := sha256.Sum256([]byte(endpoint))
	return hex.EncodeToString(sum[:])
}

// Upsert registers (or refreshes) one subscription.
//
// created_at is deliberately NOT bumped on conflict: it answers "since when
// is this browser push-enabled", not "when did the key last rotate".
func (s *Store) Upsert(ctx context.Context, uid int64, sub Subscription) error {
	if s == nil || s.db == nil {
		return fmt.Errorf("pushsvc: store: no database")
	}
	_, err := s.db.ExecContext(ctx, upsertSubSQL,
		uid, endpointHash(sub.Endpoint), sub.Endpoint, sub.P256DH, sub.Auth, s.now().UnixMilli())
	if err != nil {
		return fmt.Errorf("pushsvc: upsert subscription uid=%d: %w", uid, err)
	}
	return nil
}

// Delete removes one subscription of a uid. Absent rows are not an error
// (delete is idempotent).
func (s *Store) Delete(ctx context.Context, uid int64, endpoint string) error {
	if s == nil || s.db == nil {
		return fmt.Errorf("pushsvc: store: no database")
	}
	if _, err := s.db.ExecContext(ctx, deleteSubSQL, uid, endpointHash(endpoint)); err != nil {
		return fmt.Errorf("pushsvc: delete subscription uid=%d: %w", uid, err)
	}
	return nil
}

// DeleteAll removes every subscription of a uid (logout / device revoke).
func (s *Store) DeleteAll(ctx context.Context, uid int64) error {
	if s == nil || s.db == nil {
		return fmt.Errorf("pushsvc: store: no database")
	}
	if _, err := s.db.ExecContext(ctx, deleteSubsByUIDSQL, uid); err != nil {
		return fmt.Errorf("pushsvc: delete subscriptions uid=%d: %w", uid, err)
	}
	return nil
}

// List returns every stored subscription (startup restore).
func (s *Store) List(ctx context.Context) ([]StoredSubscription, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("pushsvc: store: no database")
	}
	rows, err := s.db.QueryContext(ctx, listSubsSQL)
	if err != nil {
		return nil, fmt.Errorf("pushsvc: list subscriptions: %w", err)
	}
	defer rows.Close()
	var out []StoredSubscription
	for rows.Next() {
		var sub StoredSubscription
		if err := rows.Scan(&sub.UID, &sub.Endpoint, &sub.P256DH, &sub.Auth, &sub.CreatedAt); err != nil {
			return nil, fmt.Errorf("pushsvc: scan subscription: %w", err)
		}
		out = append(out, sub)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("pushsvc: list subscriptions rows: %w", err)
	}
	return out, nil
}
