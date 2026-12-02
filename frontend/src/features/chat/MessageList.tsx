/** 消息流：按天分组、气泡、媒体预览、状态标记、消息操作。 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { t } from '@/core/i18n/messages';
import { fetchMediaBlob } from '@/core/domain/media';
import type { MediaItem } from '@/core/domain/types';
import { Icon } from '@/ui/primitives/Icon';
import { IconButton } from '@/ui/primitives/controls';
import { useReplyStore } from './replyStore';
import { formatDay, formatTime } from './timeUtil';
import type { ChatMessage } from '@/core/domain/types';

function statusIcon(status: ChatMessage['status']) {
  if (status === 'failed') return <Icon name="warning" size="sm" style={{ color: 'var(--red)' }} />;
  if (status === 'pending') return <Icon name="clock" size="sm" />;
  if (status === 'delivered') return <Icon name="check" size="sm" />;
  if (status === 'read') return <Icon name="checkDouble" size="sm" />;
  return null;
}

/** 图片消息：fetch + blob URL（跨源部署必须带 Authorization），加载中骨架，失败降级文件名。 */
function MediaPreview({ media }: { media: MediaItem }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const isImage = media.mtype === 1;

  useEffect(() => {
    if (!isImage) return;
    let revoked = false;
    let objectUrl: string | null = null;
    setUrl(null);
    setFailed(false);
    fetchMediaBlob(media.mediaId)
      .then((blob) => {
        if (revoked) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => {
        if (!revoked) setFailed(true);
      });
    return () => {
      revoked = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [media.mediaId, isImage]);

  if (!isImage) {
    return (
      <div className="uf-media__item">
        <Icon name={media.mtype === 2 ? 'mic' : 'file'} size="lg" />
        <span className="uf-faint truncate">{media.name ?? media.mediaId}</span>
      </div>
    );
  }
  if (failed) {
    return (
      <div className="uf-media__item">
        <Icon name="image" size="lg" />
        <span className="uf-faint truncate">{media.name ?? media.mediaId}</span>
      </div>
    );
  }
  if (!url) {
    return <div className="uf-media__item uf-media__item--loading" aria-label={t('common.imagePlaceholder')} />;
  }
  return (
    <img
      className="uf-media__image"
      src={url}
      alt={media.name ?? t('common.imagePlaceholder')}
      loading="lazy"
      onError={() => setFailed(true)}
    />
  );
}

/** 消息操作菜单：默认隐藏，hover / 长按 500ms 显示。 */
function MessageActions({
  onReply,
  onEdit,
  onForward,
  onDelete,
  onRecall,
}: {
  onReply: () => void;
  onEdit: () => void;
  onForward: () => void;
  onDelete: () => void;
  onRecall: () => void;
}) {
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = () => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  };
  useEffect(() => clearTimer, []);

  const startLongPress = () => {
    clearTimer();
    timer.current = setTimeout(() => setOpen(true), 500);
  };

  return (
    <span
      className={`uf-bubble__actions ${open ? 'uf-bubble__actions--open' : ''}`}
      onPointerDown={startLongPress}
      onPointerUp={clearTimer}
      onPointerLeave={() => { clearTimer(); setOpen(false); }}
      onFocus={() => setOpen(true)}
      onBlur={(event) => {
        // 焦点离开整个操作组时收起（键盘可达：Tab 进入即展开，全部离开即收起）。
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
      role="toolbar"
      aria-label={t('msg.actions')}
      aria-expanded={open}
    >
      <IconButton icon="reply" label={t('msg.action.reply')} size="sm" onClick={onReply} />
      <IconButton icon="edit" label={t('msg.action.edit')} size="sm" onClick={onEdit} />
      <IconButton icon="forward" label={t('msg.action.forward')} size="sm" onClick={onForward} />
      <IconButton icon="trash" label={t('msg.action.delete')} size="sm" danger onClick={onDelete} />
      <IconButton icon="warning" label={t('msg.action.recall')} size="sm" danger onClick={onRecall} />
    </span>
  );
}

export interface MessageListProps {
  messages: ChatMessage[];
  currentUserId: number;
  onRecall: (msgId: number) => void;
  onDelete: (msgId: number) => void;
  onForward: (msgId: number) => void;
  onEdit: (msgId: number, text: string) => void;
  onRetry: (msgId: number) => void;
}

export function MessageList({
  messages,
  currentUserId,
  onRecall,
  onDelete,
  onForward,
  onEdit,
  onRetry,
}: MessageListProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const reduceMotion =
    typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  // 初次加载与新消息：贴底（reduce-motion 下不自动滚动，避免前庭不适）。
  useLayoutEffect(() => {
    const node = scrollRef.current;
    if (!node || !atBottom) return;
    if (reduceMotion) return;
    node.scrollTop = node.scrollHeight;
  }, [messages, atBottom, reduceMotion]);

  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    const onScroll = () => {
      const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
      setAtBottom(distance < 80);
    };
    node.addEventListener('scroll', onScroll, { passive: true });
    return () => node.removeEventListener('scroll', onScroll);
  }, []);

  const setReplyTo = useReplyStore((s) => s.setReplyTo);
  // msgId 索引：替代 map 内 O(n²) find。
  const byId = new Map(messages.map((m) => [m.msgId, m]));
  let lastDay = '';

  // 新消息哨兵：只播报"最新一条非本人消息"，避免 200 条历史一次性灌给读屏。
  const latestIncoming = [...messages].reverse().find((m) => m.senderId !== currentUserId);
  const liveAnnouncement = latestIncoming
    ? t('msg.newIncoming', { text: latestIncoming.tombstone ? t('msg.tombstone') : latestIncoming.text })
    : '';

  return (
    <div className="uf-msglist" ref={scrollRef} role="log">
      <div className="sr-only" role="status" aria-live="polite">
        {liveAnnouncement}
      </div>
      {!atBottom ? (
        <button
          type="button"
          className="uf-jump"
          onClick={() => {
            const node = scrollRef.current;
            if (node) node.scrollTop = node.scrollHeight;
          }}
        >
          <Icon name="back" size="sm" />
          {t('msg.jumpToLatest')}
        </button>
      ) : null}

      {messages.length === 0 ? (
        <div className="uf-empty">
          <Icon name="chat" size="lg" className="uf-empty__icon" />
          <span className="uf-faint">{t('msg.empty')}</span>
        </div>
      ) : null}

      {messages.map((message) => {
        const day = formatDay(message.sentAt);
        const showDay = day !== lastDay;
        lastDay = day;
        const mine = message.senderId === currentUserId;
        const reply = message.replyTo !== undefined ? byId.get(message.replyTo) : undefined;
        // 稳定 key：乐观消息用 clientMsgId，ACK 后 msgId 变化也不会重建 DOM。
        const key = message.clientMsgId || `m-${message.msgId}`;

        return (
          <div key={key}>
            {showDay ? <div className="uf-daysep">{day}</div> : null}
            <div className={`uf-bubble-row ${mine ? 'uf-bubble-row--mine' : ''}`}>
              {!mine ? <span className="uf-bubble-row__spacer" /> : null}
              <div className={`uf-bubble ${mine ? 'uf-bubble--mine' : ''} ${message.tombstone ? 'uf-bubble--tomb' : ''}`}>
                {reply ? (
                  <div className="uf-quote">
                    <span className="uf-quote__text truncate">{reply.text || t('common.imagePlaceholder')}</span>
                  </div>
                ) : null}

                {message.media?.length ? (
                  <div className="uf-media">
                    {message.media.map((media) => (
                      <MediaPreview key={media.mediaId} media={media} />
                    ))}
                  </div>
                ) : null}

                {message.text ? (
                  <span className="uf-bubble__text break-anywhere">{message.text}</span>
                ) : null}

                {message.tombstone ? <span className="uf-faint">{t('msg.tombstone')}</span> : null}

                <span className="uf-bubble__meta">
                  {formatTime(message.sentAt)}
                  {mine ? statusIcon(message.status) : null}
                </span>

                {mine && !message.tombstone ? (
                  <MessageActions
                    onReply={() => setReplyTo(message)}
                    onEdit={() => onEdit(message.msgId, message.text)}
                    onForward={() => onForward(message.msgId)}
                    onDelete={() => onDelete(message.msgId)}
                    onRecall={() => onRecall(message.msgId)}
                  />
                ) : null}
                {mine && message.status === 'failed' ? (
                  <button type="button" className="uf-retry" onClick={() => onRetry(message.msgId)}>{t('msg.retryHint')}</button>
                ) : null}
              </div>
              {mine ? <span className="uf-bubble-row__spacer" /> : null}
            </div>
          </div>
        );
      })}

    </div>
  );
}
