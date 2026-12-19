/**
 * 用户资料缓存：成员 user_id → 显示名（940 op2）。
 *
 * 群聊需要给每条消息标注发送者、单聊标题需要展示对方名字；
 * 这些名字都只能由 940 IDENTITY_REQUEST op2 读取。调用方只负责给一组 id，
 * 这里去重、并发拉取，失败不缓存（下次 ensure 可重试），UI 用 userId 兜底。
 */

import { create } from 'zustand';
import { requestGetUser } from './bridge';

interface ProfileState {
  /** userId → display_name（空串表示服务端没给名字，不展示） */
  names: Record<number, string>;
  /** 正在请求中的 userId */
  pending: Record<number, true>;
  ensure: (ids: readonly number[]) => void;
  nameOf: (userId: number) => string | undefined;
}

export const useProfileStore = create<ProfileState>((set, get) => ({
  names: {},
  pending: {},

  ensure(ids) {
    const { names, pending } = get();
    const missing: number[] = [];
    for (const raw of ids) {
      const id = Number(raw);
      if (!Number.isInteger(id) || id <= 0) continue;
      if (id in names || pending[id] || missing.includes(id)) continue;
      missing.push(id);
    }
    if (!missing.length) return;
    set({ pending: { ...get().pending, ...Object.fromEntries(missing.map((id) => [id, true])) } });
    for (const id of missing) {
      requestGetUser(id)
        .then((res) => {
          const body = (res.body ?? {}) as Record<string, unknown>;
          const display =
            typeof body.display_name === 'string'
              ? body.display_name
              : typeof body.displayName === 'string'
                ? body.displayName
                : '';
          set({ names: { ...get().names, [id]: display } });
        })
        .catch(() => {
          // 失败不缓存：下次 ensure 仍会重试；UI 继续用兜底文案。
        })
        .finally(() => {
          const next = { ...get().pending };
          delete next[id];
          set({ pending: next });
        });
    }
  },

  nameOf(userId) {
    const name = get().names[userId];
    return name ? name : undefined;
  },
}));
