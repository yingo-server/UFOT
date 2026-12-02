/**
 * 会话标题人类化：优先 title，其次成员 user_id（视为邮箱前缀时展示前缀@…），
 * 最后才退回「会话 N」。避免把数据库 ID 直接糊给用户。
 */
import type { Conversation } from '@/core/domain/types';
import { t } from '@/core/i18n/messages';

export function conversationTitle(conv: Conversation | undefined, convId: number): string {
  if (conv?.title) return conv.title;
  const first = conv?.members?.[0];
  if (first?.userId) {
    const raw = String(first.userId);
    // 后端 user_id 可能是邮箱前缀或数字；数字则「前缀@…」无意义，直接走兜底。
    if (!/^\d+$/.test(raw)) return `${raw}@…`;
  }
  return t('chat.fallbackTitle', { convId });
}
