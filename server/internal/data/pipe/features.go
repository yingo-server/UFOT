package pipe

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/yingo-server/UFOT/server/internal/data/cache"
	"github.com/yingo-server/UFOT/server/internal/data/pipe/wire"
	"github.com/yingo-server/UFOT/server/internal/data/store"
	"github.com/yingo-server/UFOT/server/internal/proto/kinds"
)

// features.go implements the protocol's formerly-reserved user kinds:
// 7 RESUME_RESULT, 9 SYNC_RESULT (via onSyncRequest), 110 MSG_SYNC,
// 111 MSG_SEARCH, 450 PROFILE_UPDATE, 451 BLOCK, 452 UNBLOCK.
// Conversation kinds (213 ROLE_SET / 220 MUTE / 221 PIN / 231 DRAFT) are
// translated by chatd into 930 CONV_DATA ops and handled in conv.go.

// blockStore is the optional storage extension for BLOCK/UNBLOCK (451/452).
type blockStore interface {
	BlockUser(ctx context.Context, uid, target int64) error
	UnblockUser(ctx context.Context, uid, target int64) error
}

// onResume handles kind 6 RESUME: answer 7 RESUME_RESULT with the
// conversation's committed high-water mark so the client knows whether it is
// missing anything.
func (p *Pipe) onResume(ctx context.Context, req Req) {
	var r wire.Resume
	if len(req.Payload) > 0 {
		if err := wire.Unmarshal(req.Payload, &r); err != nil {
			p.reply(buildErrEnv(req, 400, "bad payload"))
			return
		}
	}
	cid := int64(r.ConvID)
	if cid == 0 {
		cid = int64(req.ConvID)
	}
	uid := int64(req.UserID)
	if uid <= 0 {
		p.reply(buildErrEnv(req, 401, "unauthenticated"))
		return
	}
	result := wire.ResumeResult{ConvID: uint64(cid), FromSeq: r.LastSeq, Complete: true}
	if cid > 0 {
		if _, err := p.msg.memberCheck(ctx, cid, uid); err != nil {
			p.reply(buildErrEnv(req, 403, "not a member"))
			return
		}
		serverSeq := p.conv.lastSeqFor(ctx, cid)
		result.ServerSeq = serverSeq
		result.Complete = r.LastSeq >= serverSeq
	}
	pl, _ := wire.Marshal(result)
	p.reply(&env{Kind: uint32(kinds.KindResumeResult), UserID: req.UserID, RequestID: req.RequestID, Payload: pl})
}

// onMsgSearch handles 111 MSG_SEARCH: membership-checked substring search over
// the conversation's recent messages. The hot store keeps content as an opaque
// BLOB (E2EE-forward), so this scans the newest pages and decodes the JSON
// envelope text field in memory; bounded to maxSearchScan messages (2000) and
// capped results (limit <= 100).
func (p *Pipe) onMsgSearch(ctx context.Context, req Req) {
	raw := req.Payload
	var r struct {
		ConvID      uint64 `json:"convId"`
		ConvIDSnake uint64 `json:"conv_id"`
		Query       string `json:"query"`
		Limit       uint32 `json:"limit"`
		EnvelopeCid uint64 `json:"-"`
	}
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &r); err != nil {
			p.reply(buildErrEnv(req, 400, "bad payload"))
			return
		}
	}
	cid := int64(r.ConvID)
	if cid == 0 {
		cid = int64(r.ConvIDSnake)
	}
	if cid == 0 {
		cid = int64(req.ConvID)
	}
	if cid == 0 {
		p.reply(buildErrEnv(req, 400, "missing conv"))
		return
	}
	uid := int64(req.UserID)
	if _, err := p.msg.memberCheck(ctx, cid, uid); err != nil {
		p.reply(buildErrEnv(req, 403, "not a member"))
		return
	}
	query := strings.ToLower(strings.TrimSpace(r.Query))
	if query == "" {
		p.reply(buildErrEnv(req, 400, "empty query"))
		return
	}
	limit := int(r.Limit)
	if limit <= 0 {
		limit = 30
	}
	if limit > 100 {
		limit = 100
	}

	const pageSize = 200
	const maxScan = 2000
	result := wire.MsgSearchResult{}
	scanned := 0
	before := int64(0)
	needsMore := false
	for scanned < maxScan {
		rows, err := p.hot.ReadHot(ctx, cid, before, pageSize, false)
		if err != nil {
			p.reply(buildErrEnv(req, 500, "search failed"))
			return
		}
		if len(rows) == 0 {
			break
		}
		for _, row := range rows {
			scanned++
			before = row.Seq
			if row.Recalled != 0 {
				continue
			}
			var content wire.MessagePayload
			if err := json.Unmarshal(row.Content, &content); err != nil {
				continue
			}
			if strings.Contains(strings.ToLower(content.Text), query) {
				if len(result.Items) >= limit {
					needsMore = true
					break
				}
				text := content.Text
				if utf8.RuneCountInString(text) > 200 {
					text = string([]rune(text)[:200]) + "…"
				}
				result.Items = append(result.Items, wire.MsgSearchHit{
					MsgID: uint64(row.MsgID), Seq: uint64(row.Seq),
					SenderID: uint64(row.SenderID), SentAt: row.SentAt * 1000, Text: text,
				})
			}
		}
		if needsMore || len(rows) < pageSize {
			break
		}
	}
	result.HasMore = needsMore
	pl, _ := wire.Marshal(result)
	p.reply(&env{Kind: uint32(kinds.KindMsgSearch), UserID: req.UserID, RequestID: req.RequestID, Payload: pl})
}

// onProfileUpdate handles 450 PROFILE_UPDATE safely: only whitelisted fields
// are patched onto the actor's stored profile (the 940 op1 trusted lane must
// never be reachable directly from a client).
func (p *Pipe) onProfileUpdate(ctx context.Context, req Req) {
	uid := int64(req.UserID)
	if uid <= 0 {
		p.reply(buildErrEnv(req, 401, "unauthenticated"))
		return
	}
	// 指针区分「字段缺省」（保持原值）与「显式清空」（displayName=""）。
	var raw struct {
		DisplayName      *string `json:"displayName"`
		DisplayNameSnake *string `json:"display_name"`
		AvatarMediaID    *string `json:"avatarMediaId"`
		AvatarSnake      *string `json:"avatar_media_id"`
		Bio              *string `json:"bio"`
	}
	if err := json.Unmarshal(req.Payload, &raw); err != nil {
		p.reply(buildErrEnv(req, 400, "bad payload"))
		return
	}
	u, err := p.hot.GetUser(ctx, uid)
	if err != nil || u == nil {
		p.reply(buildErrEnv(req, 404, "user not found"))
		return
	}
	namePtr := raw.DisplayName
	if namePtr == nil {
		namePtr = raw.DisplayNameSnake
	}
	if namePtr != nil {
		name := strings.TrimSpace(*namePtr)
		if utf8.RuneCountInString(name) > 32 {
			p.reply(buildErrEnv(req, 400, "display name too long"))
			return
		}
		u.DisplayName = name
	}
	// AvatarMediaID is an int64 column in the store; the proto carries a
	// string. Parse decimal ids only with bounds (strconv, no hand-rolled
	// overflow) — invalid values are ignored rather than corrupting the row.
	avatar := raw.AvatarMediaID
	if avatar == nil {
		avatar = raw.AvatarSnake
	}
	if avatar != nil && strings.TrimSpace(*avatar) != "" {
		n, aerr := strconv.ParseInt(strings.TrimSpace(*avatar), 10, 64)
		if aerr == nil && n >= 0 {
			u.AvatarMediaID = n
		}
	}
	// Bio 当前没有对应存储列（proto 预留）；显式忽略，不再静默丢失或冲掉其它字段。
	if err := p.hot.UpsertUser(ctx, u); err != nil {
		p.reply(buildErrEnv(req, 500, "update failed"))
		return
	}
	if p.cache != nil {
		p.cache.InvalidateUser(cache.UserKey(uid))
	}
	pl, _ := wire.Marshal(wire.DataResult{Op: 6, Ok: true, RequestID: req.RequestID})
	p.reply(buildResultEnv(req, uint32(kinds.KindIdentityResult), pl))
}

// onBlock handles 451 BLOCK / 452 UNBLOCK: record the directed block edge for
// the authenticated actor. Reply is 941 IDENTITY_RESULT (request_id paired).
func (p *Pipe) onBlock(ctx context.Context, req Req) {
	uid := int64(req.UserID)
	if uid <= 0 {
		p.reply(buildErrEnv(req, 401, "unauthenticated"))
		return
	}
	var raw struct {
		UserID      uint64 `json:"userId"`
		UserIDSnake uint64 `json:"user_id"`
	}
	if err := json.Unmarshal(req.Payload, &raw); err != nil {
		p.reply(buildErrEnv(req, 400, "bad payload"))
		return
	}
	target := int64(raw.UserID)
	if target == 0 {
		target = int64(raw.UserIDSnake)
	}
	if target <= 0 || target == uid {
		p.reply(buildErrEnv(req, 400, "invalid target"))
		return
	}
	if _, err := p.hot.GetUser(ctx, target); err != nil {
		p.reply(buildErrEnv(req, 404, "user not found"))
		return
	}
	st, ok := p.hot.(blockStore)
	if !ok {
		p.reply(buildErrEnv(req, 501, "block unsupported"))
		return
	}
	var err error
	op := uint32(kinds.KindBlock)
	if req.Kind == uint32(kinds.KindUnblock) {
		op = uint32(kinds.KindUnblock)
		err = st.UnblockUser(ctx, uid, target)
	} else {
		err = st.BlockUser(ctx, uid, target)
	}
	if err != nil {
		p.reply(buildErrEnv(req, 500, "block failed"))
		return
	}
	pl, _ := wire.Marshal(wire.DataResult{Op: op, Ok: true, RequestID: req.RequestID})
	p.reply(buildResultEnv(req, uint32(kinds.KindIdentityResult), pl))
}

// store import kept for doc references in signatures.
var _ = store.ErrNotFound

// onBlockList answers 940 op6: the authenticated user's blocked uid list.
func (p *Pipe) onBlockList(ctx context.Context, req Req, uid uint64, requestID string) {
	if uid <= 0 {
		p.reply(buildErrEnv(req, 401, "unauthenticated"))
		return
	}
	type lister interface {
		ListBlocked(ctx context.Context, uid int64) ([]int64, error)
	}
	body := []byte(`{"items":[]}`)
	if ls, ok := p.hot.(lister); ok {
		if ids, err := ls.ListBlocked(ctx, int64(uid)); err == nil {
			if b, merr := json.Marshal(struct {
				Items []int64 `json:"items"`
			}{Items: ids}); merr == nil {
				body = b
			}
		}
	}
	pl, _ := wire.Marshal(wire.DataResult{Op: 6, Ok: true, Body: body, RequestID: requestID})
	p.reply(buildResultEnv(req, uint32(kinds.KindIdentityResult), pl))
}

// ----------------------------------------------------------------- presign (300-304)

// presignStore is the media presign storage extension (*sqlite.DB satisfies).
type presignStore interface {
	CreatePresign(ctx context.Context, mediaID string, uid int64, mime string, maxSize, now, expiresAt int64) error
	GetPresign(ctx context.Context, mediaID string) (uid int64, mime string, maxSize, expiresAt int64, used int, err error)
	MarkPresignUsed(ctx context.Context, mediaID string) error
	DeletePresign(ctx context.Context, mediaID string, uid int64) error
}

func newPresignID() (string, error) {
	buf := make([]byte, 18) // 24 base64url chars (validMediaID wants >=22)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

func presignCapForMime(mime string) int64 {
	m := strings.ToLower(strings.TrimSpace(mime))
	switch {
	case strings.HasPrefix(m, "image/"):
		return 8 << 20
	case strings.HasPrefix(m, "audio/"):
		return 2 << 20
	default:
		return 20 << 20
	}
}

// onMediaPresign handles 300 MEDIA_PRESIGN_REQUEST → 301 MEDIA_PRESIGN_RESULT.
// The reservation lives in media_presigns; the client then POSTs multipart to
// the returned upload_url (?presign_id=...) and mediasvc validates/consumes it.
func (p *Pipe) onMediaPresign(ctx context.Context, req Req) {
	uid := int64(req.UserID)
	if uid <= 0 {
		p.reply(buildErrEnv(req, 401, "unauthenticated"))
		return
	}
	var raw struct {
		Mime      string `json:"mime"`
		MimeSnake string `json:"mime_type"`
		Size      int64  `json:"size"`
		Name      string `json:"name"`
	}
	if err := json.Unmarshal(req.Payload, &raw); err != nil {
		p.reply(buildErrEnv(req, 400, "bad payload"))
		return
	}
	mime := strings.ToLower(strings.TrimSpace(raw.Mime))
	if mime == "" {
		mime = strings.ToLower(strings.TrimSpace(raw.MimeSnake))
	}
	if mime == "" || raw.Size <= 0 {
		p.reply(buildErrEnv(req, 400, "mime and size required"))
		return
	}
	cap := presignCapForMime(mime)
	if raw.Size > cap {
		p.reply(buildErrEnv(req, 413, "file too large"))
		return
	}
	st, ok := p.hot.(presignStore)
	if !ok {
		p.reply(buildErrEnv(req, 501, "presign unsupported"))
		return
	}
	mediaID, err := newPresignID()
	if err != nil {
		p.reply(buildErrEnv(req, 500, "id gen failed"))
		return
	}
	now := time.Now().Unix()
	expiresAt := now + 600
	if err := st.CreatePresign(ctx, mediaID, uid, mime, cap, now, expiresAt); err != nil {
		p.reply(buildErrEnv(req, 500, "presign failed"))
		return
	}
	res := wire.MediaPresignResult{
		MediaID:   mediaID,
		Method:    "POST",
		UploadURL: "/api/media/upload?presign_id=" + url.QueryEscape(mediaID),
		Headers:   map[string]string{},
		ExpiresAt: expiresAt,
	}
	pl, _ := wire.Marshal(res)
	p.reply(&env{Kind: uint32(kinds.KindMediaPresignResult), UserID: req.UserID,
		RequestID: req.RequestID, Payload: pl})
}

// onMediaReady handles 302 MEDIA_READY {mediaId}: confirms the uploaded media
// exists and belongs to the actor; replies 931 DataResult (request_id paired).
func (p *Pipe) onMediaReady(ctx context.Context, req Req) {
	uid := int64(req.UserID)
	if uid <= 0 {
		p.reply(buildErrEnv(req, 401, "unauthenticated"))
		return
	}
	var ref wire.MediaRef
	if err := json.Unmarshal(req.Payload, &ref); err != nil || ref.MediaID == "" {
		// accept snake media_id too
		var raw struct {
			MediaIDSnake string `json:"media_id"`
		}
		_ = json.Unmarshal(req.Payload, &raw)
		ref.MediaID = raw.MediaIDSnake
	}
	if ref.MediaID == "" {
		p.reply(buildErrEnv(req, 400, "media_id required"))
		return
	}
	m, err := p.hot.Get(ctx, ref.MediaID)
	if err != nil || m == nil || m.UID != uid {
		p.reply(buildErrEnv(req, 404, "media not found"))
		return
	}
	pl, _ := wire.Marshal(wire.DataResult{Op: 302, Ok: true, RequestID: req.RequestID})
	p.reply(buildResultEnv(req, uint32(kinds.KindConvDataResult), pl))
}

// onMediaExpire handles 303 MEDIA_EXPIRE {mediaId}: drops the actor's pending
// reservation (owner-scoped); replies 931.
func (p *Pipe) onMediaExpire(ctx context.Context, req Req) {
	uid := int64(req.UserID)
	if uid <= 0 {
		p.reply(buildErrEnv(req, 401, "unauthenticated"))
		return
	}
	var ref wire.MediaRef
	if err := json.Unmarshal(req.Payload, &ref); err != nil || ref.MediaID == "" {
		var raw struct {
			MediaIDSnake string `json:"media_id"`
		}
		_ = json.Unmarshal(req.Payload, &raw)
		ref.MediaID = raw.MediaIDSnake
	}
	if ref.MediaID == "" {
		p.reply(buildErrEnv(req, 400, "media_id required"))
		return
	}
	if st, ok := p.hot.(presignStore); ok {
		_ = st.DeletePresign(ctx, ref.MediaID, uid)
	}
	pl, _ := wire.Marshal(wire.DataResult{Op: 303, Ok: true, RequestID: req.RequestID})
	p.reply(buildResultEnv(req, uint32(kinds.KindConvDataResult), pl))
}

// onMediaThumb handles 304 MEDIA_THUMB {mediaId}: returns stored thumbnail
// and waveform metadata (owner-only; reply uses the same kind addressed back
// to the user via the fromData route override).
func (p *Pipe) onMediaThumb(ctx context.Context, req Req) {
	uid := int64(req.UserID)
	if uid <= 0 {
		p.reply(buildErrEnv(req, 401, "unauthenticated"))
		return
	}
	var ref wire.MediaRef
	if err := json.Unmarshal(req.Payload, &ref); err != nil || ref.MediaID == "" {
		var raw struct {
			MediaIDSnake string `json:"media_id"`
		}
		_ = json.Unmarshal(req.Payload, &raw)
		ref.MediaID = raw.MediaIDSnake
	}
	if ref.MediaID == "" {
		p.reply(buildErrEnv(req, 400, "media_id required"))
		return
	}
	m, err := p.hot.Get(ctx, ref.MediaID)
	if err != nil || m == nil || m.UID != uid {
		p.reply(buildErrEnv(req, 404, "media not found"))
		return
	}
	res := wire.MediaThumbResult{MediaID: m.MediaID, Thumb: m.ThumbData, Waveform: m.Waveform}
	pl, _ := wire.Marshal(res)
	p.reply(&env{Kind: uint32(kinds.KindMediaThumb), UserID: req.UserID,
		RequestID: req.RequestID, Payload: pl})
}
