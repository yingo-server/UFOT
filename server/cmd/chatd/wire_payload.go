package main

// wire_payload.go: extracted from wire.go (verbatim).

import (
	"encoding/json"
	"github.com/yingo-server/UFOT/server/internal/data/pipe/wire"
	"github.com/yingo-server/UFOT/server/internal/proto/gen/chatpb"
	"github.com/yingo-server/UFOT/server/internal/proto/kinds"
	"time"
)

// payloadForPipe 按 kind 分派到各 payload adapter（每个 kind 一个函数）。
// 这是 assembly ↔ wire-agnostic data pipe 之间唯一的 payload 适配入口：
// 未知 kind 原样透传，避免把业务 kind 知识扩散到 pipe 层。
func payloadForPipe(kind uint32, payload []byte) []byte {
	switch kind {
	case kinds.KindMsgSend:
		return msgSendPayload(payload)
	case kinds.KindMsgRead, kinds.KindMsgDelivered, kinds.KindMsgDelete, kinds.KindMsgRecall,
		kinds.KindTyping, kinds.KindPresenceUpdate:
		// Client chat kinds the pipe parses directly. Accept both wire forms:
		// browser JSON (snake_case per the front payload.ts contract) and
		// native protobuf. The pipe's wire structs use the same field names,
		// so JSON passes through verbatim; protobuf is converted.
		return convertChatPayload(kind, payload)
	case kinds.KindMsgEdit, kinds.KindMsgForward, kinds.KindReport:
		// FE-1a uplink kinds: the browser JSON forms share the pipe wire
		// structs' snake_case names and pass through verbatim; native
		// protobuf is normalised into those structs.
		return convertDomainV2Payload(kind, payload)
	case kinds.KindSyncRequest, kinds.KindMsgSync:
		return syncRequestPayload(payload)
	case kinds.KindReadHistory:
		return readHistoryPayload(payload)
	}
	return payload
}

// msgSendPayload 把 MSG_SEND 的 JSON / protobuf payload 归一化为 pipe 的
// wire.MessagePayload JSON。snake_case 是文档契约；camelCase 仍作为旧客户端
// 兼容别名接受（罪 3.2 的协议变更需单独评审，现有 e2e 测试依赖此兼容）。
func msgSendPayload(payload []byte) []byte {
	if isJSONPayload(payload) {
		var raw struct {
			ClientMsgID      string   `json:"client_msg_id"`
			ClientMsgIDCamel string   `json:"clientMsgId"`
			Text             string   `json:"text"`
			ReplyTo          uint64   `json:"reply_to"`
			ReplyToCamel     uint64   `json:"replyTo"`
			Mentions         []uint64 `json:"mentions"`
			Media            []struct {
				MediaID    string `json:"media_id"`
				MediaIDCam string `json:"mediaId"`
				MType      int32  `json:"mtype"`
				Name       string `json:"name"`
				Size       int64  `json:"size"`
				Mime       string `json:"mime"`
				Width      uint32 `json:"width"`
				Height     uint32 `json:"height"`
				DurationMs uint32 `json:"duration_ms"`
				DurationMc uint32 `json:"durationMs"`
			} `json:"media"`
			Content *struct {
				Media []struct {
					MediaID    string `json:"media_id"`
					MediaIDCam string `json:"mediaId"`
					MType      int32  `json:"mtype"`
					Name       string `json:"name"`
					Size       int64  `json:"size"`
					Mime       string `json:"mime"`
					Width      uint32 `json:"width"`
					Height     uint32 `json:"height"`
					DurationMs uint32 `json:"duration_ms"`
					DurationMc uint32 `json:"durationMs"`
				} `json:"media"`
			} `json:"content"`
		}
		if err := json.Unmarshal(payload, &raw); err != nil {
			return payload
		}
		clientMsgID := raw.ClientMsgID
		if clientMsgID == "" {
			clientMsgID = raw.ClientMsgIDCamel
		}
		replyTo := raw.ReplyTo
		if replyTo == 0 {
			replyTo = raw.ReplyToCamel
		}
		media := make([]wire.Media, 0, len(raw.Media))
		for _, m := range raw.Media {
			id := m.MediaID
			if id == "" {
				id = m.MediaIDCam
			}
			dm := m.DurationMs
			if dm == 0 {
				dm = m.DurationMc
			}
			media = append(media, wire.Media{MediaID: id, MType: m.MType, Name: m.Name,
				Size: m.Size, Mime: m.Mime, Width: m.Width, Height: m.Height, DurationMs: dm})
		}
		if len(media) == 0 && raw.Content != nil {
			for _, m := range raw.Content.Media {
				id := m.MediaID
				if id == "" {
					id = m.MediaIDCam
				}
				dm := m.DurationMs
				if dm == 0 {
					dm = m.DurationMc
				}
				media = append(media, wire.Media{MediaID: id, MType: m.MType, Name: m.Name,
					Size: m.Size, Mime: m.Mime, Width: m.Width, Height: m.Height, DurationMs: dm})
			}
		}
		if out, err := json.Marshal(wire.MessagePayload{
			ClientMsgID: clientMsgID,
			Text:        raw.Text,
			Media:       media,
			ReplyTo:     replyTo,
			Mentions:    raw.Mentions,
		}); err == nil {
			return out
		}
		return payload
	}
	var m chatpb.MessagePayload
	if err := m.Unmarshal(payload); err != nil {
		return payload
	}
	pbMedia := m.GetMedia()
	if len(pbMedia) == 0 && m.GetContent() != nil {
		pbMedia = m.GetContent().GetMedia()
	}
	media := make([]wire.Media, 0, len(pbMedia))
	for _, mm := range pbMedia {
		media = append(media, wire.Media{
			MediaID: mm.GetMediaId(), MType: mm.GetMtype(), Name: mm.GetName(),
			Size: mm.GetSize(), Mime: mm.GetMime(), Width: mm.GetWidth(),
			Height: mm.GetHeight(), DurationMs: mm.GetDurationMs(),
		})
	}
	out, err := json.Marshal(wire.MessagePayload{
		ClientMsgID: m.GetClientMsgId(),
		Text:        m.GetText(),
		Media:       media,
		ReplyTo:     m.GetReplyTo(),
		Mentions:    m.GetMentions(),
	})
	if err != nil {
		return payload
	}
	return out
}

// syncRequestPayload 归一化 SYNC_REQUEST（8）。JSON 以 snake_case
// （conv_id / since_seq / limit）为契约；camelCase 别名保留兼容（罪 3.2 SKIP）。
func syncRequestPayload(payload []byte) []byte {
	if isJSONPayload(payload) {
		var raw struct {
			ConvID     uint64 `json:"conv_id"`
			ConvIDSnk  uint64 `json:"convId"`
			SinceSeq   uint64 `json:"since_seq"`
			SinceSnake uint64 `json:"sinceSeq"`
			Limit      uint32 `json:"limit"`
		}
		if err := json.Unmarshal(payload, &raw); err == nil {
			convID := raw.ConvID
			if convID == 0 {
				convID = raw.ConvIDSnk
			}
			since := raw.SinceSeq
			if since == 0 {
				since = raw.SinceSnake
			}
			if out, err := json.Marshal(wire.ReadHistory{ConvID: convID, SinceSeq: since, Limit: raw.Limit}); err == nil {
				return out
			}
		}
	}
	var sr chatpb.SyncRequest
	if err := sr.Unmarshal(payload); err == nil {
		if out, err := json.Marshal(wire.ReadHistory{ConvID: sr.GetConvId(), SinceSeq: sr.GetSinceSeq(), Limit: sr.GetLimit()}); err == nil {
			return out
		}
	}
	return payload
}

// readHistoryPayload 归一化 READ_HISTORY（920）的 protobuf payload。
func readHistoryPayload(payload []byte) []byte {
	var r chatpb.ReadHistory
	if err := r.Unmarshal(payload); err != nil {
		return payload
	}
	out, err := json.Marshal(wire.ReadHistory{
		ConvID:    r.GetConvId(),
		SinceSeq:  r.GetSinceSeq(),
		Limit:     r.GetLimit(),
		ColdMerge: r.GetColdMerge(),
	})
	if err != nil {
		return payload
	}
	return out
}

// convertChatPayload normalizes the uplink payload of 104/105/107/108/230/400
// into the pipe's wire JSON form. JSON passes through (the wire structs share
// the proto field names); protobuf is decoded into the chatpb message and
// re-encoded as wire JSON.
func convertChatPayload(kind uint32, payload []byte) []byte {
	if isJSONPayload(payload) {
		return payload // wire struct field names == proto names == client JSON
	}
	switch kind {
	case kinds.KindMsgRead, kinds.KindMsgDelivered:
		var m chatpb.MessagePayload
		if err := m.Unmarshal(payload); err != nil {
			return payload
		}
		out := wire.ReceiptPayload{}
		for _, r := range m.GetReceipts() {
			out.Receipts = append(out.Receipts, wire.Receipt{
				MsgID: r.GetMsgId(), UserID: r.GetUserId(), At: r.GetAt(), Rtype: r.GetRtype(),
			})
		}
		if b, err := json.Marshal(out); err == nil {
			return b
		}
	case kinds.KindMsgDelete, kinds.KindMsgRecall:
		var m chatpb.MsgRecall
		if err := m.Unmarshal(payload); err != nil {
			return payload
		}
		if b, err := json.Marshal(wire.MsgMutation{MsgID: m.GetMsgId(), ConvID: m.GetConvId()}); err == nil {
			return b
		}
	case kinds.KindTyping:
		var m chatpb.Typing
		if err := m.Unmarshal(payload); err != nil {
			return payload
		}
		if b, err := json.Marshal(wire.TypingSignal{ConvID: m.GetConvId(), Typing: m.GetTyping(), At: time.Now().UnixMilli()}); err == nil {
			return b
		}
	case kinds.KindPresenceUpdate:
		var m chatpb.PresenceUpdate
		if err := m.Unmarshal(payload); err != nil {
			return payload
		}
		status := "offline"
		switch m.GetStatus() {
		case 1:
			status = "online"
		case 2:
			status = "away"
		}
		if b, err := json.Marshal(wire.PresenceSignal{UserID: m.GetUserId(), Status: status, At: int64(m.GetAt())}); err == nil {
			return b
		}
	}
	return payload
}

// convertDomainV2Payload normalises the uplink payload of the FE-1a kinds
// (106 MSG_EDIT / 109 MSG_FORWARD / 453 REPORT) into the pipe's wire JSON
// form. JSON passes through (shared field names); protobuf is decoded and
// re-encoded snake_case.
func convertDomainV2Payload(kind uint32, payload []byte) []byte {
	if isJSONPayload(payload) {
		return payload
	}
	switch kind {
	case kinds.KindMsgEdit:
		var m chatpb.MsgEdit
		if err := m.Unmarshal(payload); err != nil {
			return payload
		}
		if b, err := json.Marshal(wire.MsgEditPayload{MsgID: m.GetMsgId(), ConvID: m.GetConvId(), Text: m.GetText()}); err == nil {
			return b
		}
	case kinds.KindMsgForward:
		var m chatpb.MsgForward
		if err := m.Unmarshal(payload); err != nil {
			return payload
		}
		if b, err := json.Marshal(wire.MsgForwardPayload{
			MsgID:       m.GetMsgId(),
			FromConvID:  m.GetFromConvId(),
			ToConvID:    m.GetToConvId(),
			ForwardFrom: wire.ForwardFrom{MsgID: m.GetMsgId(), ConvID: m.GetFromConvId()},
		}); err == nil {
			return b
		}
	case kinds.KindReport:
		var m chatpb.ReportPayload
		if err := m.Unmarshal(payload); err != nil {
			return payload
		}
		if b, err := json.Marshal(wire.ReportPayload{TargetUser: m.GetUserId(), Reason: m.GetReason(), Detail: m.GetDetail()}); err == nil {
			return b
		}
	}
	return payload
}

// convKindToPipe maps the user-facing conversation kinds onto the data
// layer's 930 CONV_DATA request lane:
//
//	200 CONV_CREATE   → op 1 create
//	201 CONV_UPDATE   → op 5 getMeta
//	210 MEMBER_ADD    → op 2 addMember
//	211 MEMBER_REMOVE → op 3 removeMember
//
// Both protobuf (native) and JSON (browser) payloads are accepted; the
// resulting body is always the pipe's wire.ConvPayload / wire.MemberOp JSON.
func convKindToPipe(env *chatpb.Envelope) (uint32, []byte, bool) {
	if env == nil {
		return 0, nil, false
	}
	switch env.Kind {
	case kinds.KindConvCreate:
		var title string
		var convType uint32
		var memberIDs []uint64
		if isJSONPayload(env.Payload) {
			var raw struct {
				Title          string   `json:"title"`
				ConvType       uint32   `json:"conv_type"`
				ConvTypeCamel  uint32   `json:"convType"`
				MemberIDs      []uint64 `json:"member_ids"`
				MemberIDsCamel []uint64 `json:"memberIds"`
			}
			if err := json.Unmarshal(env.Payload, &raw); err != nil {
				return 0, nil, false
			}
			title = raw.Title
			convType = raw.ConvType
			if convType == 0 {
				convType = raw.ConvTypeCamel
			}
			memberIDs = raw.MemberIDs
			if len(memberIDs) == 0 {
				memberIDs = raw.MemberIDsCamel
			}
		} else {
			var p chatpb.ConvCreate
			if err := p.Unmarshal(env.Payload); err != nil {
				return 0, nil, false
			}
			title, convType, memberIDs = p.GetTitle(), p.GetConvType(), p.GetMemberIds()
		}
		members := make([]wire.Member, 0, len(memberIDs))
		for _, uid := range memberIDs {
			members = append(members, wire.Member{UserID: uid})
		}
		body, err := wire.Marshal(wire.ConvPayload{
			ConvID: env.GetConvId(), Title: title, ConvType: convType, Members: members,
		})
		if err != nil {
			return 0, nil, false
		}
		return uint32(kinds.KindConvDataRequest), wrapConvReq(
			convOpCreate, env.GetConvId(), env.GetRequestId(), body), true

	case kinds.KindConvUpdate:
		cid := env.GetConvId()
		if isJSONPayload(env.Payload) {
			var raw struct {
				ConvID      uint64 `json:"conv_id"`
				ConvIDCamel uint64 `json:"convId"`
			}
			if err := json.Unmarshal(env.Payload, &raw); err == nil && cid == 0 {
				cid = raw.ConvID
				if cid == 0 {
					cid = raw.ConvIDCamel
				}
			}
		} else {
			var p chatpb.ConvUpdate
			if err := p.Unmarshal(env.Payload); err == nil && cid == 0 {
				cid = p.GetConvId()
			}
		}
		body, _ := wire.Marshal(wire.ConvPayload{ConvID: cid})
		return uint32(kinds.KindConvDataRequest), wrapConvReq(
			convOpGetMeta, cid, env.GetRequestId(), body), true

	case kinds.KindMemberAdd, kinds.KindMemberRemove:
		cid := env.GetConvId()
		var userIDs []uint64
		var role uint32
		if isJSONPayload(env.Payload) {
			var raw struct {
				ConvID       uint64   `json:"conv_id"`
				ConvIDCamel  uint64   `json:"convId"`
				UserIDs      []uint64 `json:"user_ids"`
				UserIDsCamel []uint64 `json:"userIds"`
				Role         uint32   `json:"role"`
			}
			if err := json.Unmarshal(env.Payload, &raw); err != nil {
				return 0, nil, false
			}
			if cid == 0 {
				cid = raw.ConvID
				if cid == 0 {
					cid = raw.ConvIDCamel
				}
			}
			userIDs, role = raw.UserIDs, raw.Role
			if len(userIDs) == 0 {
				userIDs = raw.UserIDsCamel
			}
		} else {
			var p chatpb.MemberOp
			if err := p.Unmarshal(env.Payload); err != nil {
				return 0, nil, false
			}
			if cid == 0 {
				cid = p.GetConvId()
			}
			userIDs, role = p.GetUserIds(), p.GetRole()
		}
		op := uint32(convOpAddMember)
		if env.Kind == kinds.KindMemberRemove {
			op = convOpRemoveMember
		}
		body, err := wire.Marshal(wire.MemberOp{ConvID: cid, UserIDs: userIDs, Role: role})
		if err != nil {
			return 0, nil, false
		}
		return uint32(kinds.KindConvDataRequest), wrapConvReq(op, cid, env.GetRequestId(), body), true

	case kinds.KindRoleSet:
		cid := env.GetConvId()
		var userIDs []uint64
		var role uint32
		if isJSONPayload(env.Payload) {
			var raw struct {
				ConvID       uint64   `json:"conv_id"`
				ConvIDCamel  uint64   `json:"convId"`
				UserIDs      []uint64 `json:"user_ids"`
				UserIDsCamel []uint64 `json:"userIds"`
				Role         uint32   `json:"role"`
			}
			if err := json.Unmarshal(env.Payload, &raw); err != nil {
				return 0, nil, false
			}
			if cid == 0 {
				cid = raw.ConvID
				if cid == 0 {
					cid = raw.ConvIDCamel
				}
			}
			userIDs, role = raw.UserIDs, raw.Role
			if len(userIDs) == 0 {
				userIDs = raw.UserIDsCamel
			}
		} else {
			var p chatpb.MemberOp
			if err := p.Unmarshal(env.Payload); err != nil {
				return 0, nil, false
			}
			if cid == 0 {
				cid = p.GetConvId()
			}
			userIDs, role = p.GetUserIds(), p.GetRole()
		}
		body, err := wire.Marshal(wire.MemberOp{ConvID: cid, UserIDs: userIDs, Role: role})
		if err != nil {
			return 0, nil, false
		}
		return uint32(kinds.KindConvDataRequest), wrapConvReq(
			convOpSetRole, cid, env.GetRequestId(), body), true

	case kinds.KindMute:
		cid := env.GetConvId()
		var until int64
		var userID uint64
		if isJSONPayload(env.Payload) {
			var raw struct {
				ConvID      uint64 `json:"conv_id"`
				ConvIDCamel uint64 `json:"convId"`
				Until       int64  `json:"until"`
				UserID      uint64 `json:"user_id"`
				UserIDCamel uint64 `json:"userId"`
			}
			if err := json.Unmarshal(env.Payload, &raw); err != nil {
				return 0, nil, false
			}
			if cid == 0 {
				cid = raw.ConvID
				if cid == 0 {
					cid = raw.ConvIDCamel
				}
			}
			until = raw.Until
			userID = raw.UserID
			if userID == 0 {
				userID = raw.UserIDCamel
			}
		} else {
			var p chatpb.MutePayload
			if err := p.Unmarshal(env.Payload); err != nil {
				return 0, nil, false
			}
			if cid == 0 {
				cid = p.GetConvId()
			}
			until = int64(p.GetUntil())
		}
		body, err := wire.Marshal(wire.MutePayload{ConvID: cid, Until: until, UserID: userID})
		if err != nil {
			return 0, nil, false
		}
		return uint32(kinds.KindConvDataRequest), wrapConvReq(
			convOpMute, cid, env.GetRequestId(), body), true

	case kinds.KindPin:
		cid := env.GetConvId()
		var msgID uint64
		var pinned bool
		if isJSONPayload(env.Payload) {
			var raw struct {
				ConvID      uint64 `json:"conv_id"`
				ConvIDCamel uint64 `json:"convId"`
				MsgID       uint64 `json:"msg_id"`
				MsgIDCamel  uint64 `json:"msgId"`
				Pinned      bool   `json:"pinned"`
			}
			if err := json.Unmarshal(env.Payload, &raw); err != nil {
				return 0, nil, false
			}
			if cid == 0 {
				cid = raw.ConvID
				if cid == 0 {
					cid = raw.ConvIDCamel
				}
			}
			msgID = raw.MsgID
			if msgID == 0 {
				msgID = raw.MsgIDCamel
			}
			pinned = raw.Pinned
		} else {
			var p chatpb.PinPayload
			if err := p.Unmarshal(env.Payload); err != nil {
				return 0, nil, false
			}
			if cid == 0 {
				cid = p.GetConvId()
			}
			msgID, pinned = p.GetMsgId(), p.GetPinned()
		}
		body, err := wire.Marshal(wire.PinPayload{ConvID: cid, MsgID: msgID, Pinned: pinned})
		if err != nil {
			return 0, nil, false
		}
		return uint32(kinds.KindConvDataRequest), wrapConvReq(
			convOpPin, cid, env.GetRequestId(), body), true

	case kinds.KindDraft:
		cid := env.GetConvId()
		var text string
		if isJSONPayload(env.Payload) {
			var raw struct {
				ConvID      uint64 `json:"conv_id"`
				ConvIDCamel uint64 `json:"convId"`
				Text        string `json:"text"`
			}
			if err := json.Unmarshal(env.Payload, &raw); err != nil {
				return 0, nil, false
			}
			if cid == 0 {
				cid = raw.ConvID
				if cid == 0 {
					cid = raw.ConvIDCamel
				}
			}
			text = raw.Text
		} else {
			var p chatpb.Draft
			if err := p.Unmarshal(env.Payload); err != nil {
				return 0, nil, false
			}
			if cid == 0 {
				cid = p.GetConvId()
			}
			text = p.GetText()
		}
		body, err := wire.Marshal(wire.DraftPayload{ConvID: cid, Text: text})
		if err != nil {
			return 0, nil, false
		}
		return uint32(kinds.KindConvDataRequest), wrapConvReq(
			convOpDraft, cid, env.GetRequestId(), body), true
	}
	return 0, nil, false
}

const (
	convOpCreate       = 1
	convOpAddMember    = 2
	convOpRemoveMember = 3
	convOpSetRole      = 4
	convOpGetMeta      = 5
	convOpMute         = 8
	convOpPin          = 9
	convOpDraft        = 10
)

type convDataReq struct {
	Op        uint32 `json:"op,omitempty"`
	ConvID    uint64 `json:"convId,omitempty"`
	Body      []byte `json:"body,omitempty"`
	RequestID string `json:"requestId,omitempty"`
}

func wrapConvReq(op uint32, cid uint64, requestID string, body []byte) []byte {
	out, _ := json.Marshal(convDataReq{Op: op, ConvID: cid, Body: body, RequestID: requestID})
	return out
}

func isJSONPayload(b []byte) bool {
	for _, c := range b {
		switch c {
		case ' ', '\t', '\r', '\n':
			continue
		case '{':
			return true
		default:
			return false
		}
	}
	return false
}
