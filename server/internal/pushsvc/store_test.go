// store_test.go —— push subscription 持久化层单测（批次 17 补齐）：
//
//	T-SUB-1 Upsert 幂等：同 endpoint 二次 Upsert 覆盖 uid（不产生重复行）；
//	T-SUB-2 Delete：删除指定 (uid, endpoint)；删不存在的行是 no-op；
//	T-SUB-3 DeleteAll：删除 uid 的全部行，不影响其他 uid；
//	T-SUB-4 List/Restore 往返：写入的字段完整读回；
//	T-SUB-5 endpoint 换主：同 endpoint 换 uid 后旧 uid 的 List 为空。
//
// 参照 internal/bus/mailbox/hub_test.go 的 testStore 模式：真 SQLite 临时库，
// DDL 直接套用 server/store/migrations/hot/sys/0005_push_subscriptions.sql，
// 不 import migrate/embed FS（避免 pushsvc→data 依赖）。
package pushsvc

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"

	_ "github.com/mattn/go-sqlite3"
)

// migrationSQL 与 store/migrations/hot/sys/0005_push_subscriptions.sql 同步。
const migrationSQL = `
CREATE TABLE IF NOT EXISTS sys_push_subscriptions (
    uid           INTEGER NOT NULL,
    endpoint_hash TEXT    NOT NULL,
    endpoint      TEXT    NOT NULL,
    keys_p256dh   TEXT    NOT NULL,
    keys_auth     TEXT    NOT NULL,
    created_at    INTEGER NOT NULL,
    PRIMARY KEY (endpoint_hash)
);
CREATE INDEX IF NOT EXISTS idx_sys_push_subscriptions_uid
    ON sys_push_subscriptions (uid);`

// testStore 打开临时 SQLite 库并套用 sys 域迁移 SQL。
func testStore(t *testing.T) *Store {
	t.Helper()
	db, err := sql.Open("sqlite3", filepath.Join(t.TempDir(), "push.db"))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	for _, p := range []string{
		"PRAGMA journal_mode=WAL",
		"PRAGMA busy_timeout=5000",
		"PRAGMA synchronous=NORMAL",
	} {
		if _, err := db.Exec(p); err != nil {
			t.Fatalf("%s: %v", p, err)
		}
	}
	if _, err := db.Exec(migrationSQL); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	return NewStore(db)
}

func subOf(endpoint string) Subscription {
	p256dh, auth := validKeys()
	return Subscription{Endpoint: endpoint, P256DH: p256dh, Auth: auth}
}

func listEndpoints(t *testing.T, st *Store) []StoredSubscription {
	t.Helper()
	rows, err := st.List(context.Background())
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	return rows
}

// T-SUB-1: Upsert 幂等 —— 同 endpoint 二次 Upsert（换 uid）覆盖旧行。
func TestUpsertIsIdempotentSameEndpointOverwritesUID(t *testing.T) {
	st := testStore(t)
	ctx := context.Background()

	if err := st.Upsert(ctx, 1, subOf("https://push.example/a")); err != nil {
		t.Fatalf("Upsert uid=1: %v", err)
	}
	if err := st.Upsert(ctx, 2, subOf("https://push.example/a")); err != nil {
		t.Fatalf("Upsert uid=2 (same endpoint): %v", err)
	}

	rows := listEndpoints(t, st)
	if len(rows) != 1 {
		t.Fatalf("rows = %d, want 1 (upsert must not duplicate)", len(rows))
	}
	if rows[0].UID != 2 {
		t.Fatalf("row uid = %d, want 2 (latest upsert wins)", rows[0].UID)
	}
}

// T-SUB-1 补充：Upsert 幂等不 bump created_at（首次注册时间保留）。
func TestUpsertKeepsCreatedAtOnConflict(t *testing.T) {
	st := testStore(t)
	ctx := context.Background()

	if err := st.Upsert(ctx, 1, subOf("https://push.example/a")); err != nil {
		t.Fatalf("Upsert: %v", err)
	}
	first := listEndpoints(t, st)[0].CreatedAt

	if err := st.Upsert(ctx, 1, subOf("https://push.example/a")); err != nil {
		t.Fatalf("Upsert again: %v", err)
	}
	rows := listEndpoints(t, st)
	if len(rows) != 1 {
		t.Fatalf("rows = %d, want 1", len(rows))
	}
	if rows[0].CreatedAt != first {
		t.Fatalf("created_at bumped on conflict: %d -> %d (want unchanged)", first, rows[0].CreatedAt)
	}
}

// T-SUB-2: Delete 删除指定 (uid, endpoint)，删不存在的行是 no-op。
func TestDeleteRemovesRowAndIsIdempotent(t *testing.T) {
	st := testStore(t)
	ctx := context.Background()

	if err := st.Upsert(ctx, 7, subOf("https://push.example/a")); err != nil {
		t.Fatalf("Upsert: %v", err)
	}
	if err := st.Delete(ctx, 7, "https://push.example/a"); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if rows := listEndpoints(t, st); len(rows) != 0 {
		t.Fatalf("rows = %d after delete, want 0", len(rows))
	}
	// 幂等：再删一次不报错。
	if err := st.Delete(ctx, 7, "https://push.example/a"); err != nil {
		t.Fatalf("Delete (absent) = %v, want nil", err)
	}
}

// T-SUB-2 补充：Delete 只命中 (uid, endpoint) 的行。
func TestDeleteScopedToUIDAndEndpoint(t *testing.T) {
	st := testStore(t)
	ctx := context.Background()

	if err := st.Upsert(ctx, 1, subOf("https://push.example/a")); err != nil {
		t.Fatalf("Upsert 1: %v", err)
	}
	if err := st.Upsert(ctx, 2, subOf("https://push.example/a")); err != nil {
		t.Fatalf("Upsert 2: %v", err)
	}
	// uid=1 删 uid=2 的 endpoint：endpoint 属于 uid=2，uid=1 的行不受影响。
	// 注意：同一 endpoint 只有一行（uid=2），uid=1 的删除按 (uid,hash) 不命中。
	if err := st.Delete(ctx, 1, "https://push.example/a"); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	rows := listEndpoints(t, st)
	if len(rows) != 1 || rows[0].UID != 2 {
		t.Fatalf("rows = %+v, want only uid=2 row", rows)
	}
}

// T-SUB-3: DeleteAll 删 uid 的全部行，不影响其他 uid。
func TestDeleteAllOnlyTouchesTargetUID(t *testing.T) {
	st := testStore(t)
	ctx := context.Background()

	for _, s := range []struct {
		uid      int64
		endpoint string
	}{{1, "https://push.example/a"}, {1, "https://push.example/b"}, {2, "https://push.example/c"}} {
		if err := st.Upsert(ctx, s.uid, subOf(s.endpoint)); err != nil {
			t.Fatalf("Upsert uid=%d: %v", s.uid, err)
		}
	}
	if err := st.DeleteAll(ctx, 1); err != nil {
		t.Fatalf("DeleteAll uid=1: %v", err)
	}
	rows := listEndpoints(t, st)
	if len(rows) != 1 {
		t.Fatalf("rows = %d, want 1 (only uid=2 survives)", len(rows))
	}
	if rows[0].UID != 2 || rows[0].Endpoint != "https://push.example/c" {
		t.Fatalf("survivor = %+v, want uid=2 endpoint=c", rows[0])
	}
	// DeleteAll 对空 uid 也是 no-op。
	if err := st.DeleteAll(ctx, 999); err != nil {
		t.Fatalf("DeleteAll (absent uid) = %v, want nil", err)
	}
}

// T-SUB-4: List/Restore 往返 —— 字段完整读回。
func TestListRoundTrip(t *testing.T) {
	st := testStore(t)
	ctx := context.Background()

	p256dh, auth := validKeys()
	if err := st.Upsert(ctx, 42, Subscription{
		Endpoint: "https://push.example/rt",
		P256DH:   p256dh,
		Auth:     auth,
	}); err != nil {
		t.Fatalf("Upsert: %v", err)
	}
	if err := st.Upsert(ctx, 43, subOf("https://push.example/rt2")); err != nil {
		t.Fatalf("Upsert 2: %v", err)
	}

	rows := listEndpoints(t, st)
	if len(rows) != 2 {
		t.Fatalf("rows = %d, want 2", len(rows))
	}
	byEndpoint := map[string]StoredSubscription{}
	for _, r := range rows {
		byEndpoint[r.Endpoint] = r
	}
	rt, ok := byEndpoint["https://push.example/rt"]
	if !ok {
		t.Fatalf("endpoint rt missing: %+v", rows)
	}
	if rt.UID != 42 || rt.P256DH != p256dh || rt.Auth != auth || rt.CreatedAt <= 0 {
		t.Fatalf("round-trip mismatch: %+v", rt)
	}
	rt2, ok := byEndpoint["https://push.example/rt2"]
	if !ok || rt2.UID != 43 {
		t.Fatalf("round-trip mismatch for rt2: %+v", rt2)
	}
}

// T-SUB-5: endpoint 换主 —— 同 endpoint 换 uid 后旧 uid 的 List 为空。
func TestEndpointReownershipLeavesOldUIDEmpty(t *testing.T) {
	st := testStore(t)
	ctx := context.Background()

	if err := st.Upsert(ctx, 1, subOf("https://push.example/a")); err != nil {
		t.Fatalf("Upsert uid=1: %v", err)
	}
	if err := st.Upsert(ctx, 2, subOf("https://push.example/a")); err != nil {
		t.Fatalf("Upsert uid=2: %v", err)
	}
	if err := st.Upsert(ctx, 2, subOf("https://push.example/b")); err != nil {
		t.Fatalf("Upsert uid=2 (b): %v", err)
	}

	rows := listEndpoints(t, st)
	if len(rows) != 2 {
		t.Fatalf("rows = %d, want 2", len(rows))
	}
	for _, r := range rows {
		if r.UID == 1 {
			t.Fatalf("old uid=1 still owns a row after re-ownership: %+v", rows)
		}
	}
}
