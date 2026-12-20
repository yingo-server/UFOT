package main

// wire.go: the three wire-level adapters the assembly owns.
//
//  1. newFrameSource  — *proto.Frame (bridge → data) → pipe.Req. The data layer
//     is wire-agnostic, so unwrapping the InternalFrame routing header and
//     resolving the acting uid happens here.
//  2. installEmit     — pipe env → *proto.Frame (data → bridge), chatpb-backed.
//  3. buildRoutes     — the bridge route table: which kind goes to which layer.
//
// Plus the key loading helpers (Ed25519 PEM + HMAC index key).

import (
	"github.com/yingo-server/UFOT/server/internal/bridge/router"
	"github.com/yingo-server/UFOT/server/internal/data/pipe"
	"github.com/yingo-server/UFOT/server/internal/pkg/log"
	"github.com/yingo-server/UFOT/server/internal/proto"
	"github.com/yingo-server/UFOT/server/internal/proto/gen/chatpb"
	"github.com/yingo-server/UFOT/server/internal/proto/kinds"
	"github.com/yingo-server/UFOT/server/internal/user/net/frame"
)

// uidResolver maps an entry connection id back to its authenticated uid.
// Supplied by the user layer's session table (the forwarder already carries
// conn_id end to end; the uid is never taken from the client envelope).
type uidResolver func(connID uint64) int64

// newFrameSource unwraps the InternalFrame header and fills pipe.Req.
func newFrameSource(resolve uidResolver, lg *log.Logger) pipe.FrameSource {
	return func(f *proto.Frame) pipe.Req {
		if f == nil {
			return pipe.Req{}
		}
		if f.Env != nil && len(f.Env.Payload) > 0 {
			if intf, err := frame.UnmarshalInternal(f.Env.Payload); err == nil && intf.GetEnvelope() != nil {
				env := intf.GetEnvelope()
				// Actor identity: for CLIENT frames the uid MUST come from the
				// session (resolved by conn id). The envelope's user_id is
				// client-controlled and used to be trusted here, which allowed
				// impersonation (recall others' messages, forge receipts).
				// Frames originated by the data/admin layers carry no conn id;
				// their user_id was written by the server itself and is trusted.
				src := ""
				if f.Meta != nil {
					src = f.Meta.SrcLayer
				}
				var uid int64
				if src == "user" && resolve != nil && intf.GetConnId() != 0 {
					// CLIENT frame: identity comes from the session only.
					uid = resolve(intf.GetConnId())
				} else if src == "user" && intf.GetConnId() == 0 {
					// USER-LAYER INTERNAL event (e.g. presence connect/disconnect):
					// it never travels through a client connection, so the uid
					// written by the server itself is authoritative.
					uid = int64(env.GetUserId())
				} else {
					uid = int64(env.GetUserId())
				}
				if uid == 0 && lg != nil {
					lg.Debug("frame without uid", "kind", kinds.KindName(env.Kind), "conn", intf.GetConnId(), "src", src)
				}
				kind := env.Kind
				payload := payloadForPipe(kind, env.Payload)
				// User-facing conversation kinds are translated into the data
				// layer's 930 CONV_DATA lane (ops 1/5/2/3). The translation is
				// deliberately here in the assembly: the pipe only understands
				// wire.ConvPayload/MemberOp, never client chatpb messages.
				if mappedKind, mappedPayload, ok := convKindToPipe(env); ok {
					kind, payload = mappedKind, mappedPayload
				}
				return pipe.Req{
					Kind:      kind,
					RequestID: env.GetRequestId(),
					ConvID:    env.GetConvId(),
					UserID:    uint64(uid),
					TraceID:   intf.GetTraceId(),
					Payload:   payload,
					Frame:     f,
				}
			}
		}
		return pipe.ShellFrameSource(f)
	}
}

// installEmit installs the chatpb-backed outbound converter. SrcLayer is
// "data" (the verifier's capability table is keyed by it) and ConnID is left 0
// on purpose: the data layer does not know user connections, and a conn id from
// this process would collide with the gateway's own numbering.
func installEmit(p *pipe.Pipe) {
	p.SetEmit(func(kind uint32, requestID string, convID, userID uint64, payload []byte) *proto.Frame {
		env := &chatpb.Envelope{
			Kind:      kind,
			RequestId: requestID,
			Payload:   payload,
		}
		switch {
		case userID != 0:
			env.SetUserId(userID)
		case convID != 0:
			env.SetConvId(convID)
		}
		return &proto.Frame{
			Kind: kind,
			Env:  env,
			Meta: &proto.FrameMeta{SrcLayer: "data", TraceID: requestID},
		}
	})
}

// buildRoutes starts from the bridge defaults and fills the data-plane
// precision routes the default table does not carry:
//
//	client → data : requests the data layer executes
//	data → user   : results addressed back to one user
//
// Without these, kind 101 falls into the 100-499 range rule (→ user layer) and
// an ack with both conv_id and user_id would be delivered twice.
func buildRoutes() map[uint32][]router.Target {
	rt := router.DefaultTable()
	toData := func(topic string) []router.Target {
		return []router.Target{{Layer: "data", Topic: topic}}
	}
	toUser := func(topic string) []router.Target {
		return []router.Target{{Layer: "user", Topic: topic}}
	}

	// Requests executed by the data layer.
	rt[kinds.KindMsgSend] = toData("data.101")
	// 6 RESUME → data 层回 7 RESUME_RESULT（带会话高水位）。
	rt[kinds.KindResume] = toData("data.resume")
	// 110 MSG_SYNC → 复用 SYNC 补拉实现；仅上行方向。
	rt[kinds.KindMsgSync] = toData("data.sync")
	// 111 MSG_SEARCH：上行 data.search，下行由 buildRoutesFromData 覆盖回 user。
	rt[kinds.KindMsgSearch] = toData("data.search")
	// 300-304 媒体 WS presign / ready / expire / thumb。
	rt[kinds.KindMediaPresignRequest] = toData("data.media.presign")
	rt[kinds.KindMediaPresignResult] = toUser("sys.media.presign")
	rt[kinds.KindMediaReady] = toData("data.media.ready")
	rt[kinds.KindMediaExpire] = toData("data.media.expire")
	rt[kinds.KindMediaThumb] = toData("data.media.thumb")
	// SYNC_REQUEST (8): gap recovery (断线补拉); dispatched to pipe.onSyncRequest.
	rt[kinds.KindSyncRequest] = toData("data.8")
	// Conversation user kinds are translated to 930 by the FrameSource.
	rt[kinds.KindConvCreate] = toData("data.conv.create")
	rt[kinds.KindConvUpdate] = toData("data.conv.update")
	rt[kinds.KindMemberAdd] = toData("data.conv.member.add")
	rt[kinds.KindMemberRemove] = toData("data.conv.member.remove")
	rt[kinds.KindRoleSet] = toData("data.conv.role.set")
	rt[kinds.KindMute] = toData("data.conv.mute")
	rt[kinds.KindPin] = toData("data.conv.pin")
	rt[kinds.KindDraft] = toData("data.conv.draft")
	rt[kinds.KindReadHistory] = toData("data.920")
	rt[kinds.KindConvDataRequest] = toData("data.930")
	rt[kinds.KindIdentityRequest] = toData("data.940")
	// 450/451/452 直投 data pipe 的安全处理器（不经过可信的 940 op1）。
	rt[kinds.KindProfileUpdate] = toData("data.profile.update")
	rt[kinds.KindBlock] = toData("data.user.block")
	rt[kinds.KindUnblock] = toData("data.user.unblock")
	rt[kinds.KindSecurityRequest] = toData("data.960")
	rt[kinds.KindSecurityResult] = toUser("sys.data.result")
	rt[kinds.KindReport] = toData("data.report")
	rt[kinds.KindFlagGet] = toData("data.970")
	rt[kinds.KindFlagSet] = toData("data.971")
	rt[kinds.KindJobTrigger] = toData("data.980")

	// Call signaling requests executed by the data layer (client → data).
	// The SAME kinds flow back (data → user) and are disambiguated by source
	// layer via buildRoutesFromData; see routeFromData below.
	rt[kinds.KindCallOffer] = toData("data.call")
	rt[kinds.KindCallAnswer] = toData("data.call")
	rt[kinds.KindCallCandidate] = toData("data.call")
	rt[kinds.KindCallBusy] = toData("data.call")
	rt[kinds.KindCallHangup] = toData("data.call")

	// Transient signaling + recall requests executed by the data layer.
	rt[kinds.KindMsgRead] = toData("data.receipt")
	rt[kinds.KindMsgDelivered] = toData("data.receipt")
	rt[kinds.KindTyping] = toData("data.typing")
	rt[kinds.KindPresenceUpdate] = toData("data.presence")
	// 401/402: the USER LAYER emits connect/disconnect events addressed by
	// user_id; they ride the data lane so the pipe fans them out to peers.
	rt[kinds.KindPresenceOnline] = toData("data.presence")
	rt[kinds.KindPresenceOffline] = toData("data.presence")
	rt[kinds.KindMsgDelete] = toData("data.recall")
	rt[kinds.KindMsgRecall] = toData("data.recall")

	// Results addressed to a single user (delivery in the gateway is by uid).
	rt[kinds.KindMsgAck] = toUser("sys.ack")
	rt[kinds.KindError] = toUser("sys.error")
	rt[kinds.KindReadHistoryResult] = toUser("sys.data.result")
	rt[kinds.KindConvDataResult] = toUser("sys.data.result")
	// Membership-change events: one frame per member, addressed by user_id.
	rt[kinds.KindConvPayload] = toUser("sys.conv.payload")
	// 14 WATERMARK（v1.2 拉取模式）：数据层生成、按 user_id 逐成员下发的水位线。
	// 它落在 0-99 系统层，默认路由表不会把它送到 user 层，必须显式登记，
	// 否则帧在 bridge 里被判 "no route" 静默丢弃（事故根因 #2 同类）。
	rt[kinds.KindWatermark] = toUser("sys.watermark")
	rt[kinds.KindIdentityResult] = toUser("sys.data.result")
	rt[kinds.KindFlagResult] = toUser("sys.data.result")
	rt[kinds.KindJobStatus] = toUser("sys.job.status")
	// 7 RESUME_RESULT / 9 SYNC_RESULT：仅数据层产生，按 user_id 回用户层。
	rt[kinds.KindResumeResult] = toUser("sys.resume.result")
	rt[kinds.KindSyncResult] = toUser("sys.sync.result")

	// 910 SHUTDOWN_NOTICE: the default table also targets "admin"; embedded
	// attaches no admin frame layer (management speaks HTTP AdminAPI), so keep
	// only the peers that exist.
	rt[kinds.KindShutdownNotice] = []router.Target{
		{Layer: "user", Topic: "sys.broadcast"},
		{Layer: "data", Topic: "data.910"},
	}

	// Feature-flag fan-out. Only the user layer is attached in embedded mode
	// (the management plane speaks HTTP AdminAPI, not the frame bus), so a
	// second "admin" target would just log "no such layer" on every publish.
	rt[kinds.KindFeatureFlags] = toUser("sys.broadcast")
	return rt
}

// buildRoutesFromData is the source-layer=data override table. Call signaling
// reuses the same kinds on the way back, so the router must send data-origin
// frames of 350-354 to the USER layer (by user_id), never back to data.
func buildRoutesFromData() map[uint32][]router.Target {
	toUser := func(topic string) []router.Target {
		return []router.Target{{Layer: "user", Topic: topic}}
	}
	return map[uint32][]router.Target{
		kinds.KindCallOffer:     toUser("sys.call"),
		kinds.KindCallAnswer:    toUser("sys.call"),
		kinds.KindCallCandidate: toUser("sys.call"),
		kinds.KindCallBusy:      toUser("sys.call"),
		kinds.KindCallHangup:    toUser("sys.call"),
		// Transient fan-outs the data layer originates after processing an
		// uplink (receipts, typing, presence, recall broadcasts). Without
		// these entries the main table routes them BACK to data (same kinds
		// as the uplink) and the frame loops until dropped — the peer never
		// sees it. Same bug class as the call signaling loop, different kinds.
		kinds.KindMsgRead:      toUser("sys.receipt"),
		kinds.KindMsgDelivered: toUser("sys.receipt"),
		kinds.KindTyping:       toUser("sys.typing"),
		kinds.KindMsgDelete:    toUser("sys.mutation"),
		kinds.KindMsgRecall:    toUser("sys.mutation"),
		// FE-1a: 数据层产出的编辑/转发事件与 @ 提及定向通知下行（同 107/108
		// 回环类别：同一 kind 上行进 data，下行必须回 user，否则回环丢弃）。
		kinds.KindMsgEdit:         toUser("sys.mutation"),
		kinds.KindMsgForward:      toUser("sys.mutation"),
		kinds.KindConvPayload:     toUser("sys.conv.payload"),
		kinds.KindPresenceUpdate:  toUser("sys.presence"),
		kinds.KindPresenceOnline:  toUser("sys.presence"),
		kinds.KindPresenceOffline: toUser("sys.presence"),
		// 14 WATERMARK 只由数据层产生（客户端上行不可能出现），显式登记让
		// 数据源层覆盖表也一致地指向 user 层，避免将来新增 14 号上行时回环。
		kinds.KindWatermark: toUser("sys.watermark"),
		// 111 MSG_SEARCH 的应答复用同一 kind（按来源层区分：上行→data，下行→user）。
		kinds.KindMsgSearch: toUser("sys.search.result"),
		// 304 MEDIA_THUMB 同一 kind 双向：上行→data，data 回程→user。
		kinds.KindMediaThumb: toUser("sys.media.thumb"),
	}
}

// ---------------------------------------------------------------- keys
