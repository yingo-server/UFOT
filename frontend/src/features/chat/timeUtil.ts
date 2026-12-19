/**
 * 统一时间格式化：基于 Intl.DateTimeFormat，避免手写零填充与跨平台差异。
 * 同一会话内的多语言切换由 messages.ts 的 getLang() 驱动。
 */
import { getLang, t } from '@/core/i18n/messages';

const timeFmtCache = new Map<string, Intl.DateTimeFormat>();
const dayFmtCache = new Map<string, Intl.DateTimeFormat>();

function locale(): string {
  return getLang() === 'zh' ? 'zh-CN' : 'en-US';
}

/** 消息时间：HH:mm（24 小时制）。 */
export function formatTime(ts: number): string {
  const loc = locale();
  let fmt = timeFmtCache.get(loc);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(loc, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    timeFmtCache.set(loc, fmt);
  }
  return fmt.format(new Date(ts));
}

function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/**
 * 消息日期分隔：今天/昨天用文案，同年用「M月D日」/「M/D」，跨年带年份。
 * 跨天消息靠此返回不同字符串，从而显示日期分隔。
 */
export function formatDay(ts: number): string {
  const date = new Date(ts);
  const today = new Date();
  if (isSameDay(date, today)) return t('chat.today');
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (isSameDay(date, yesterday)) return t('chat.yesterday');
  const loc = locale();
  const sameYear = date.getFullYear() === today.getFullYear();
  const key = `${loc}-${sameYear ? 'y' : 'f'}`;
  let fmt = dayFmtCache.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(loc,
      sameYear
        ? { month: 'numeric', day: 'numeric' }
        : { year: 'numeric', month: 'numeric', day: 'numeric' },
    );
    dayFmtCache.set(key, fmt);
  }
  return fmt.format(date);
}

/** 会话列表时间（紧凑）：今天 HH:mm / 昨天 / 同年 M/D / 跨年 YYYY/M/D。 */
export function formatListTime(ts: number): string {
  const date = new Date(ts);
  const today = new Date();
  if (isSameDay(date, today)) return formatTime(ts);
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (isSameDay(date, yesterday)) return t('chat.yesterday');
  const loc = locale();
  const sameYear = date.getFullYear() === today.getFullYear();
  let fmt = dayFmtCache.get(`${loc}-list-${sameYear ? 'y' : 'f'}`);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(loc,
      sameYear ? { month: 'numeric', day: 'numeric' } : { year: '2-digit', month: 'numeric', day: 'numeric' },
    );
    dayFmtCache.set(`${loc}-list-${sameYear ? 'y' : 'f'}`, fmt);
  }
  return fmt.format(date);
}
