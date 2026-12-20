/**
 * WS 桥接层：把连接层与各领域 store 接起来。
 *
 * 职责边界：
 * - 连接层（core/net/ws）只管收发与重连；
 * - 本模块负责帧 → store 的分派，以及需要主动上行的动作（发送、输入中、回执、补拉）。
 *
 * 请求-回执配对：930/940 这类「请求-应答」帧用 request_id 配对。客户端发
 * 出的请求登记在 pending 里，服务端的 931/941 回来时按 request_id 取走并
 * resolve——这样上层（store/UI）能 await 一个真实的成功/失败，而不是盲发。
 */

import { create } from 'zustand';
import { env } from '@/core/config/env';
import { WsClient } from '@/core/net/ws/client';
import type { ConnectionState } from '@/core/net/ws/client';
import { decodePayload, encodePayload } from '@/core/net/ws/codec';
import { Kind } from '@/core/net/ws/kinds';
import { useConvStore } from './conv';
import { useMsgStore } from './msg';
import { useAuthStore } from './auth';
import { useUiStore } from './ui';
import { ConvType } from '@/core/domain/conv';
import type { ChatMessage, MediaItem } from '@/core/domain/types';
import { t, userErrorKey } from '@/core/i18n/messages';
import type { MessageKey } from '@/core/i18n/messages';

const tx = (key: MessageKey, vars?: Record<string, string | number>) => t(key, vars);

interface ConnState {
  state: ConnectionState;
  detail: string | null;
  latencyMs: number | null;
  kickedReason: string | null;
  setState: (state: ConnectionState, detail?: string) => void;
}

export const useConnStore = create<ConnState>((set) => ({
  state: 'idle',
  detail: null,
  latencyMs: null,
  kickedReason: null,
  setState: (state, detail) => set({ state, detail: detail ?? null }),
}));

let client: WsClient | null = null;
/** 探测到 v2.6 后端（新 kinds 可用）后置 true：草稿 231 等仅在新后台上行。 */
let serverV26 = false;
let typingSentAt = 0;
let typingActive = false;

/** 请求-回执配对表：request_id → resolve/reject。 */
interface PendingCall {
  resolve: (body: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}
const pending = new Map<string, PendingCall>();
let requestSeq = 0;

/** 写操作（106/107/108/109）广播成功不带 request_id，按 (kind,convId,msgId) 配对。 */
const pendingMutations = new Map<string, PendingCall[]>();

/** 转发确认：MSG_NEW 携带 forward_from={msg_id,conv_id}，按源消息配对。 */
const pendingForwards = new Map<string, PendingCall[]>();

function forwardKey(fromConvId: number, msgId: number): string {
  return `${fromConvId}:${msgId}`;
}

function mutationKey(kind: number, convId: number, msgId: number): string {
  return `${kind}:${convId}:${msgId}`;
}

/** 登记一个等待广播确认的写操作。 */
function trackMutation(kind: number, convId: number, msgId: number, call: PendingCall): void {
  const key = mutationKey(kind, convId, msgId);
  const list = pendingMutations.get(key) ?? [];
  list.push(call);
  pendingMutations.set(key, list);
}

/** 广播到达时结掉所有等待该确认的写操作。 */
function settleMutations(kind: number, convId: number, msgId: number): void {
  const key = mutationKey(kind, convId, msgId);
  const list = pendingMutations.get(key);
  if (!list) return;
  pendingMutations.delete(key);
  for (const call of list) {
    clearTimeout(call.timer);
    for (const [rid, p] of pending) {
      if (p === call) pending.delete(rid);
    }
    call.resolve({ ok: true });
  }
}

function newRequestId(kind: string): string {
  requestSeq += 1;
  return `${kind}-${Date.now().toString(36)}-${requestSeq}`;
}

/**
 * 发起一次「请求-应答」型调用：发出帧后等待对应回执。
 * 超时 8s 后 reject，避免 UI 永远等下去。
 */
export function requestWithReply(
  kind: number,
  payload: unknown,
  options: { convId?: number; userId?: number; timeoutMs?: number } = {},
): Promise<{ ok: boolean; error?: string; body?: unknown }> {
  return new Promise((resolve, reject) => {
    if (!client || client.state !== 'open') {
      reject(new Error(tx('error.requestNotReady')));
      return;
    }
    const requestId = newRequestId(`k${kind}`);
    const timer = setTimeout(() => {
      pending.delete(requestId);
      reject(new Error(tx('error.requestTimeout')));
    }, options.timeoutMs ?? 8000);
    pending.set(requestId, {
      resolve: (body) => resolve({ ok: true, body }),
      reject,
      timer,
    });
    const ok = client.send(kind, payload, { ...options, requestId });
    if (!ok) {
      clearTimeout(timer);
      pending.delete(requestId);
      reject(new Error(tx('error.sendFailed')));
    }
  });
}

function settlePending(requestId: string, ok: boolean, error: string | undefined, body: unknown) {
  const call = pending.get(requestId);
  if (!call) return false;
  clearTimeout(call.timer);
  pending.delete(requestId);
  cleanupMutation(call);
  if (ok) call.resolve(body);
  if (!ok) {
    // 服务端原始 error 只进控制台/debug，不展示给用户。
    if (error) console.debug('[ufot] request rejected', { requestId, error });
    call.reject(new Error(tx('error.requestFailed')));
  }
  return true;
}

/** 清掉某次请求在 pendingMutations 中的登记（成功/失败/超时共用）。 */
function cleanupMutation(call: PendingCall): void {
  for (const [key, list] of pendingMutations) {
    const next = list.filter((c) => c !== call);
    if (next.length) pendingMutations.set(key, next);
    else pendingMutations.delete(key);
  }
  for (const [key, list] of pendingForwards) {
    const next = list.filter((c) => c !== call);
    if (next.length) pendingForwards.set(key, next);
    else pendingForwards.delete(key);
  }
}

/** 转发的 MSG_NEW 到达时，结掉所有等待该源消息的转发请求。 */
function settleForwards(fromConvId: number, msgId: number): void {
  const key = forwardKey(fromConvId, msgId);
  const list = pendingForwards.get(key);
  if (!list) return;
  pendingForwards.delete(key);
  for (const call of list) {
    clearTimeout(call.timer);
    for (const [rid, p] of pending) {
      if (p === call) pending.delete(rid);
    }
    call.resolve({ ok: true });
  }
}

function newClient(token: string | null): WsClient {
  return new WsClient({
    url: env.wsUrl,
    token,
    onState: (state, detail) => useConnStore.getState().setState(state, detail),
    onFrame: handleFrame,
  });
}

/** 建立连接（登出/换 token 后需重新调用）。 */
export function connectWs(token: string | null): void {
  disconnectWs();
  client = newClient(token);
  client.connect();
}

export function disconnectWs(): void {
  client?.close();
  client = null;
}

export function sendFrame(
  kind: number,
  payload?: unknown,
  options: { convId?: number; userId?: number; requestId?: string } = {},
): boolean {
  return client?.send(kind, payload, options) ?? false;
}

// 已发出但有帧 id 的在途消息：限流/ERROR 的 ack_id 能指回具体气泡。
const pendingFrames = new Map<number, { convId: number; clientMsgId: string; at: number }>();
const pendingAckTimers = new Map<string, number>();

function armPendingTimeout(convId: number, clientMsgId: string): void {
  const old = pendingAckTimers.get(clientMsgId);
  if (old) window.clearTimeout(old);
  const timer = window.setTimeout(() => {
    pendingAckTimers.delete(clientMsgId);
    const list = useMsgStore.getState().listOf(convId);
    const msg = list.find((m) => m.clientMsgId === clientMsgId);
    if (msg && msg.status === 'pending') {
      useMsgStore.getState().setStatus(convId, msg.msgId, 'failed');
    }
  }, 12_000);
  pendingAckTimers.set(clientMsgId, timer);
}

export function clearPendingAck(clientMsgId: string): void {
  const old = pendingAckTimers.get(clientMsgId);
  if (old) {
    window.clearTimeout(old);
    pendingAckTimers.delete(clientMsgId);
  }
}
function prunePendingFrames(): void {
  const cutoff = Date.now() - 30_000;
  for (const [id, v] of pendingFrames) if (v.at < cutoff) pendingFrames.delete(id);
}
function failPendingFrame(ackId: number): boolean {
  if (!ackId) return false;
  const hit = pendingFrames.get(ackId);
  if (!hit) return false;
  pendingFrames.delete(ackId);
  clearPendingAck(hit.clientMsgId);
  const list = useMsgStore.getState().listOf(hit.convId);
  const m = list.find((x) => x.clientMsgId === hit.clientMsgId);
  if (m) useMsgStore.getState().setStatus(hit.convId, m.msgId, 'failed');
  return true;
}

/** 发送一条消息（乐观发送由调用方处理）。 */
export function sendMessage(input: {
  convId: number;
  text?: string;
  media?: MediaItem[];
  replyTo?: number;
  mentions?: number[];
  clientMsgId: string;
}): boolean {
  prunePendingFrames();
  const id = client?.sendWithId(
    Kind.MSG_SEND,
    {
      clientMsgId: input.clientMsgId,
      text: input.text ?? '',
      media: input.media ?? [],
      replyTo: input.replyTo ?? 0,
      mentions: input.mentions ?? [],
    },
    { convId: input.convId },
  ) ?? 0;
  if (id > 0) {
    pendingFrames.set(id, { convId: input.convId, clientMsgId: input.clientMsgId, at: Date.now() });
    armPendingTimeout(input.convId, input.clientMsgId);
  }
  return id > 0;
}

/** 输入中指示（服务端桶为 1/s，这里自行节流）。 */
export function sendTyping(convId: number, typing: boolean): void {
  const now = Date.now();
  if (!typing) {
    typingActive = false;
    sendFrame(Kind.TYPING, { conv_id: convId, typing: false });
    return;
  }
  if (typingActive && now - typingSentAt < 1000) return;
  typingSentAt = now;
  typingActive = true;
  sendFrame(Kind.TYPING, { conv_id: convId, typing: true });
}

/** 已读 / 送达回执。 */
export function sendReceipt(convId: number, msgId: number, rtype: 0 | 1): void {
  sendFrame(
    rtype === 0 ? Kind.MSG_READ : Kind.MSG_DELIVERED,
    { msg_id: msgId, rtype },
    { convId },
  );
}

/** 补拉缺口：sinceSeq 之后的消息会以逐条 102 返回。 */
export function requestSync(convId: number, sinceSeq: number, limit = 200): Promise<{ ok: boolean; body?: unknown }> {
  // 服务端补拉结束后回 9 SYNC_RESULT（带 request_id），据此结束加载/标记失败重试。
  return requestWithReply(
    Kind.SYNC_REQUEST,
    { convId, sinceSeq, limit },
    { convId, timeoutMs: 15_000 },
  );
}

function mutationRequest(
  kind: number,
  convId: number,
  msgId: number,
  payload: unknown,
): Promise<{ ok: boolean; body?: unknown }> {
  return new Promise((resolve, reject) => {
    if (!client || client.state !== 'open') {
      reject(new Error(tx('error.requestNotReady')));
      return;
    }
    const requestId = newRequestId(`k${kind}`);
    const timer = setTimeout(() => {
      pending.delete(requestId);
      const key = mutationKey(kind, convId, msgId);
      const list = pendingMutations.get(key)?.filter((c) => c.timer !== timer);
      if (list?.length) pendingMutations.set(key, list);
      else pendingMutations.delete(key);
      reject(new Error(tx('error.requestTimeout')));
    }, 8000);
    const call: PendingCall = {
      resolve: (body) => resolve({ ok: true, body }),
      reject,
      timer,
    };
    pending.set(requestId, call);
    // 广播确认兜底：服务端成功时只发广播（无 request_id），按 msgId 配对。
    trackMutation(kind, convId, msgId, call);
    const ok = client.send(kind, payload, { convId, requestId });
    if (!ok) {
      clearTimeout(timer);
      pending.delete(requestId);
      const key = mutationKey(kind, convId, msgId);
      const list = pendingMutations.get(key)?.filter((c) => c.timer !== timer);
      if (list?.length) pendingMutations.set(key, list);
      else pendingMutations.delete(key);
      reject(new Error(tx('error.sendFailed')));
    }
  });
}

/** 撤回 / 删除。确认后由调用方提交墓碑，超时/失败回滚。 */
export function sendMutation(convId: number, msgId: number, forEveryone: boolean): Promise<{ ok: boolean; body?: unknown }> {
  const kind = forEveryone ? Kind.MSG_RECALL : Kind.MSG_DELETE;
  return mutationRequest(kind, convId, msgId, { msg_id: msgId, conv_id: convId, for_everyone: forEveryone });
}

/** 编辑消息。 */
export function sendEdit(convId: number, msgId: number, text: string): Promise<{ ok: boolean; body?: unknown }> {
  return mutationRequest(Kind.MSG_EDIT, convId, msgId, { msg_id: msgId, conv_id: convId, text });
}

/** 转发消息。转发成功是 MSG_NEW 广播（含 forward_from），按源消息配对确认。 */
export function sendForward(fromConvId: number, toConvId: number, msgId: number): Promise<{ ok: boolean; body?: unknown }> {
  return new Promise((resolve, reject) => {
    if (!client || client.state !== 'open') {
      reject(new Error(tx('error.requestNotReady')));
      return;
    }
    const requestId = newRequestId(`fwd`);
    const timer = setTimeout(() => {
      pending.delete(requestId);
      const key = forwardKey(fromConvId, msgId);
      const list = pendingForwards.get(key)?.filter((c) => c.timer !== timer);
      if (list?.length) pendingForwards.set(key, list);
      else pendingForwards.delete(key);
      reject(new Error(tx('error.requestTimeout')));
    }, 8000);
    const call: PendingCall = {
      resolve: (body) => resolve({ ok: true, body }),
      reject,
      timer,
    };
    pending.set(requestId, call);
    const key = forwardKey(fromConvId, msgId);
    pendingForwards.set(key, [...(pendingForwards.get(key) ?? []), call]);
    const ok = client.send(Kind.MSG_FORWARD, {
      msg_id: msgId,
      from_conv_id: fromConvId,
      to_conv_id: toConvId,
      forward_from: { msg_id: msgId, conv_id: fromConvId },
    }, { convId: toConvId, requestId });
    if (!ok) {
      clearTimeout(timer);
      pending.delete(requestId);
      const list = pendingForwards.get(key)?.filter((c) => c.timer !== timer);
      if (list?.length) pendingForwards.set(key, list);
      else pendingForwards.delete(key);
      reject(new Error(tx('error.sendFailed')));
    }
  });
}

/** 举报。 */
export function sendReport(targetMsg: number, reason: number, detail = ''): void {
  sendFrame(Kind.REPORT, { target_msg: targetMsg, reason, detail });
}

/** 上报在线状态。 */
export function sendPresence(status: 'online' | 'away' | 'offline'): void {
  sendFrame(Kind.PRESENCE_UPDATE, { status, at: Date.now() });
}

/** 创建会话（kind 200 → 服务端翻译为 930 op1）。convType 用 ConvType 常量。 */
export function sendCreateConversation(input: {
  title?: string;
  convType?: number;
  memberIds?: number[];
}): boolean {
  return sendFrame(Kind.CONV_CREATE, {
    title: input.title ?? '',
    convType: input.convType ?? ConvType.DIRECT,
    memberIds: input.memberIds ?? [],
  });
}

/**
 * 创建会话并等待 931 回执（带 request_id 配对）。
 * 成功时 body 是 ConvPayload（含 convId）——供新建会话对话框随后跳转。
 */
export function createConversation(input: {
  title?: string;
  convType: number;
  memberIds: number[];
}): Promise<{ ok: boolean; body?: unknown }> {
  return requestWithReply(Kind.CONV_CREATE, {
    title: input.title ?? '',
    convType: input.convType,
    memberIds: input.memberIds,
  });
}

/** 成员增删（kind 210 / 211）。 */
export function sendMemberOp(convId: number, userIds: number[], add: boolean): boolean {
  return sendFrame(add ? Kind.MEMBER_ADD : Kind.MEMBER_REMOVE, { convId, userIds }, { convId });
}

/**
 * 更新自己的资料（450 PROFILE_UPDATE）：服务端白名单字段安全合并（仅
 * displayName / avatarMediaId / bio），不再走可信的 940 op1 整行 upsert。
 * 回执为 941 IDENTITY_RESULT（request_id 配对）。
 */
export async function requestUpdateProfile(
  displayName: string,
): Promise<{ ok: boolean; body?: unknown }> {
  try {
    // 优先 450 安全白名单更新（v2.6+）。
    const res = await requestWithReply(Kind.PROFILE_UPDATE, { displayName }, { timeoutMs: 1500 });
    serverV26 = true;
    return res;
  } catch {
    // 兼容旧后端（无 450 handler）：回落 940 op1（先读整行，只改 DisplayName）。
    const uid = useAuthStore.getState().session?.user_id ?? 0;
    if (!uid) throw new Error(tx('error.requestFailed'));
    let current: Record<string, unknown> = {};
    try {
      const me = await requestGetUser(uid);
      if (me.body && typeof me.body === 'object') current = me.body as Record<string, unknown>;
    } catch {
      /* 读失败时字段用兜底值 */
    }
    const user = {
      UID: uid,
      DisplayName: displayName,
      AvatarMediaID: Number(current.AvatarMediaID ?? current.avatar_media_id ?? 0) || 0,
      Status: Number(current.Status ?? current.status ?? 0) || 0,
      CreatedAt: Number(current.CreatedAt ?? current.created_at ?? 0) || 0,
      AnonymousAt: 0,
    };
    return requestWithReply(Kind.IDENTITY_REQUEST, { op: 1, body: encodeBody(user) });
  }
}

/** 读取用户资料（kind 940 op2）。 */
export function requestGetUser(userId: number): Promise<{ ok: boolean; body?: unknown }> {
  return requestWithReply(Kind.IDENTITY_REQUEST, { op: 2, userId });
}

/** 业务 body 也是 base64(JSON)，必须走 UTF-8 安全编码（昵称/中文搜索词含非 latin1 字符时 btoa 会抛错）。 */
function encodeBody(value: unknown): string {
  return encodePayload(value ?? {});
}

/** 列出我的会话（kind 930 op7）：930 的 op 与参数都放在帧的 payload 里。 */
export function requestListMyConversations(): Promise<{ ok: boolean; body?: unknown }> {
  return requestWithReply(Kind.CONV_DATA_REQUEST, { op: 7, body: '' });
}

/** 搜索用户（kind 940 op5）：按显示名匹配，body = {query, limit}。 */
export function requestSearchUsers(query: string): Promise<{ ok: boolean; body?: unknown }> {
  return requestWithReply(Kind.IDENTITY_REQUEST, {
    op: 5,
    body: encodeBody({ query, limit: 30 }),
  });
}

/**
 * 群成员增删（kind 210/211）：服务端翻译为 930 op2/op3 并透传 request_id，
 * 所以可以用 requestWithReply 等到真实成功/失败（而不是盲发）。
 */
export function requestMemberOp(
  convId: number,
  userIds: number[],
  add: boolean,
  role = 0,
): Promise<{ ok: boolean; body?: unknown }> {
  return requestWithReply(
    add ? Kind.MEMBER_ADD : Kind.MEMBER_REMOVE,
    { convId, userIds, role: add ? role : 0 },
    { convId },
  );
}

/** 拉取群成员全量（930 op6，大群 202 快照省略成员时使用）：返回 ConvPayload。 */
export function requestListMembers(convId: number): Promise<{ ok: boolean; body?: unknown }> {
  return requestWithReply(Kind.CONV_DATA_REQUEST, { op: 6, convId }, { convId });
}

/** 设置成员角色（930 op4）：0 成员 / 1 管理员 / 2 群主。 */
export async function requestSetRole(
  convId: number,
  userIds: number[],
  role: number,
): Promise<{ ok: boolean; body?: unknown }> {
  try {
    const res = await requestWithReply(Kind.ROLE_SET, { convId, userIds, role }, { convId, timeoutMs: 1500 });
    serverV26 = true;
    return res;
  } catch {
    // 兼容旧后端：直接走 930 op4。
    return requestWithReply(
      Kind.CONV_DATA_REQUEST,
      { op: 4, convId, body: encodeBody({ convId, userIds, role }) },
      { convId },
    );
  }
}

/** 220 MUTE：设置自己在会话内的禁言截止时间（秒，0=解除）。 */
export function requestMute(
  convId: number,
  until: number,
  targetUserId = 0,
): Promise<{ ok: boolean; body?: unknown }> {
  return requestWithReply(Kind.MUTE, { convId, until, userId: targetUserId }, { convId });
}

/** 221 PIN：msgId=0 会话置顶 / >0 置顶消息。 */
export function requestPin(
  convId: number,
  msgId: number,
  pinned: boolean,
): Promise<{ ok: boolean; body?: unknown }> {
  return requestWithReply(Kind.PIN, { convId, msgId, pinned }, { convId });
}

/** 231 DRAFT：上传当前会话草稿（空串=删除）。fire-and-forget（已在本地落盘）。 */
export function sendDraft(convId: number, text: string): void {
  if (!serverV26) return;
  sendFrame(Kind.DRAFT, { convId, text }, { convId });
}

/** 111 MSG_SEARCH：会话内消息搜索（服务端成员校验后扫描最近 2000 条）。 */
export function requestSearchMessages(
  convId: number,
  query: string,
  limit = 30,
): Promise<{ ok: boolean; body?: unknown }> {
  return requestWithReply(Kind.MSG_SEARCH, { convId, query, limit }, { convId });
}

/** 451/452 BLOCK/UNBLOCK：拉黑/取消拉黑用户（回执 941）。 */
export function requestBlock(
  userId: number,
  blocked: boolean,
): Promise<{ ok: boolean; body?: unknown }> {
  return requestWithReply(blocked ? Kind.BLOCK : Kind.UNBLOCK, { userId });
}

/** 页面在后台时用浏览器通知提醒新消息（已授权时；静音会话不提醒）。 */
function notifyIncoming(convId: number, message: ChatMessage): void {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  if (typeof document === 'undefined' || !document.hidden) return;
  const conv = useConvStore.getState().conversations[convId];
  if (conv?.muted) return;
  const title = conv?.title || tx('chat.fallbackTitle', { convId });
  const body =
    message.text?.trim() ||
    (message.media?.length ? tx('msg.mediaPlaceholder') : tx('msg.empty'));
  try {
    const notification = new Notification(title, {
      body: body.length > 120 ? `${body.slice(0, 120)}…` : body,
      tag: `ufot-${convId}`,
      icon: '/icon-512.png',
    });
    notification.onclick = () => {
      window.focus();
      window.location.hash = `#/chats/${convId}`;
      notification.close();
    };
  } catch {
    /* 部分 WebView 不支持直接构造 Notification */
  }
}

function handleFrame(frame: {
  kind: number;
  convId: number;
  userId: number;
  requestId: string;
  payload: Record<string, unknown> | null;
  rawPayload: string | null;
  ackId: number;
}): void {
  const msg = useMsgStore.getState();
  const conv = useConvStore.getState();
  const ui = useUiStore.getState();

  switch (frame.kind) {
    case Kind.MSG_NEW: {
      const payload = frame.payload ?? {};
      const convId = frame.convId || Number(payload.convId ?? payload.conv_id ?? 0);
      if (!convId) break;
      const lastSeq = msg.lastSeq[convId] ?? 0;
      const seq = Number(payload.seq ?? 0);
      // seq 出现缺口 → 立刻补拉，避免丢消息。
      if (lastSeq > 0 && seq > lastSeq + 1) {
        void requestSync(convId, lastSeq).catch(() => undefined);
      }
      msg.applyNew(convId, payload);
      const newMsgId = Number(payload.msgId ?? payload.msg_id ?? 0);
      const appliedList = useMsgStore.getState().listOf(convId);
      const applied = newMsgId
        ? appliedList.find((m) => m.msgId === newMsgId)
        : appliedList[appliedList.length - 1];
      if (applied?.forwardFrom) settleForwards(applied.forwardFrom.convId, applied.forwardFrom.msgId);
      if (applied) conv.touch(convId, applied as ChatMessage);
      // 未在读这个会话（或页面在后台）时累计未读；静音会话不计数。
      const selfId = useAuthStore.getState().session?.user_id ?? 0;
      const hash = typeof location !== 'undefined' ? location.hash : '';
      const activeMatch = /^#\/chats\/(\d+)/.exec(hash);
      const viewing = Number(activeMatch?.[1] ?? 0) === convId && typeof document !== 'undefined' && !document.hidden;
      if (applied && applied.senderId !== selfId) {
        if (!viewing) useConvStore.getState().bumpUnread(convId);
        if (document.hidden) notifyIncoming(convId, applied as ChatMessage);
      }
      break;
    }
    case Kind.MSG_ACK: {
      msg.applyAck(frame.convId, frame.payload ?? {});
      const clientMsgId = String(frame.payload?.clientMsgId ?? frame.payload?.client_msg_id ?? '');
      const convId = frame.convId;
      if (convId && clientMsgId) {
        clearPendingAck(clientMsgId);
        for (const [id, v] of pendingFrames) {
          if (v.convId === convId && v.clientMsgId === clientMsgId) pendingFrames.delete(id);
        }
        const found = msg.listOf(convId).find((m) => m.clientMsgId === clientMsgId);
        if (found) conv.touch(convId, found);
      }
      break;
    }
    case Kind.MSG_READ:
    case Kind.MSG_DELIVERED: {
      const payload = frame.payload ?? {};
      const convId = frame.convId || Number(payload.conv_id ?? 0);
      // 服务端下行是 {"receipts":[{msg_id,user_id,at,rtype}]}，不是平铺字段。
      const receipts = Array.isArray(payload.receipts) ? payload.receipts : [];
      for (const receipt of receipts) {
        if (receipt && typeof receipt === 'object') msg.applyReceipt(convId, receipt as Record<string, unknown>);
      }
      break;
    }
    case Kind.MSG_DELETE:
    case Kind.MSG_RECALL:
    case Kind.MSG_EDIT: {
      const payload = frame.payload ?? {};
      const convId = frame.convId || Number(payload.conv_id ?? 0);
      const msgId = Number(payload.msg_id ?? payload.msgId ?? 0);
      // 写操作确认：下行的 106/107/108 广播可能携带 request_id（幂等重放），
      // 优先结掉等待中的 requestWithReply 调用。
      if (frame.requestId) settlePending(frame.requestId, true, undefined, payload);
      if (convId && msgId) {
        settleMutations(frame.kind, convId, msgId);
        // 服务端把 MSG_DELETE(107) 上行映射为 MSG_RECALL(108) 下行；
        // 删除方等待的是 107，因此 108 到达时两种都要结掉。
        if (frame.kind === Kind.MSG_RECALL) settleMutations(Kind.MSG_DELETE, convId, msgId);
        msg.applyTombstone(convId, msgId, true);
        if (frame.kind === Kind.MSG_EDIT && typeof payload.text === 'string') {
          msg.updateText(convId, msgId, payload.text);
        }
      }
      break;
    }
    case Kind.CONV_PAYLOAD: {
      conv.upsertFromPayload(frame.payload ?? {});
      break;
    }
    case Kind.CONV_DATA_RESULT:
    case Kind.IDENTITY_RESULT: {
      const payload = frame.payload ?? {};
      const ok = Boolean(payload.ok);
      const errorText = typeof payload.error === 'string' ? payload.error : '';
      // 请求配对只用 envelope 的 request_id：服务端 wire.DataResult 可能
      // 不带 requestId 字段，payload 里的值是不同语义（或空串）时会配不上，
      // 导致请求永远超时。envelope 是独一无二的真相源。
      const requestId = frame.requestId;
      const bodyRaw = typeof payload.body === 'string' ? payload.body : '';
      let body: unknown;
      if (bodyRaw) {
        const decoded = decodePayload(bodyRaw);
        body = decoded.payload;
      }
      // 先结掉等待中的请求（带 request_id 的那一路）。
      if (requestId && settlePending(requestId, ok, errorText, body)) break;
      // 服务端主动下发（无 request_id）：931 的 body 是会话快照，直接补进列表。
      if (ok && body && typeof body === 'object') {
        const snapshot = body as { convId?: number; items?: unknown[] };
        if (Array.isArray(snapshot.items)) {
          for (const item of snapshot.items) {
            conv.upsertFromPayload(item as Record<string, unknown>);
          }
        } else if (snapshot.convId) {
          conv.upsertFromPayload(body as Record<string, unknown>);
        }
      } else if (!ok && errorText) {
        console.debug('[ufot] data result rejected', { requestId, error: errorText });
        ui.pushToast(tx('error.operationFailed'), 'error');
      }
      break;
    }
    case Kind.WATERMARK: {
      const payload = frame.payload ?? {};
      const convId = Number(payload.convId ?? payload.conv_id ?? frame.convId ?? 0);
      if (!convId) break;
      const latest = Number(payload.latestSeq ?? payload.latest_seq ?? 0);
      const lastSeq = msg.lastSeq[convId] ?? 0;
      if (latest > lastSeq) void requestSync(convId, lastSeq).catch(() => undefined);
      break;
    }
    case Kind.TYPING: {
      const payload = frame.payload ?? {};
      const convId = Number(payload.conv_id ?? frame.convId ?? 0);
      const userId = Number(payload.user_id ?? 0);
      if (convId && userId) {
        msg.setTyping(convId, userId, Boolean(payload.typing));
      }
      break;
    }
    case Kind.PONG: {
      const clientMs = Number(frame.payload?.client_ms ?? 0);
      if (clientMs > 0) {
        useConnStore.getState().setState('open');
        useConnStore.setState({ latencyMs: Date.now() - clientMs });
      }
      break;
    }
    case Kind.RATE_LIMITED: {
      const payload = frame.payload ?? {};
      const retryAfterMs = Number(payload.retry_after_ms ?? payload.retryAfterMs ?? 500);
      // 被限流丢掉的 in-flight 消息（服务端把触发帧 id 写在 ack_id）。
      failPendingFrame(frame.ackId);
      // 技术细节只进状态诊断，不展示给用户。
      useConnStore.setState({ detail: `rate limited, retry after ${retryAfterMs}ms` });
      ui.pushToast(tx('error.rateLimited'), 'warn');
      break;
    }
    case Kind.KICKED: {
      const payload = frame.payload ?? {};
      const reason = String(payload.reason ?? '');
      useConnStore.setState({ kickedReason: reason });
      ui.pushToast(tx('error.kickedDefault'), 'error');
      void useAuthStore.getState().logout();
      break;
    }
    case Kind.ERROR: {
      const payload = frame.payload ?? {};
      const code = Number(payload.code ?? 0);
      const reason = String(payload.reason ?? '');
      useConnStore.setState({ detail: `server error ${code}: ${reason}` });
      // 请求-应答失败：先结掉等待中的 requestWithReply 调用，避免无限等到超时。
      const settled = frame.requestId
        ? settlePending(frame.requestId, false, reason, payload)
        : false;
      // 发送被服务端拒绝：不能让乐观消息永远停在 clock。
      if (code === 403 || code === 404 || code >= 4000) {
        failPendingFrame(frame.ackId);
        const convId = frame.convId || Number(payload.conv_id ?? 0);
        if (convId) {
          const list = useMsgStore.getState().listOf(convId);
          const pendings = list.filter((m) => m.status === 'pending');
          const wanted = String(payload.client_msg_id ?? payload.clientMsgId ?? '');
          const target = wanted
            ? pendings.find((m) => m.clientMsgId === wanted)
            : pendings.length === 1
              ? pendings[0]
              : undefined;
          // 多条并发 pending 且无法按 client_msg_id 关联时不动状态，避免把
          // 正确在途的消息误标 failed。
          if (target) useMsgStore.getState().setStatus(convId, target.msgId, 'failed');
        }
      }
      // 已由请求调用方处理错误时不再重复弹通用提示。
      if (!settled) {
        ui.pushToast(tx(code === 403 ? 'error.sendForbidden403' : userErrorKey(code)), 'error');
      }
      break;
    }
    case Kind.MEDIA_PRESIGN_RESULT:
    case Kind.MEDIA_THUMB: {
      serverV26 = true;
      // 301 presign 应答 / 304 thumb 应答：同一 kind 承载回复体（按 request_id 配对）。
      if (frame.requestId) {
        settlePending(frame.requestId, true, undefined, frame.payload ?? {});
      }
      break;
    }
    case Kind.MEMBER_UPDATE: {
      serverV26 = true;
      // 212 MEMBER_UPDATE：单条成员变更（与 202 快照幂等）。
      const payload = frame.payload ?? {};
      const convId = Number(payload.convId ?? payload.conv_id ?? frame.convId ?? 0);
      if (convId) conv.applyMemberUpdate(convId, payload);
      break;
    }
    case Kind.MSG_SEARCH: {
      serverV26 = true;
      // 111 MSG_SEARCH 应答：payload 本身就是搜索结果（按 request_id 配对）。
      if (frame.requestId) {
        settlePending(frame.requestId, true, undefined, frame.payload ?? {});
      }
      break;
    }
    case Kind.ANNOUNCE: {
      serverV26 = true;
      const p = frame.payload ?? {};
      const text = String(p.text ?? '');
      const title = String(p.title ?? '');
      if (text || title) {
        ui.setServiceNotice({
          kind: 'announce',
          title,
          text,
          level: String(p.level ?? 'info'),
        });
      }
      break;
    }
    case Kind.MAINTENANCE: {
      serverV26 = true;
      const p = frame.payload ?? {};
      const text = String(p.message ?? p.text ?? '');
      if (text) {
        ui.setServiceNotice({
          kind: 'maintenance',
          text,
          beginAt: Number(p.begin_at ?? p.beginAt ?? 0) || undefined,
          endAt: Number(p.end_at ?? p.endAt ?? 0) || undefined,
        });
      }
      break;
    }
    case Kind.RESUME_RESULT:
    case Kind.SYNC_RESULT: {
      serverV26 = true;
      // 6/8 的终态帧：配对等待中的 requestSync；payload 带补拉范围。
      if (frame.requestId) settlePending(frame.requestId, true, undefined, frame.payload ?? {});
      break;
    }
    default:
      // 未知 kind 静默忽略：服务端会继续扩展号段。
      break;
  }
}

/** 930 op11：会话内置顶消息列表（成员校验）。 */
export async function requestListPins(convId: number): Promise<number[]> {
  const res = await requestWithReply(Kind.CONV_DATA_REQUEST, { op: 11, convId }, { convId });
  const body = (res.body ?? {}) as Record<string, unknown>;
  const items = Array.isArray(body.items) ? body.items : [];
  return items
    .map((it) => Number((it as Record<string, unknown>).msgId ?? 0))
    .filter((id) => Number.isInteger(id) && id > 0);
}

/** 940 op6（数据层拦截）：当前账号的黑名单 uid 列表。 */
export async function requestListBlocks(): Promise<number[]> {
  const res = await requestWithReply(Kind.IDENTITY_REQUEST, { op: 6 });
  const body = (res.body ?? {}) as Record<string, unknown>;
  const items = Array.isArray(body.items) ? body.items : [];
  return items.map(Number).filter((id) => Number.isInteger(id) && id > 0);
}

/** 300 MEDIA_PRESIGN_REQUEST → 301 MEDIA_PRESIGN_RESULT。 */
export function requestMediaPresign(
  mime: string,
  size: number,
  name = '',
): Promise<{ ok: boolean; body?: unknown }> {
  return requestWithReply(Kind.MEDIA_PRESIGN_REQUEST, { mime, size, name });
}

/** 302 MEDIA_READY：上传完成后确认媒资就绪（931 回执配对）。 */
export async function sendMediaReady(mediaId: string): Promise<boolean> {
  try {
    const res = await requestWithReply(Kind.MEDIA_READY, { mediaId });
    return res.ok;
  } catch {
    return false;
  }
}

/** 303 MEDIA_EXPIRE：放弃未使用的 presign 预约。 */
export function expireMedia(mediaId: string): Promise<{ ok: boolean; body?: unknown }> {
  return requestWithReply(Kind.MEDIA_EXPIRE, { mediaId });
}

/** 304 MEDIA_THUMB：读取缩略图/波形元数据（仅所有者）。 */
export function requestMediaThumb(mediaId: string): Promise<{ ok: boolean; body?: unknown }> {
  return requestWithReply(Kind.MEDIA_THUMB, { mediaId });
}
