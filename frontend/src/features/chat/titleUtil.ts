/**
 * 会话标题人类化：
 *  1) 有 title 用 title；
 *  2) 单聊：显示「对方」的显示名（940 资料），没有则「用户 N」——绝不显示自己的名字；
 *  3) 群聊无标题：显示成员数；
 *  4) 最后才退回「会话 N」。
 */
import type { Conversation } from '@/core/domain/types';
import { ConvType } from '@/core/domain/conv';
import { useProfileStore } from '@/core/store/profiles';
import { t } from '@/core/i18n/messages';

/** 用户展示名：优先资料里的 display_name，其次「用户 N」。 */
export function userLabel(userId: number): string {
  const name = useProfileStore.getState().nameOf(userId);
  if (name) return name;
  return t('msg.senderN', { id: userId });
}

export function conversationTitle(
  conv: Conversation | undefined,
  convId: number,
  selfId = 0,
): string {
  if (conv?.title) return conv.title;
  const members = conv?.members ?? [];
  const isDirect = conv?.convType === ConvType.DIRECT || (conv?.convType !== ConvType.GROUP && members.length <= 2);
  if (isDirect) {
    const other = members.find((m) => m.userId && m.userId !== selfId);
    if (other) return userLabel(other.userId);
  }
  if (conv?.convType === ConvType.GROUP && (conv.memberCount ?? members.length) > 0) {
    return t('chat.memberCount', { n: conv.memberCount ?? members.length });
  }
  return t('chat.fallbackTitle', { convId });
}

/** 会话列表预览：把 Markdown 压成一行纯文本（去掉代码块围栏与强调符号）。 */
export function previewText(text: string): string {
  const plain = text
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}(?:[-*+]|\d+\.)\s+/gm, '')
    .replace(/[*_~>#]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return plain;
}
