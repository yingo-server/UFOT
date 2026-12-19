package pipe

import (
	"context"
	"errors"
	"strings"

	"github.com/yingo-server/UFOT/server/internal/data/cache"
	"github.com/yingo-server/UFOT/server/internal/data/pipe/wire"
	"github.com/yingo-server/UFOT/server/internal/data/store"
)

// msgDomain handles message writes: decode MSG_SEND payload, enforce the
// authorization red line (CheckMember BEFORE anything enters the pipeline —
// the store never re-checks), then hand the PendingMsg to the write pipeline.
type msgDomain struct {
	conv  store.ConvStore // CheckMember only
	cache *cache.Cache    // membership cache (60s TTL)
	msg   store.MsgReader // dedup fallback: read the old row on conflict
	dedup *Dedup
}

// Result of admitting (or rejecting) one message.
type msgAdmit struct {
	Pending *store.PendingMsg // non-nil when admitted into the pipeline
	Replay  *dedupResult      // non-nil when dedup replayed an old ack
	Code    uint32            // 0 ok; 403 unauthorized; 409 duplicate-no-row
	Reason  string
}

// admit runs the pre-pipeline gates for one MSG_SEND.
func (d *msgDomain) admit(ctx context.Context, cid, sender int64, p wire.MessagePayload, sentAt int64) msgAdmit {
	// 0. client_msg_id is the idempotency key. An empty key makes every
	// subsequent no-ID message from the same sender replay the FIRST ack
	// (memory LRU and the DB partial-unique index both key on ""). Reject it
	// before dedup so no message is silently dropped (round-7 P2-6).
	if strings.TrimSpace(p.ClientMsgID) == "" {
		return msgAdmit{Code: 400, Reason: "client_msg_id required"}
	}

	// 1. dedup memory hit: replay the old ack without touching the pipeline
	// (no seq burned, no DB round trip).
	if r, ok := d.dedup.Check(cid, sender, p.ClientMsgID); ok {
		return msgAdmit{Replay: &r}
	}

	// 2. authorization red line: CheckMember (cache-backed, 60s bound).
	// Failure composes a 403 result frame HERE — the message never enters
	// writech (docs: 不进管道).
	m, err := d.memberCheck(ctx, cid, sender)
	if err != nil || m == nil {
		return msgAdmit{Code: 403, Reason: "not a member of conversation"}
	}
	// Mute enforcement is domain policy above the store: muted senders are
	// rejected here (role/mute state came from the member row).
	if m.MutedUntil != 0 && m.MutedUntil > sentAt/1000 {
		return msgAdmit{Code: 403, Reason: "muted"}
	}
	// 451 BLOCK enforcement (direct chats): if the peer has blocked the
	// sender, reject the send. Groups are unaffected. Optional capability so
	// older test fakes without identity_blocks stay valid.
	if meta, err := d.conv.GetConvMeta(ctx, cid); err == nil && meta != nil && meta.CType == 1 {
		if members, err := d.conv.ListMembers(ctx, cid); err == nil {
			type blocker interface {
				IsBlocked(ctx context.Context, uid, target int64) (bool, error)
			}
			if bs, ok := d.conv.(blocker); ok {
				for _, other := range members {
					if other.UID == sender {
						continue
					}
					if blocked, err := bs.IsBlocked(ctx, other.UID, sender); err == nil && blocked {
						return msgAdmit{Code: 403, Reason: "blocked"}
					}
				}
			}
		}
	}

	// 3. admitted: payload stored verbatim (store never parses content).
	pm := &store.PendingMsg{
		Cid:         cid,
		SenderID:    sender,
		ClientMsgID: p.ClientMsgID,
		SentAt:      sentAt,
	}
	return msgAdmit{Pending: pm}
}

// memberCheck consults the cache then the store; positive results are cached
// for at most 60s (cache.MemberTTL), negatives are NOT cached (a just-added
// member must be writable immediately).
func (d *msgDomain) memberCheck(ctx context.Context, cid, uid int64) (*store.Member, error) {
	k := cache.MemberKey{Cid: cid, UID: uid}
	if v, ok := d.cache.Member(k); ok {
		if m, is := v.(*store.Member); is {
			return m, nil
		}
	}
	m, err := d.conv.CheckMember(ctx, cid, uid)
	if err != nil {
		return nil, err
	}
	d.cache.PutMember(k, m)
	return m, nil
}

// lookupOldRow resolves the existing row for a durable-layer duplicate
// (dedup fallback when the memory LRU missed). The store's UNIQUE index is
// the authority; this lookup must return THE row that owns the key.
//
// Two paths:
//   - store.DedupLookup (sqlite): exact index seek on
//     (cid, sender_id, client_msg_id) — O(log n), cannot mismatch;
//   - plain MsgReader (fakes/other stores): keyset scan of the recent window
//     filtered on BOTH sender AND client_msg_id. Filtering on sender alone
//     would replay the ack of an unrelated later message — that was the bug
//     this fallback used to have.
func (d *msgDomain) lookupOldRow(ctx context.Context, cid, sender int64, clientMsgID string) (*store.HotMsg, error) {
	if l, ok := d.msg.(store.DedupLookup); ok {
		return l.FindByClientMsgID(ctx, cid, sender, clientMsgID)
	}
	rows, err := d.msg.ReadHot(ctx, cid, 0, 500, false)
	if err != nil {
		return nil, err
	}
	for i := range rows {
		if rows[i].SenderID == sender && rows[i].ClientMsgID == clientMsgID {
			return &rows[i], nil
		}
	}
	// The unique constraint fired but the row is outside the scanned window
	// (a very long-lived retry): report "unknown" and let the caller answer a
	// generic 409 rather than replay a guessed ack.
	return nil, store.ErrNotFound
}

// resolveConflict translates a flusher-observed store.ErrDuplicate into a
// replayed ack (or a bare 409 when the row cannot be located).
func (d *msgDomain) resolveConflict(ctx context.Context, m store.PendingMsg) msgAdmit {
	row, err := d.lookupOldRow(ctx, m.Cid, m.SenderID, m.ClientMsgID)
	if err != nil {
		return msgAdmit{Code: 409, Reason: "duplicate client_msg_id"}
	}
	r, ok := d.dedup.TranslateConflict(m.Cid, m.SenderID, m.ClientMsgID, row)
	if !ok {
		return msgAdmit{Code: 409, Reason: "duplicate client_msg_id"}
	}
	return msgAdmit{Replay: &r}
}

var errNotMember = errors.New("not a member")
