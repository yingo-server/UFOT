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

// -------------------------------------------------------------- media domain

// Media mirrors media_media. Status: 0 scanning, 1 usable, 2 violation.
type Media struct {
	MediaID    string // base64url, >= 22 chars
	UID        int64
	MType      int
	Name       string
	Size       int64
	Mime       string
	Width      int
	Height     int
	DurationMS int64
	Status     int
	SHA256     string
	CreatedAt  int64
	RefCount   int64
	// ThumbData is a tiny inline thumbnail: a base64 data-URI or bare base64
	// (≤8KB accepted). Waveform is a JSON array of 0-100 ints (≤32 elements)
	// used to render the audio scrubber without a second round-trip. Both are
	// metadata only — the media bytes themselves still live on disk.
	//
	// NEW (0003): ThumbData is LEGACY — new uploads keep the thumbnail in a
	// FILE (media_dir/thumbs/.../<sha>.thumb) and ThumbPath carries its path
	// (tens of bytes instead of ~10.7KB of TEXT per row). ThumbData is still
	// populated by readers as a FALLBACK for existing rows whose file was
	// never written; writers must write the file and set ThumbPath = "".
	ThumbData string
	// ThumbPath is the on-disk thumbnail path (relative to media_dir) when the
	// thumbnail is stored as a file. Empty for legacy rows.
	ThumbPath string
	Waveform  string
}

// MediaStore is the media domain's storage surface.
//
// Red line: callers must treat Status!=1 media as unusable; serving a file
// whose scan is pending or failed is a review-level violation. RefCount
// changes and file lifecycle (GC of zero-ref media) are separate mechanisms.
type MediaStore interface {
	// Insert registers a new media record (status 0 by convention).
	Insert(ctx context.Context, m *Media) error

	// Get fetches one media record; not-found error when absent.
	Get(ctx context.Context, mediaID string) (*Media, error)

	// GetMediaBatch fetches all requested media rows in ONE store round trip.
	// Missing ids are omitted; the returned map may be nil when none matched.
	// Implementations chunk to respect the driver's bind-parameter ceiling.
	GetMediaBatch(ctx context.Context, ids []string) (map[string]*Media, error)

	// UpdateStatus transitions scan state (0->1 usable, ->2 violation).
	UpdateStatus(ctx context.Context, mediaID string, status int) error

	// IncRefCount adjusts the reference count by delta (may be negative).
	IncRefCount(ctx context.Context, mediaID string, delta int64) error

	// AddRef is shorthand for IncRefCount(+1) after a message referencing the
	// media commits; implementations may assert existence.
	AddRef(ctx context.Context, mediaID string) error
}

// MediaQuota is the quota accounting surface (SUM(size) over media_media).
// The LIMITS themselves are policy/config (mediasvc), never store logic.
type MediaQuota interface {
	// UsageOf returns the total stored bytes owned by uid.
	UsageOf(ctx context.Context, uid int64) (int64, error)

	// TotalUsage returns the total stored bytes across all users.
	TotalUsage(ctx context.Context) (int64, error)
}
