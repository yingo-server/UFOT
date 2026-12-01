// Package store defines the per-domain storage interfaces (docs §3.3).
//
// Rule of the house: handler 中出现 SQL 字符串即打回 — store 包外无 SQL.
// Interfaces are deliberately small and per-domain so that components like the
// archiver depend only on MsgReader + ArchiveTarget, and swapping the hot
// store implementation (or its schema) touches no other component.
//
// Ownership of the authorization red line: EVERY method here assumes the
// caller has already enforced membership/permission (dispatcher does
// cache.member.Check before anything enters the write pipeline). Store methods
// are NOT authorization boundaries and must never become ones.
package store

import "context"

// --------------------------------------------------------------- conv domain

// ConvMeta mirrors conv_conversations. CType: 1 direct, 2 group.
type ConvMeta struct {
	Cid           int64
	CType         int
	Title         string
	AvatarMediaID int64
	CreatedBy     int64
	CreatedAt     int64
}

// Member mirrors conv_members. Role: 0 member, 1 admin, 2 owner.
type Member struct {
	Cid        int64
	UID        int64
	Role       int
	JoinedAt   int64
	MutedUntil int64
}

// ConvStore is the conversation domain's storage surface.
//
// Red line: CheckMember is the primitive the dispatcher's cache is primed
// from; it answers "is uid in cid" and NOTHING more — mute/role enforcement is
// domain logic above the store. RemoveMember/SetMemberRole assume the caller
// proved actor authority (role checks live in domain/conv).
type ConvStore interface {
	// CreateConv inserts a conversation and its creator as owner member,
	// atomically. Returns the allocated cid.
	CreateConv(ctx context.Context, m *ConvMeta, creatorUID int64) (cid int64, err error)

	// AddMember inserts a membership row; idempotent (already-member is a
	// no-op success).
	AddMember(ctx context.Context, m *Member) error

	// RemoveMember deletes a membership row; removing a non-member succeeds
	// (idempotent). Removing the last owner is rejected by domain logic, not here.
	RemoveMember(ctx context.Context, cid, uid int64) error

	// CheckMember reports membership existence (and current role/mute state).
	CheckMember(ctx context.Context, cid, uid int64) (*Member, error)

	// ListMembers returns all members of cid.
	ListMembers(ctx context.Context, cid int64) ([]Member, error)

	// ConvsForUser returns every conversation uid is a member of, newest
	// activity first is NOT guaranteed — the caller sorts. It is the read
	// primitive behind "list my conversations" (930 op7): a client must be
	// able to enumerate its own conversations on a fresh device instead of
	// waiting for a membership event that may never come again.
	ConvsForUser(ctx context.Context, uid int64) ([]ConvMeta, error)

	// SetMemberRole updates one member's role. Authorization happened above.
	SetMemberRole(ctx context.Context, cid, uid int64, role int) error

	// GetConvMeta returns conversation metadata; not-found error when absent.
	GetConvMeta(ctx context.Context, cid int64) (*ConvMeta, error)

	// SingleChatBetween returns the cid of the direct (ctype=1) conversation
	// whose member set is exactly {uid1, uid2}, or ErrNotFound when none
	// exists. Read-only: it never creates anything.
	SingleChatBetween(ctx context.Context, uid1, uid2 int64) (int64, error)

	// NextSeq returns cid's next unconsumed sequence number WITHOUT reserving
	// it (peek). Range reservation belongs to MsgWriter.AllocateSeq; this
	// exists for readers/inspect tooling.
	NextSeq(ctx context.Context, cid int64) (int64, error)

	// MemberPeersOf returns the DEDUPLICATED set of other uids sharing at
	// least one conversation with uid — the recipient set for presence
	// fan-out (上线/下线广播给"该用户所有会话的成员去重集").
	MemberPeersOf(ctx context.Context, uid int64) ([]int64, error)
}
