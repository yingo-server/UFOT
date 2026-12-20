/**
 * 会话状态。
 *
 * 数据来源：
 *  1) 930 op7「列出我的会话」——进应用/刷新时主动拉一次（权威来源）；
 *  2) WS kind 202 CONV_PAYLOAD —— 成员变更时的增量推送；
 *  3) 收到 102 消息时补一个会话条目（此前会话没被列举到的情况）。
 * 置顶/静音是客户端本地偏好（服务端没有这个概念），持久化在 localStorage。
 */

import { create } from 'zustand';
import type { ChatMessage, Conversation } from '@/core/domain/types';

const PREFS_KEY = 'ufot.conv.prefs';

interface ConvPrefs {
  pinned: number[];
  muted: number[];
}

function loadPrefs(): ConvPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return { pinned: [], muted: [] };
    const parsed = JSON.parse(raw) as ConvPrefs;
    return { pinned: parsed.pinned ?? [], muted: parsed.muted ?? [] };
  } catch {
    return { pinned: [], muted: [] };
  }
}

function savePrefs(prefs: ConvPrefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* 忽略 */
  }
}

/** 服务端 ConvPayload → 前端 Conversation。 */
export function conversationFromPayload(payload: Record<string, unknown>): Conversation | null {
  const convId = Number(payload.convId ?? payload.conv_id ?? 0);
  if (!convId) return null;
  const members = Array.isArray(payload.members) ? payload.members : [];
  return {
    convId,
    title: typeof payload.title === 'string' ? payload.title : '',
    convType: Number(payload.convType ?? payload.conv_type ?? 0),
    createdAt: Number(payload.createdAt ?? payload.created_at ?? 0),
    members: members.map((m) => {
      const rec = (m ?? {}) as Record<string, unknown>;
      return {
        userId: Number(rec.userId ?? rec.user_id ?? 0),
        role: Number(rec.role ?? 0),
        joinedAt: Number(rec.joinedAt ?? 0),
        mutedUntil: Number(rec.mutedUntil ?? 0),
      };
    }),
    memberCount: Number(payload.memberCount ?? 0) || undefined,
    membersOmitted: Boolean(payload.membersOmitted),
    version: Number(payload.version ?? 0) || undefined,
    lastSeq: Number(payload.lastSeq ?? 0) || undefined,
    unread: Number(payload.unread ?? 0) || undefined,
    pinnedServer: payload.pinned === true ? true : undefined,
  };
}

interface ConvState {
  conversations: Record<number, Conversation>;
  order: number[];
  loading: boolean;
  error: string | null;
  /** 是否已成功拉取过完整列表（决定空态文案） */
  loaded: boolean;
  query: string;

  replaceAll: (conversations: Conversation[]) => void;
  upsertFromPayload: (payload: Record<string, unknown>) => void;
  touch: (convId: number, message: ChatMessage) => void;
  setQuery: (query: string) => void;
  togglePinned: (convId: number) => void;
  toggleMuted: (convId: number) => void;
  clearUnread: (convId: number) => void;
  bumpUnread: (convId: number) => void;
  applyMemberAdd: (convId: number, userIds: number[], role: number) => void;
  applyMemberRemove: (convId: number, userIds: number[]) => void;
  applyMemberRole: (convId: number, userIds: number[], role: number) => void;
  /** 212 MEMBER_UPDATE 单条成员变更（add/remove/role）。 */
  applyMemberUpdate: (convId: number, payload: Record<string, unknown>) => void;
  applyMemberMute: (convId: number, userId: number, until: number) => void;
  visible: () => Conversation[];
}

export const useConvStore = create<ConvState>((set, get) => {
  // 每次应用偏好都重新读 localStorage：否则初始闭包里的 prefs 会覆盖运行期的置顶/静音变更。
  const applyPrefs = (conv: Conversation): Conversation => {
    const prefs = loadPrefs();
    const serverPinned = conv.pinnedServer ?? (conv.convId ? get().conversations[conv.convId]?.pinnedServer : undefined);
    return {
      ...conv,
      pinned: Boolean(serverPinned) || prefs.pinned.includes(conv.convId),
      muted: prefs.muted.includes(conv.convId) || Boolean(conv.muted),
    };
  };

  return {
    conversations: {},
    order: [],
    loading: false,
    error: null,
    loaded: false,
    query: '',

    replaceAll(conversations) {
      const next: Record<number, Conversation> = {};
      for (const conv of conversations) next[conv.convId] = applyPrefs(conv);
      set({
        conversations: next,
        order: conversations.map((c) => c.convId),
        loaded: true,
      });
    },

    upsertFromPayload(payload) {
      const parsed = conversationFromPayload(payload);
      if (!parsed) return;
      const current = get().conversations[parsed.convId];
      // 只覆盖「本次载荷实际带了」的字段：202 的 memberUpdate 快照只有
      // convId/members/version/lastSeq，不带 convType/title；若直接展开
      // 会把 convType 覆盖成 0、memberCount 覆盖成 undefined（群聊被看成单聊）。
      const patch: Partial<Conversation> = {};
      for (const [key, value] of Object.entries(parsed)) {
        if (value !== undefined) (patch as Record<string, unknown>)[key] = value;
      }
      const merged = applyPrefs({
        ...(current ?? ({} as Conversation)),
        ...patch,
        convId: parsed.convId,
        convType: parsed.convType || current?.convType || 0,
        createdAt: parsed.createdAt || current?.createdAt || 0,
        // 标题/成员列表不因增量事件变空
        title: parsed.title || current?.title || '',
        members: parsed.members.length > 0 ? parsed.members : (current?.members ?? []),
      });
      const order = get().order.includes(merged.convId)
        ? get().order
        : [merged.convId, ...get().order];
      set({
        conversations: { ...get().conversations, [merged.convId]: merged },
        order,
        loaded: true,
      });
    },

    touch(convId, message) {
      const current = get().conversations[convId];
      if (!current) {
        get().upsertFromPayload({ convId, title: '', convType: 0 });
        const created = get().conversations[convId];
        if (!created) return;
        set({
          conversations: {
            ...get().conversations,
            [convId]: { ...created, lastMessage: message, lastActivity: message.sentAt },
          },
        });
        return;
      }
      const prev = current.lastActivity ?? 0;
      // 补拉的历史消息（更早）不得把会话预览倒退到旧消息。
      if (message.sentAt < prev) return;
      set({
        conversations: {
          ...get().conversations,
          [convId]: { ...current, lastMessage: message, lastActivity: message.sentAt },
        },
      });
    },

    setQuery(query) {
      set({ query });
    },

    togglePinned(convId) {
      const prefsNow = loadPrefs();
      const pinned = prefsNow.pinned.includes(convId)
        ? prefsNow.pinned.filter((id) => id !== convId)
        : [...prefsNow.pinned, convId];
      savePrefs({ ...prefsNow, pinned });
      const conv = get().conversations[convId];
      if (conv) {
        const next = pinned.includes(convId);
        set({
          conversations: {
            ...get().conversations,
            [convId]: { ...conv, pinned: next, pinnedServer: next },
          },
        });
      }
    },

    toggleMuted(convId) {
      const prefsNow = loadPrefs();
      const muted = prefsNow.muted.includes(convId)
        ? prefsNow.muted.filter((id) => id !== convId)
        : [...prefsNow.muted, convId];
      savePrefs({ ...prefsNow, muted });
      const conv = get().conversations[convId];
      if (conv) {
        set({
          conversations: {
            ...get().conversations,
            [convId]: { ...conv, muted: muted.includes(convId) },
          },
        });
      }
    },

    clearUnread(convId) {
      const current = get().conversations[convId];
      if (!current || !current.unread) return;
      set({
        conversations: {
          ...get().conversations,
          [convId]: { ...current, unread: 0 },
        },
      });
    },

    bumpUnread(convId) {
      const current = get().conversations[convId];
      if (!current) return;
      // 静音只关通知/声音，仍要累计未读（低强调显示），否则静音会话的新消息完全不可见。
      set({
        conversations: {
          ...get().conversations,
          [convId]: { ...current, unread: (current.unread ?? 0) + 1 },
        },
      });
    },

    applyMemberAdd(convId, userIds, role) {
      const current = get().conversations[convId];
      if (!current) return;
      const existing = new Set(current.members.map((m) => m.userId));
      const added = userIds
        .filter((uid) => uid > 0 && !existing.has(uid))
        .map((userId) => ({ userId, role, joinedAt: Date.now(), mutedUntil: 0 }));
      if (!added.length) return;
      set({
        conversations: {
          ...get().conversations,
          [convId]: {
            ...current,
            members: [...current.members, ...added],
            memberCount: (current.memberCount ?? current.members.length) + added.length,
          },
        },
      });
    },

    applyMemberRemove(convId, userIds) {
      const current = get().conversations[convId];
      if (!current) return;
      const drop = new Set(userIds);
      const next = current.members.filter((m) => !drop.has(m.userId));
      if (next.length === current.members.length) return;
      set({
        conversations: {
          ...get().conversations,
          [convId]: {
            ...current,
            members: next,
            memberCount: Math.max(next.length, (current.memberCount ?? current.members.length) - (current.members.length - next.length)),
          },
        },
      });
    },

    applyMemberRole(convId, userIds, role) {
      const current = get().conversations[convId];
      if (!current) return;
      const targets = new Set(userIds);
      const next = current.members.map((m) =>
        targets.has(m.userId) ? { ...m, role } : m,
      );
      set({
        conversations: {
          ...get().conversations,
          [convId]: { ...current, members: next },
        },
      });
    },

    applyMemberUpdate(convId, payload) {
      const current = get().conversations[convId];
      const raw = payload as {
        op?: unknown;
        member?: { userId?: unknown; user_id?: unknown; role?: unknown; joinedAt?: unknown; mutedUntil?: unknown };
        byUserId?: unknown;
      };
      const op = String(raw.op ?? '');
      const m = raw.member;
      const userId = Number(m?.userId ?? m?.user_id ?? 0);
      if (!current || !userId) return;
      const role = Number(m?.role ?? 0);
      const joinedAt = Number(m?.joinedAt ?? 0);
      const mutedUntil = Number(m?.mutedUntil ?? 0);
      let next: Conversation['members'] = current.members;
      if (op === 'remove') {
        next = current.members.filter((x) => x.userId !== userId);
      } else if (op === 'role') {
        next = current.members.map((x) => (x.userId === userId ? { ...x, role } : x));
      } else if (op === 'add') {
        next = current.members.some((x) => x.userId === userId)
          ? current.members.map((x) =>
              x.userId === userId ? { ...x, role, joinedAt: joinedAt || x.joinedAt, mutedUntil } : x,
            )
          : [...current.members, { userId, role, joinedAt, mutedUntil }];
      } else {
        return;
      }
      const removed = current.members.length - next.length;
      set({
        conversations: {
          ...get().conversations,
          [convId]: {
            ...current,
            members: next,
            memberCount:
              op === 'add' && current.members.length === next.length
                ? current.memberCount
                : Math.max(next.length, (current.memberCount ?? current.members.length) - removed),
          },
        },
      });
    },

    applyMemberMute(convId, userId, until) {
      const current = get().conversations[convId];
      if (!current) return;
      set({
        conversations: {
          ...get().conversations,
          [convId]: {
            ...current,
            members: current.members.map((m) => (m.userId === userId ? { ...m, mutedUntil: until } : m)),
          },
        },
      });
    },

    visible() {
      const { conversations, order, query } = get();
      const keyword = query.trim().toLowerCase();
      const list = order
        .map((id) => conversations[id])
        .filter((conv): conv is Conversation => Boolean(conv));
      const filtered = keyword
        ? list.filter(
            (conv) =>
              conv.title.toLowerCase().includes(keyword) ||
              conv.lastMessage?.text?.toLowerCase().includes(keyword),
          )
        : list;
      return [...filtered].sort((a, b) => {
        if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
        const aTime = a.lastActivity ?? a.lastSeq ?? 0;
        const bTime = b.lastActivity ?? b.lastSeq ?? 0;
        return bTime - aTime;
      });
    },
  };
});
