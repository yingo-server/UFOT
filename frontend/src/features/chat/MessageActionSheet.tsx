/**
 * 消息操作面板（移动端）：长按消息从底部弹出，替代 hover 工具条。
 * 交互借鉴聊天参考实现的长按 + 触感反馈 + 遮罩点击关闭，
 * 视觉沿用 UFOT 的 surface 色阶与 6px 圆角。
 */

import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { t } from '@/core/i18n/messages';
import { Icon } from '@/ui/primitives/Icon';
import type { IconName } from '@/ui/primitives/Icon';
import { useUiStore } from '@/core/store/ui';
import { copyText } from './clipboard';
import { formatTime } from './timeUtil';
import type { ChatMessage } from '@/core/domain/types';

interface SheetAction {
  key: string;
  icon: IconName;
  label: string;
  danger?: boolean;
  run: () => void;
}

export interface MessageActionSheetProps {
  message: ChatMessage;
  mine: boolean;
  onClose: () => void;
  onReply: () => void;
  onEdit: () => void;
  onForward: () => void;
  onRecall: () => void;
  pinned?: boolean;
  onTogglePin?: () => void;
}

export function MessageActionSheet({
  message,
  mine,
  onClose,
  onReply,
  onEdit,
  onForward,
  onRecall,
  pinned,
  onTogglePin,
}: MessageActionSheetProps) {
  const firstRef = useRef<HTMLButtonElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const pushToast = useUiStore((s) => s.pushToast);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    firstRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const root = sheetRef.current;
      if (!root) return;
      const nodes = Array.from(root.querySelectorAll<HTMLElement>('button:not([disabled])'));
      if (!nodes.length) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      previous?.focus?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const copy = async (withTime: boolean) => {
    const time = formatTime(message.sentAt);
    const who = mine ? t('msg.you') : t('msg.senderN', { id: message.senderId });
    const text = withTime ? `[${time}] ${who}: ${message.text}` : message.text;
    const ok = await copyText(text);
    pushToast(ok ? t('msg.copied') : t('msg.copyFailed'), ok ? 'info' : 'error');
  };

  const actions: SheetAction[] = [];
  if (message.text && !message.tombstone) {
    actions.push({ key: 'copy', icon: 'copy', label: t('msg.copy'), run: () => void copy(false) });
    actions.push({ key: 'copyTs', icon: 'copy', label: t('msg.copyWithTime'), run: () => void copy(true) });
  }
  if (!message.tombstone) {
    actions.push({ key: 'reply', icon: 'reply', label: t('msg.action.reply'), run: onReply });
    actions.push({ key: 'forward', icon: 'forward', label: t('msg.action.forward'), run: onForward });
  }
  if (!message.tombstone && onTogglePin) {
    actions.push({
      key: 'pin',
      icon: pinned ? 'pinOff' : 'pin',
      label: pinned ? t('chat.unpinMessage') : t('chat.pinMessage'),
      run: onTogglePin,
    });
  }
  if (mine && !message.tombstone) {
    if (message.text) actions.push({ key: 'edit', icon: 'edit', label: t('msg.action.edit'), run: onEdit });
    actions.push({ key: 'recall', icon: 'undo', label: t('msg.action.recall'), danger: true, run: onRecall });
  }
  actions.push({ key: 'cancel', icon: 'close', label: t('common.cancel'), run: () => undefined });

  return createPortal(
    <div
      className="uf-sheet-overlay"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="uf-sheet" ref={sheetRef} role="dialog" aria-modal="true" aria-label={t('msg.actions')}>
        <div className="uf-sheet__handle" aria-hidden="true" />
        <div className="uf-sheet__preview break-anywhere">
          {message.tombstone ? t('msg.tombstone') : message.text || t('msg.mediaPlaceholder')}
        </div>
        {actions.map((action, index) => (
          <button
            key={action.key}
            ref={index === 0 ? firstRef : undefined}
            type="button"
            className={`uf-sheet__item ${action.danger ? 'uf-sheet__item--danger' : ''}`}
            onClick={() => {
              onClose();
              action.run();
            }}
          >
            <Icon name={action.icon} size="sm" />
            <span>{action.label}</span>
          </button>
        ))}
      </div>
    </div>,
    document.body,
  );
}
