// service_store_test.go —— pushsvc 服务层 × 落库集成用例（批次 17 补齐）：
//
//	T-SVC-1 Add 后 Subscriptions 非空（内存 + 落库一致）；
//	T-SVC-2 Unsubscribe 删干净（内存与 DB 行都移除）；
//	T-SVC-3 Clear/DeleteAll 后 Restore 可恢复（List 往返经服务层）；
//	T-SVC-4 VAPIDConfigured：NoopSender=false / WebPushSender=true。
package pushsvc

import (
	"context"
	"testing"

	"github.com/yingo-server/UFOT/server/internal/pkg/log"
)

// newStoredService 构造带真 SQLite store 的服务（订阅落库链路）。
func newStoredService(t *testing.T, sender Sender) *Service {
	t.Helper()
	return newStoredServiceWithStore(t, sender, testStore(t))
}

// newStoredServiceWithStore 允许测试注入已有 store（模拟"重启后共享同一 DB"）。
func newStoredServiceWithStore(t *testing.T, sender Sender, st *Store) *Service {
	t.Helper()
	s, err := New(Deps{
		Verifier: &mapVerifier{tokens: map[string]int64{testToken: 42}},
		Sender:   sender,
		Logger:   log.For("pushsvc-test"),
		Store:    st,
	})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	return s
}

// T-SVC-1: 订阅后内存索引非空，且 DB 里有对应行。
func TestAddPersistsAndSubscriptionsNonEmpty(t *testing.T) {
	s := newStoredService(t, &fakeSender{})
	if err := s.Add(context.Background(), 42, subOf("https://push.example/a")); err != nil {
		t.Fatalf("Add: %v", err)
	}
	subs := s.Subscriptions(42)
	if len(subs) != 1 || subs[0].Endpoint != "https://push.example/a" {
		t.Fatalf("Subscriptions(42) = %+v, want one endpoint=a", subs)
	}
	rows, err := s.store.List(context.Background())
	if err != nil {
		t.Fatalf("store List: %v", err)
	}
	if len(rows) != 1 || rows[0].UID != 42 {
		t.Fatalf("stored rows = %+v, want one uid=42 row", rows)
	}
}

// T-SVC-2: Unsubscribe 删干净 —— 内存与 DB 行都移除；再删是 no-op。
func TestUnsubscribeRemovesEverything(t *testing.T) {
	s := newStoredService(t, &fakeSender{})
	ctx := context.Background()
	if err := s.Add(ctx, 42, subOf("https://push.example/a")); err != nil {
		t.Fatalf("Add: %v", err)
	}
	if err := s.Unsubscribe(ctx, 42, "https://push.example/a"); err != nil {
		t.Fatalf("Unsubscribe: %v", err)
	}
	if got := s.Subscriptions(42); len(got) != 0 {
		t.Fatalf("in-memory subs = %+v, want empty", got)
	}
	rows, err := s.store.List(ctx)
	if err != nil {
		t.Fatalf("store List: %v", err)
	}
	if len(rows) != 0 {
		t.Fatalf("DB rows = %+v, want empty", rows)
	}
	// 幂等：再删一次成功。
	if err := s.Unsubscribe(ctx, 42, "https://push.example/a"); err != nil {
		t.Fatalf("Unsubscribe (absent) = %v, want nil", err)
	}
}

// T-SVC-2b: Clear（DeleteAll 路径）删干净后 Restore 恢复不出旧订阅。
func TestClearRemovesPersistedRowsAndRestoreIsClean(t *testing.T) {
	s := newStoredService(t, &fakeSender{})
	ctx := context.Background()
	if err := s.Add(ctx, 42, subOf("https://push.example/a")); err != nil {
		t.Fatalf("Add: %v", err)
	}
	s.Clear(42)
	if got := s.Subscriptions(42); len(got) != 0 {
		t.Fatalf("subs after Clear = %+v, want empty", got)
	}

	fresh := newStoredServiceWithStore(t, &fakeSender{}, s.store.(*Store))
	if err := fresh.Restore(ctx); err != nil {
		t.Fatalf("Restore: %v", err)
	}
	if got := fresh.Subscriptions(42); len(got) != 0 {
		t.Fatalf("restored subs after Clear = %+v, want empty", got)
	}
}

// T-SVC-3: 落库 → 新实例 Restore 往返（B-14 主线）。
func TestRestoreReloadsPersistedSubscriptions(t *testing.T) {
	s := newStoredService(t, &fakeSender{})
	if err := s.Add(context.Background(), 42, subOf("https://push.example/a")); err != nil {
		t.Fatalf("Add: %v", err)
	}
	fresh := newStoredServiceWithStore(t, &fakeSender{}, s.store.(*Store))
	if err := fresh.Restore(context.Background()); err != nil {
		t.Fatalf("Restore: %v", err)
	}
	got := fresh.Subscriptions(42)
	if len(got) != 1 || got[0].Endpoint != "https://push.example/a" || got[0].P256DH == "" {
		t.Fatalf("restored = %+v, want endpoint=a with keys", got)
	}
}

// T-SVC-4: VAPIDConfigured —— NoopSender 报告 false，真实 sender 报告 true。
func TestVAPIDConfiguredNoopSenderIsFalse(t *testing.T) {
	s := newStoredService(t, NewNoopSender(log.For("pushsvc-test")))
	if s.VAPIDConfigured() {
		t.Fatal("VAPIDConfigured = true with NoopSender, want false")
	}
}

func TestVAPIDConfiguredWebPushSenderIsTrue(t *testing.T) {
	sender, err := NewWebPushSender(WebPushConfig{PrivateKey: testVAPIDKey(t), Subject: "mailto:test@example.com"})
	if err != nil {
		t.Fatalf("NewWebPushSender: %v", err)
	}
	s := newStoredService(t, sender)
	if !s.VAPIDConfigured() {
		t.Fatal("VAPIDConfigured = false with WebPushSender, want true")
	}
}
