// hub.go —— MailboxHub：per-uid 单写者 + 去重 LRU + head 跟踪（v3-bus-design §2）。
//
// 规则：
//   - 每 uid 恰好一个单写者（per-uid mutex），mailbox_seq 分配与追加同锁完成（§2.2）；
//   - 去重：delivery_key = hash(uid, kind, msg_id|seq) 的 LRU（4096/uid），
//     fanout 重试/bridge 重投不产生重复条目；
//   - flag v3_bus_enabled=false 时 Offer 为 no-op（§6 灰度中间态，旧路径唯一投递路径）；
//   - 内存只驻留 head 差量，SQLite 是权威态（§8）。
package mailbox

import (
	"container/list"
	"context"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"sync"

	"github.com/yingo-server/UFOT/server/internal/pkg/featureflags"
	"github.com/yingo-server/UFOT/server/internal/pkg/hashx"
)

// Envelope 是 hub 收到的下行帧的抽象形态。hub 层不解释 proto——只需要
// 去重键的三要素（§2.2：hash(uid, kind, msg_id|seq)）与序列化字节。
type Envelope struct {
	Kind  int    // 102/103/104/105/14/20x/…（kinds.go 号段）
	MsgID int64  // 消息帧的 msg_id；非消息帧填 0
	Seq   int64  // 消息帧的 conv seq；非消息帧填 0（msg_id|seq 二选一有效）
	Blob  []byte // proto 编码后的原始帧
}

// DedupKey 计算 delivery_key（FNV-1a 64，与 featureflags 灰度分桶同族散列）。
// 字节序：小端（历史实现，hashx 迁移后逐位一致，见 TestDedupKeyValueLock）。
func (e Envelope) DedupKey(uid int64) uint64 {
	if e.MsgID == 0 && e.Seq == 0 {
		// 非消息帧没有 msg_id/seq 身份：用 payload 字节参与去重，否则同 uid
		// 同 kind 的第二个事件必撞同一个 key 被静默丢弃。
		return hashx.Fnv64a(hashx.LittleEndian, uint64(uid), uint32(e.Kind), e.Blob)
	}
	return hashx.Fnv64a(hashx.LittleEndian,
		uint64(uid), uint32(e.Kind), uint64(e.MsgID), uint64(e.Seq))
}

// dedupLRU 是真正的 LRU 去重集合（容量 4096/uid，§2.2）。O(1) 命中/淘汰，
// 无锁——每个实例由该 uid 的单写者独占访问。用 container/list 维护访问序：
// 命中即移到表头，满时从表尾淘汰最久未用的 key（而非整批淘汰早期一半），
// 保证刚用过的 key 不会因一次突发流量被误淘汰。
type dedupLRU struct {
	cap  int
	list *list.List               // front = 最近使用；back = 最久未用
	idx  map[uint64]*list.Element // key -> list element（O(1) 命中/移动）
}

func newDedupLRU(capacity int) *dedupLRU {
	if capacity <= 0 {
		capacity = 4096
	}
	return &dedupLRU{cap: capacity, list: list.New(), idx: make(map[uint64]*list.Element, capacity)}
}

// Seen 返回 key 是否已存在（不存在则登记）。命中会把 key 移到表头（刷新
// recency）；满时只淘汰表尾一个 key，避免批量淘汰误伤热点 key。
func (l *dedupLRU) Seen(key uint64) bool {
	if el, ok := l.idx[key]; ok {
		l.list.MoveToFront(el)
		return true
	}
	if len(l.idx) >= l.cap {
		tail := l.list.Back()
		if tail != nil {
			delete(l.idx, tail.Value.(uint64))
			l.list.Remove(tail)
		}
	}
	l.idx[key] = l.list.PushFront(key)
	return false
}

// Forget 撤销一次登记，仅在底层写入失败时调用：去重键必须在持久化
// 成功后才视为"已投递"，否则一次瞬时的 SQLite busy 会让该帧永远丢掉
// （v3 灰度 uid 旧直投被抑制，mailbox 是唯一投递路径）。
func (l *dedupLRU) Forget(key uint64) {
	if el, ok := l.idx[key]; ok {
		delete(l.idx, key)
		l.list.Remove(el)
	}
}

// userMailbox 是单写者状态机（同一 uid 的全部访问持 mu）。
type userMailbox struct {
	mu     sync.Mutex
	head   int64 // 本 uid 已分配的最大 mailbox_seq（内存视图，重启由 Store.Head 恢复）
	cursor int64 // 生效游标（max(105 累计, 15.cursor)，重启由 mailbox_cursors 恢复）
	dedup  *dedupLRU
}

// HubConfig 是 hub 的机制参数（数值属策略，由组装层从 flag/policy 注入）。
type HubConfig struct {
	DedupCapacityPerUID int // 去重 LRU 容量，规范值 4096（§2.2）
}

// MailboxHub 是 v3 总线的投递真相源入口（§1.1）。
type MailboxHub struct {
	store   *Store
	flagsFn func() map[string]any // flag 快照读取器（911 热重载语义由上游保证）
	cfg     HubConfig

	mu    sync.Mutex // 保护 users map 本身（注册/摘除），不参与写入路径
	users map[int64]*userMailbox
}

// NewHub 构造 hub。flagsFn 允许 nil（视为全关——安全中间态）。
func NewHub(store *Store, flagsFn func() map[string]any, cfg HubConfig) *MailboxHub {
	if cfg.DedupCapacityPerUID <= 0 {
		cfg.DedupCapacityPerUID = 4096
	}
	return &MailboxHub{
		store:   store,
		flagsFn: flagsFn,
		cfg:     cfg,
		users:   make(map[int64]*userMailbox),
	}
}

// enabled 读当前灰度快照（§6：v3_bus_enabled 总开关）。
func (h *MailboxHub) enabled() bool {
	if h.flagsFn == nil {
		return false
	}
	return featureflags.BoolMap(h.flagsFn(), featureflags.KeyV3BusEnabled)
}

func (h *MailboxHub) user(uid int64) *userMailbox {
	h.mu.Lock()
	defer h.mu.Unlock()
	if u, ok := h.users[uid]; ok {
		return u
	}
	u := &userMailbox{dedup: newDedupLRU(h.cfg.DedupCapacityPerUID)}
	h.users[uid] = u
	return u
}

// Offer 追加一条下行帧到 uid 的 mailbox（§2.2 写入路径）。
// 返回分配的 mailbox_seq；去重命中时返回 (0, nil)——不重复追加。
// flag 关闭时返回 (0, nil)（no-op，旧路径直投）。
func (h *MailboxHub) Offer(ctx context.Context, uid int64, env Envelope) (int64, error) {
	if !h.enabled() {
		return 0, nil
	}
	u := h.user(uid)
	u.mu.Lock()
	defer u.mu.Unlock()
	key := env.DedupKey(uid)
	if u.dedup.Seen(key) {
		return 0, nil
	}
	seq, err := h.store.Append(ctx, uid, dedupKeyString(key), env.Blob)
	if err != nil {
		u.dedup.Forget(key) // 写入失败 → 撤销登记，后续重试仍有机会投递
		return 0, err
	}
	u.head = seq // 序号分配与追加在同一把锁内（§2.2 铁律）
	return seq, nil
}

// Head 返回 uid 当前内存视图的 head（分配过即单调；进程内不回退）。
func (h *MailboxHub) Head(uid int64) int64 {
	u := h.user(uid)
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.head
}

// Cursor 返回 uid 的生效游标（内存视图）。
func (h *MailboxHub) Cursor(uid int64) int64 {
	u := h.user(uid)
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.cursor
}

// Ack 累积推进游标（kind 15，§4.2）：游标单调前进（后退的 ACK 幂等忽略），
// 持久化交给 Store.MarkAcked（105/15 双源取大，崩溃可恢复）。
func (h *MailboxHub) Ack(ctx context.Context, uid, cursor int64) error {
	u := h.user(uid)
	u.mu.Lock()
	if cursor <= u.cursor {
		u.mu.Unlock()
		return nil // 幂等：乱序/重复 ACK 无害
	}
	// 先落盘再推进内存视图：持久化失败时内存 cursor 不得超前，
	// 否则 Pump 会跳过未确认条目（消息丢失且无任何错误可见）。
	if err := h.store.MarkAcked(ctx, uid, cursor); err != nil {
		u.mu.Unlock()
		return fmt.Errorf("mailbox: ack uid=%d cursor=%d: %w", uid, cursor, err)
	}
	u.cursor = cursor
	u.mu.Unlock()
	return nil
}

// Restore 从持久层重建某 uid 的 head/cursor 下界（重启路径，S-5：cursor 不回退）。
// 已知活跃 uid 的内存视图若更大则以内存为准（进程内单调）。
func (h *MailboxHub) Restore(ctx context.Context, uid int64) error {
	head, err := h.store.Head(ctx, uid)
	if err != nil {
		return err
	}
	cur, err := h.store.Cursor(ctx, uid)
	if err != nil {
		return err
	}
	u := h.user(uid)
	u.mu.Lock()
	defer u.mu.Unlock()
	if head > u.head {
		u.head = head
	}
	if cur > u.cursor {
		u.cursor = cur
	}
	return nil
}

// Stats 导出运行时指标快照（§5.5 Bus.BackpressureDepth 的后续接线点；P2 先供观测）。
type Stats struct {
	Users   int   // 活跃单写者数（近似 = 活跃 uid 数）
	Heads   int64 // 全部 uid head 之和（观测用，非精确总量）
	Cursors int64 // 全部 uid cursor 之和
}

func (h *MailboxHub) Stats() Stats {
	h.mu.Lock()
	// 先在 hub.mu 下复制 users 切片，再释放 hub.mu 后逐个取 user.mu：
	// 否则 Stats 持 hub.mu → user.mu，而 Offer 只持 user.mu（不持 hub.mu），
	// 两条路径的锁嵌套顺序不一致，理论上有死锁风险。
	users := make([]*userMailbox, 0, len(h.users))
	for _, u := range h.users {
		users = append(users, u)
	}
	h.mu.Unlock()
	st := Stats{Users: len(users)}
	for _, u := range users {
		u.mu.Lock()
		st.Heads += u.head
		st.Cursors += u.cursor
		u.mu.Unlock()
	}
	return st
}

// dedupKeyString 把 uint64 delivery_key 定长编码为 16 字符 hex 文本（TEXT 列）。
// hex 只含 ASCII 可打印字符，不含 \x00 等控制字节，规避 SQLite TEXT 对二进制
// 字符串的未定义行为；定长便于日志比对，未来恢复扫描可直接 HexDecode 回去。
func dedupKeyString(k uint64) string {
	var buf [8]byte
	binary.LittleEndian.PutUint64(buf[:], k)
	return hex.EncodeToString(buf[:])
}
