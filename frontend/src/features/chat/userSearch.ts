/**
 * 用户搜索（940 op5）：按显示名模糊匹配。
 * 响应 body = { Items: [{ UID, DisplayName, ... }] }（Go store.User 字段名），
 * 兼容 snake/camel 写法；空显示名时回退「用户 {id}」。
 */

import { requestSearchUsers } from '@/core/store/bridge';
import { t } from '@/core/i18n/messages';

export interface UserHit {
  userId: number;
  displayName: string;
}

export async function searchUsers(query: string): Promise<UserHit[]> {
  const res = await requestSearchUsers(query);
  const body = (res.body ?? {}) as Record<string, unknown>;
  const raw = Array.isArray(body.Items)
    ? body.Items
    : Array.isArray(body.items)
      ? body.items
      : [];
  const hits: UserHit[] = [];
  for (const item of raw) {
    const rec = (item ?? {}) as Record<string, unknown>;
    const userId = Number(rec.UID ?? rec.uid ?? rec.userId ?? rec.user_id ?? 0);
    if (!Number.isInteger(userId) || userId <= 0) continue;
    const rawName = rec.DisplayName ?? rec.display_name ?? rec.displayName;
    const displayName =
      typeof rawName === 'string' && rawName.trim()
        ? rawName.trim()
        : t('msg.senderN', { id: userId });
    hits.push({ userId, displayName });
  }
  return hits;
}
