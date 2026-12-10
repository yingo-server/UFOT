/**
 * 草稿：按会话把未发送文本落到 localStorage，切会话/刷新不丢。
 * 存储失败（隐私模式、配额）时静默降级为内存内行为，不影响发送。
 */

const PREFIX = 'ufot.draft.';

export function loadDraft(convId: number): string {
  try {
    return localStorage.getItem(`${PREFIX}${convId}`) ?? '';
  } catch {
    return '';
  }
}

export function saveDraft(convId: number, text: string): void {
  try {
    if (text) localStorage.setItem(`${PREFIX}${convId}`, text);
    else localStorage.removeItem(`${PREFIX}${convId}`);
  } catch {
    /* 忽略：草稿是增强能力，不是发送链路的一部分。 */
  }
}

export function clearDraft(convId: number): void {
  saveDraft(convId, '');
}
