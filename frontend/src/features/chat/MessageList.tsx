/** 消息流：按天分组、气泡、媒体预览、状态标记、消息操作、多选与长按面板。 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { t } from '@/core/i18n/messages';
import { fetchMediaBlob } from '@/core/domain/media';
import type { MediaItem } from '@/core/domain/types';
import { Icon } from '@/ui/primitives/Icon';
import { IconButton } from '@/ui/primitives/controls';
import { useReplyStore } from './replyStore';
import { ImageLightbox } from './ImageLightbox';
import { formatDay, formatTime } from './timeUtil';
import type { ChatMessage } from '@/core/domain/types';

/** 稳定的消息键：乐观消息用 clientMsgId，ACK 后 msgId 变化也不重建 DOM / 丢失选中态。 */
export function messageKey(message: ChatMessage): string {
  return message.clientMsgId || `m-${message.msgId}`;
}

function statusIcon(status: ChatMessage['status']) {
  if (status === 'failed') return <Icon name="warning" size="sm" style={{ color: 'var(--red)' }} />;
  if (status === 'pending') return <Icon name="clock" size="sm" />;
  if (status === 'delivered') return <Icon name="check" size="sm" />;
  if (status === 'read') return <Icon name="checkDouble" size="sm" />;
  return null;
}

/** URL 识别（http/https；行内渲染为可点链接，外链新开标签，rel 防止 reverse tabnabbing）。 */
const URL_RE = /https?:\/\/[^\s<>"']+/g;

function renderTextWithLinks(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(URL_RE)) {
    const index = match.index ?? 0;
    if (index > last) nodes.push(text.slice(last, index));
    nodes.push(
      <a
        key={`${index}-${match[0]}`}
        href={match[0]}
        target="_blank"
        rel="noopener noreferrer nofollow"
        onClick={(event) => event.stopPropagation()}
      >
        {match[0]}
      </a>,
    );
    last = index + match[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

/** 图片消息：fetch + blob URL（跨源部署必须带 Authorization），加载中骨架，失败降级文件名。 */
function MediaPreview({ media }: { media: MediaItem }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [viewerOpen, setViewerOpen] = useState(false);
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
  const alt = media.name ?? t('common.imagePlaceholder');
  return (
    <>
      <button
        type="button"
        className="uf-media__button"
        aria-label={t('msg.viewImage')}
        onClick={() => setViewerOpen(true)}
      >
        <img
          className="uf-media__image"
          src={url}
          alt={alt}
          loading="lazy"
          onError={() => setFailed(true)}
        />
      </button>
      {viewerOpen ? <ImageLightbox url={url} alt={alt} onClose={() => setViewerOpen(false)} /> : null}
    </>
  );
}

/** 消息操作条：桌面 hover / 键盘聚焦展开；触屏由长按面板承担。 */
function MessageActions({
  mine,
  onReply,
  onEdit,
  onForward,
  onDelete,
  onRecall,
}: {
  mine: boolean;
  onReply: () => void;
  onEdit: () => void;
  onForward: () => void;
  onDelete: () => void;
  onRecall: () => void;
}) {
  return (
    <span className="uf-bubble__actions" role="toolbar" aria-label={t('msg.actions')}>
      <IconButton icon="reply" label={t('msg.action.reply')} size="sm" onClick={onReply} />
      <IconButton icon="forward" label={t('msg.action.forward')} size="sm" onClick={onForward} />
      {mine ? (
        <>
          <IconButton icon="edit" label={t('msg.action.edit')} size="sm" onClick={onEdit} />
          <IconButton icon="trash" label={t('msg.action.delete')} size="sm" danger onClick={onDelete} />
          <IconButton icon="warning" label={t('msg.action.recall')} size="sm" danger onClick={onRecall} />
        </>
      ) : null}
    </span>
  );
}

export interface MessageListProps {
  messages: ChatMessage[];
  currentUserId: number;
  selectedKeys?: ReadonlySet<string>;
  onToggleSelect?: (key: string, additive: boolean) => void;
  onOpenActions?: (message: ChatMessage) => void;
  onRecall: (msgId: number) => void;
  onDelete: (msgId: number) => void;
  onForward: (msgId: number) => void;
  onEdit: (msgId: number) => void;
  onRetry: (msgId: number) => void;
}

interface MessageRowProps {
  message: ChatMessage;
  mine: boolean;
  reply?: ChatMessage;
  selected: boolean;
  onToggleSelect?: (key: string, additive: boolean) => void;
  onOpenActions?: (message: ChatMessage) => void;
  onReply: () => void;
  onEdit: () => void;
  onForward: () => void;
  onDelete: () => void;
  onRecall: () => void;
  onRetry: () => void;
}

function MessageRow({
  message,
  mine,
  reply,
  selected,
  onToggleSelect,
  onOpenActions,
  onReply,
  onEdit,
  onForward,
  onDelete,
  onRecall,
  onRetry,
}: MessageRowProps) {
  const key = messageKey(message);
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pressOrigin = useRef({ x: 0, y: 0 });

  const cancelPress = () => {
    if (pressTimer.current) {
      clearTimeout(pressTimer.current);
      pressTimer.current = null;
    }
  };
  useEffect(() => cancelPress, []);

  // 长按 500ms 打开操作面板；手指移动超过 10px 视为滚动，取消。
  const startPress = (event: React.PointerEvent) => {
    if (event.pointerType === 'mouse') return;
    const target = event.target as HTMLElement;
    if (target.closest('button, a, input, textarea')) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) return;
    pressOrigin.current = { x: event.clientX, y: event.clientY };
    cancelPress();
    pressTimer.current = setTimeout(() => {
      pressTimer.current = null;
      navigator.vibrate?.(15);
      onOpenActions?.(message);
    }, 500);
  };

  const movePress = (event: React.PointerEvent) => {
    if (!pressTimer.current) return;
    if (
      Math.abs(event.clientX - pressOrigin.current.x) > 10 ||
      Math.abs(event.clientY - pressOrigin.current.y) > 10
    ) {
      cancelPress();
    }
  };

  const clickBubble = (event: React.MouseEvent) => {
    const target = event.target as HTMLElement;
    if (target.closest('button, a, input, textarea')) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) return;
    onToggleSelect?.(key, event.shiftKey);
  };

  return (
    <div className="uf-bubble-row-group" data-mkey={key}>
      <div className={`uf-bubble-row ${mine ? 'uf-bubble-row--mine' : ''}`}>
        {!mine ? <span className="uf-bubble-row__spacer" /> : null}
        <div
          className={`uf-bubble ${mine ? 'uf-bubble--mine' : ''} ${message.tombstone ? 'uf-bubble--tomb' : ''} ${selected ? 'uf-bubble--selected' : ''}`}
          onClick={clickBubble}
          onPointerDown={startPress}
          onPointerMove={movePress}
          onPointerUp={cancelPress}
          onPointerCancel={cancelPress}
          onPointerLeave={cancelPress}
        >
          {selected ? (
            <span className="uf-bubble__selected-mark" aria-hidden="true">
              <Icon name="check" size="sm" />
            </span>
          ) : null}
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
            <span className="uf-bubble__text break-anywhere">{renderTextWithLinks(message.text)}</span>
          ) : null}

          {message.tombstone ? <span className="uf-faint">{t('msg.tombstone')}</span> : null}

          <span className="uf-bubble__meta">
            {formatTime(message.sentAt)}
            {mine ? statusIcon(message.status) : null}
          </span>

          {!message.tombstone ? (
            <MessageActions
              mine={mine}
              onReply={onReply}
              onEdit={onEdit}
              onForward={onForward}
              onDelete={onDelete}
              onRecall={onRecall}
            />
          ) : null}
          {mine && message.status === 'failed' ? (
            <button type="button" className="uf-retry" onClick={onRetry}>
              {t('msg.retryHint')}
            </button>
          ) : null}
        </div>
        {mine ? <span className="uf-bubble-row__spacer" /> : null}
      </div>
    </div>
  );
}

export function MessageList({
  messages,
  currentUserId,
  selectedKeys,
  onToggleSelect,
  onOpenActions,
  onRecall,
  onDelete,
  onForward,
  onEdit,
  onRetry,
}: MessageListProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [newCount, setNewCount] = useState(0);
  const firstScroll = useRef(true);
  const previousLastKey = useRef<string | null>(null);
  const reduceMotion =
    typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  // 首次贴底瞬时完成；之后新消息平滑滚动（reduce-motion 下不自动滚动）。
  useLayoutEffect(() => {
    const node = scrollRef.current;
    if (!node || !atBottom || reduceMotion) return;
    if (firstScroll.current && messages.length > 0) {
      node.scrollTop = node.scrollHeight;
      firstScroll.current = false;
      return;
    }
    node.scrollTo({ top: node.scrollHeight, behavior: 'smooth' });
  }, [messages, atBottom, reduceMotion]);

  // 记录"离开底部期间"新到的他人消息数量，供回到最新按钮显示。
  useEffect(() => {
    const last = messages[messages.length - 1];
    const lastKey = last ? messageKey(last) : null;
    if (previousLastKey.current === null) {
      previousLastKey.current = lastKey;
      return;
    }
    if (lastKey === previousLastKey.current) return;
    previousLastKey.current = lastKey;
    if (atBottom) setNewCount(0);
    else if (last && last.senderId !== currentUserId) setNewCount((n) => n + 1);
  }, [messages, atBottom, currentUserId]);

  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    const onScroll = () => {
      const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
      const next = distance < 80;
      setAtBottom(next);
      if (next) setNewCount(0);
    };
    node.addEventListener('scroll', onScroll, { passive: true });
    return () => node.removeEventListener('scroll', onScroll);
  }, []);

  const setReplyTo = useReplyStore((s) => s.setReplyTo);
  // msgId 索引：替代 map 内 O(n²) find；随 messages 引用变化才重建。
  const byId = useMemo(() => new Map(messages.map((m) => [m.msgId, m])), [messages]);
  let lastDay = '';

  // 新消息哨兵：只播报"最新一条非本人消息"，倒序查找不复制数组。
  const latestIncoming = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (m && m.senderId !== currentUserId) return m;
    }
    return undefined;
  }, [messages, currentUserId]);
  const liveAnnouncement = latestIncoming
    ? t('msg.newIncoming', { text: latestIncoming.tombstone ? t('msg.tombstone') : latestIncoming.text })
    : '';

  const jumpToLatest = () => {
    const node = scrollRef.current;
    if (!node) return;
    node.scrollTo({ top: node.scrollHeight, behavior: reduceMotion ? 'auto' : 'smooth' });
    setAtBottom(true);
    setNewCount(0);
  };

  return (
    <div className="uf-msglist" ref={scrollRef} role="log">
      <div className="sr-only" role="status" aria-live="polite">
        {liveAnnouncement}
      </div>

      {messages.length === 0 ? (
        <div className="uf-empty">
          <Icon name="chat" size="lg" className="uf-empty__icon" />
          <span className="uf-faint">{t('msg.empty')}</span>
        </div>
      ) : null}

      {messages.map((message, index) => {
        const day = formatDay(message.sentAt);
        const showDay = day !== lastDay;
        lastDay = day;
        const mine = message.senderId === currentUserId;
        const reply = message.replyTo !== undefined ? byId.get(message.replyTo) : undefined;
        const key = messageKey(message);
        // 同一发送者、同一天、间隔 5 分钟内的连续消息收紧间距，降低视觉噪声。
        const prev = messages[index - 1];
        const groupStart =
          !prev ||
          showDay ||
          prev.senderId !== message.senderId ||
          message.sentAt - prev.sentAt > 5 * 60 * 1000;

        return (
          <div key={key} className={groupStart ? undefined : 'uf-msg-tight'}>
            {showDay ? <div className="uf-daysep">{day}</div> : null}
            <MessageRow
              message={message}
              mine={mine}
              reply={reply}
              selected={selectedKeys?.has(key) ?? false}
              onToggleSelect={onToggleSelect}
              onOpenActions={onOpenActions}
              onReply={() => setReplyTo(message)}
              onEdit={() => onEdit(message.msgId)}
              onForward={() => onForward(message.msgId)}
              onDelete={() => onDelete(message.msgId)}
              onRecall={() => onRecall(message.msgId)}
              onRetry={() => onRetry(message.msgId)}
            />
          </div>
        );
      })}

      {!atBottom ? (
        <button type="button" className="uf-jump" onClick={jumpToLatest}>
          <Icon name="back" size="sm" />
          {newCount > 0 ? t('msg.newMessages', { n: newCount }) : t('msg.jumpToLatest')}
        </button>
      ) : null}
    </div>
  );
}
