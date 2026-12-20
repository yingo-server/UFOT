/**
 * 消息流（ChatGPT Web 复刻版）
 * - 对方消息：裸文本（无气泡 / 无头像 / 无名字行），支持 Markdown + 代码块
 * - 自己消息：右对齐，12px 圆角气泡（#f3f3f3 / #2f2f2f），最大 85%，>3 行折叠可展开
 * - 自动贴底仅当用户已在底部附近（阈值 80px）；上翻阅读时不强制拉回
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { t } from '@/core/i18n/messages';
import { downloadMediaBlob, fetchMediaBlob } from '@/core/domain/media';
import { useUiStore } from '@/core/store/ui';
import type { ChatMessage, MediaItem } from '@/core/domain/types';
import { Icon } from '@/ui/primitives/Icon';
import { Markdown } from '@/ui/primitives/Markdown';
import { useReplyStore } from './replyStore';
import { ImageLightbox } from './ImageLightbox';
import { copyText } from './clipboard';
import { formatDay, formatTime } from './timeUtil';

/** 稳定的消息键：乐观消息用 clientMsgId，ACK 后 msgId 变化也不重建 DOM。 */
export function messageKey(message: ChatMessage): string {
  return message.clientMsgId || `m-${message.msgId}`;
}

function statusIcon(status: ChatMessage['status']) {
  if (status === 'failed') return <Icon name="warning" size="sm" style={{ color: 'var(--error)' }} />;
  if (status === 'pending') return <Icon name="clock" size="sm" spin />;
  if (status === 'delivered') return <Icon name="check" size="sm" />;
  if (status === 'read') return <Icon name="checkDouble" size="sm" />;
  return null;
}

/** 文件大小紧凑显示。 */
function formatBytes(size?: number): string {
  if (!size || size <= 0) return '';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(size < 10 * 1024 ? 1 : 0)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

/** 非图片附件（音频/文件）：图标 + 文件名 + 大小 + 下载（带鉴权 fetch）。 */
function AttachmentRow({ media }: { media: MediaItem }) {
  const pushToast = useUiStore((s) => s.pushToast);
  const [busy, setBusy] = useState(false);
  const name = media.name ?? media.mediaId;
  const download = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await downloadMediaBlob(media.mediaId, name);
    } catch {
      pushToast(t('msg.downloadFailed'), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="uf-media__item">
      <Icon name={media.mtype === 2 ? 'mic' : 'file'} size="lg" />
      <span className="uf-media__name truncate">{name}</span>
      {media.size ? <span className="uf-faint uf-media__size">{formatBytes(media.size)}</span> : null}
      <button
        type="button"
        className="uf-media__dl"
        aria-label={`${t('msg.download')}: ${name}`}
        title={t('msg.download')}
        disabled={busy}
        onClick={() => void download()}
      >
        {busy ? <Icon name="spinner" size="sm" spin /> : <Icon name="download" size="sm" />}
      </button>
    </div>
  );
}

/** 图片消息：接近视口才 fetch（带鉴权 blob URL），离屏释放；加载中骨架，失败可重试/下载。 */
function MediaPreview({ media }: { media: MediaItem }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [visible, setVisible] = useState(
    typeof IntersectionObserver === 'undefined',
  );
  const [viewerOpen, setViewerOpen] = useState(false);
  const holderRef = useRef<HTMLDivElement | null>(null);
  const isImage = media.mtype === 1;

  useEffect(() => {
    if (!isImage) return;
    const el = holderRef.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => setVisible(Boolean(entries[0]?.isIntersecting)),
      { rootMargin: '300px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [media.mediaId, isImage]);

  useEffect(() => {
    if (!isImage || !visible) {
      setUrl(null);
      return;
    }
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
  }, [media.mediaId, isImage, visible]);

  if (!isImage) {
    return <AttachmentRow media={media} />;
  }
  if (failed) {
    return (
      <div className="uf-media__item" ref={holderRef}>
        <Icon name="image" size="lg" />
        <span className="uf-faint truncate">{media.name ?? media.mediaId}</span>
        <button
          type="button"
          className="uf-media__dl"
          aria-label={t('msg.retryMedia')}
          title={t('msg.retryMedia')}
          onClick={() => setFailed(false)}
        >
          <Icon name="refresh" size="sm" />
        </button>
        <AttachmentRow media={media} />
      </div>
    );
  }
  if (!url) {
    return (
      <div ref={holderRef} className="uf-media__item uf-media__item--loading" aria-label={t('common.imagePlaceholder')} />
    );
  }
  const alt = media.name ?? t('common.imagePlaceholder');
  return (
    <div ref={holderRef}>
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
    </div>
  );
}

/** 复制按钮：点一下变为"已复制"，2000ms 后恢复。消息任意时刻可用（无流式等待）。 */
function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );
  const onCopy = async (event: React.MouseEvent) => {
    event.stopPropagation();
    const ok = await copyText(text);
    if (!ok) return;
    setCopied(true);
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 2000);
  };
  return (
    <button
      type="button"
      className={`uf-msg__act${copied ? ' is-copied' : ''}`}
      aria-label={t('msg.copy')}
      title={copied ? t('msg.copied') : t('msg.copy')}
      onClick={(event) => void onCopy(event)}
    >
      <Icon name={copied ? 'check' : 'copy'} size="sm" />
      <span aria-live="polite">{copied ? t('msg.copied') : ''}</span>
    </button>
  );
}

/** 自己的消息超过 3 行时折叠，带"展开/收起"（按高度裁切，兼容 Markdown 块级子元素）。 */
const CLAMP_HEIGHT = 72; // 3 行 × 24px 行高
function Clamped({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [clamped, setClamped] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || expanded) return;
    const next = el.scrollHeight > CLAMP_HEIGHT + 1;
    setClamped((prev) => (prev === next ? prev : next));
  }, [children, expanded]);
  return (
    <>
      <div ref={ref} className={`uf-msg__clamp${expanded ? '' : ' is-clamped'}`}>
        {children}
      </div>
      {clamped || expanded ? (
        <button type="button" className="uf-expand" onClick={() => setExpanded((v) => !v)}>
          {expanded ? t('msg.collapse') : t('msg.expand')}
        </button>
      ) : null}
    </>
  );
}

interface MessageRowProps {
  message: ChatMessage;
  mine: boolean;
  /** 群聊：对方消息上方显示发送者名称 */
  senderLabel?: string;
  reply?: ChatMessage;
  replyLabel?: string;
  pinned?: boolean;
  onTogglePin?: () => void;
  onJumpToReply: (msgId: number) => void;
  onOpenActions?: (message: ChatMessage) => void;
  onReply: () => void;
  onEdit: () => void;
  onForward: () => void;
  onRecall: () => void;
  onRetry: () => void;
}

function MessageRow({
  message,
  mine,
  senderLabel,
  reply,
  replyLabel,
  pinned,
  onTogglePin,
  onJumpToReply,
  onOpenActions,
  onReply,
  onEdit,
  onForward,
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

  // 移动端长按 500ms 打开操作面板；移动 > 10px 视为滚动，取消。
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

  return (
    <div
      className={`uf-msg ${mine ? 'uf-msg--mine' : 'uf-msg--incoming'}`}
      data-mkey={key}
      data-mid={message.msgId}
      onPointerDown={startPress}
      onPointerMove={movePress}
      onPointerUp={cancelPress}
      onPointerCancel={cancelPress}
      onPointerLeave={cancelPress}
    >
      {senderLabel ? <div className="uf-msg__sender">{senderLabel}</div> : null}
      <div className="uf-msg__body">
        {message.replyTo ? (
          <button
            type="button"
            className="uf-quote"
            title={t('msg.jumpToReplied')}
            aria-label={`${t('msg.jumpToReplied')}: ${replyLabel ?? ''}`}
            onClick={() => onJumpToReply(message.replyTo!)}
          >
            {replyLabel ? <span className="uf-quote__who">{replyLabel}</span> : null}
            <span className="uf-quote__text truncate">
              {!reply
                ? t('msg.replyUnavailable')
                : reply.tombstone
                  ? t('msg.tombstone')
                  : reply.text || t('msg.mediaPlaceholder')}
            </span>
          </button>
        ) : null}

        {message.media?.length ? (
          <div className="uf-media">
            {message.media.map((media) => (
              <MediaPreview key={media.mediaId} media={media} />
            ))}
          </div>
        ) : null}

        {message.tombstone ? (
          <span className="uf-msg__tomb">{t('msg.tombstone')}</span>
        ) : message.text ? (
          <div className="uf-msg__content">
            {mine ? (
              <Clamped>
                <Markdown text={message.text} />
              </Clamped>
            ) : (
              <Markdown text={message.text} />
            )}
          </div>
        ) : null}
      </div>

      <div className="uf-msg__meta">
        <span>{formatTime(message.sentAt)}</span>
        {mine ? statusIcon(message.status) : null}
      </div>

      {!message.tombstone ? (
        <div className="uf-msg__actions" role="toolbar" aria-label={t('msg.actions')}>
          {/* 触屏：只显示这一个「更多」按钮，弹出长按同款操作面板（其余操作由面板承载） */}
          <button
            type="button"
            className="uf-msg__act uf-msg__more-touch"
            aria-label={t('msg.actions')}
            onClick={() => onOpenActions?.(message)}
          >
            <Icon name="more" size="sm" />
          </button>
          {message.text ? <CopyButton text={message.text} /> : null}
          <button
            type="button"
            className="uf-msg__act"
            aria-label={t('msg.action.reply')}
            title={t('msg.action.reply')}
            onClick={onReply}
          >
            <Icon name="reply" size="sm" />
          </button>
          <button
            type="button"
            className="uf-msg__act"
            aria-label={t('msg.action.forward')}
            title={t('msg.action.forward')}
            onClick={onForward}
          >
            <Icon name="forward" size="sm" />
          </button>
          <button
            type="button"
            className="uf-msg__act"
            aria-label={pinned ? t('chat.unpinMessage') : t('chat.pinMessage')}
            title={pinned ? t('chat.unpinMessage') : t('chat.pinMessage')}
            disabled={!onTogglePin}
            onClick={onTogglePin}
          >
            <Icon name={pinned ? 'pinOff' : 'pin'} size="sm" />
          </button>
          {mine && message.text ? (
            <button
              type="button"
              className="uf-msg__act"
              aria-label={t('msg.action.edit')}
              title={t('msg.action.edit')}
              onClick={onEdit}
            >
              <Icon name="edit" size="sm" />
            </button>
          ) : null}
          {mine ? (
            <button
              type="button"
              className="uf-msg__act"
              aria-label={t('msg.action.recall')}
              title={t('msg.action.recall')}
              onClick={onRecall}
            >
              <Icon name="undo" size="sm" />
            </button>
          ) : null}
        </div>
      ) : null}

      {mine && message.status === 'failed' ? (
        <button type="button" className="uf-retry" onClick={onRetry}>
          {t('msg.retryHint')}
        </button>
      ) : null}
    </div>
  );
}

function Shimmer({ text }: { text: string }) {
  return (
    <span className="uf-shimmer">
      <span>{text}</span>
      <span className="uf-shimmer__glint" aria-hidden="true">
        {text}
      </span>
    </span>
  );
}

export interface MessageListProps {
  messages: ChatMessage[];
  currentUserId: number;
  /** 群聊：显示发送者名称 */
  showSenders?: boolean;
  senderName?: (userId: number) => string;
  /** 正在输入的用户 ID 列表（TYPING 帧驱动，6s 超时自动清除）。 */
  typing?: readonly number[];
  /** 首次历史尚未到达（显示同步中而非「暂无消息」） */
  loading?: boolean;
  /** 历史同步失败：显示重试而不是「暂无消息」 */
  syncFailed?: boolean;
  onRetrySync?: () => void;
  /** 本地 200 条已全部渲染，可向服务端再拉更早/更多历史 */
  canLoadEarlier?: boolean;
  loadingEarlier?: boolean;
  onLoadEarlier?: () => void;
  /** 已置顶消息 id（221 PIN） */
  pinnedIds?: readonly number[];
  onTogglePin?: (msgId: number, pinned: boolean) => void;
  onOpenActions?: (message: ChatMessage) => void;
  onRecall: (msgId: number) => void;
  onForward: (msgId: number) => void;
  onEdit: (msgId: number) => void;
  onRetry: (msgId: number) => void;
}

export function MessageList({
  messages,
  currentUserId,
  showSenders = false,
  senderName,
  typing = [],
  loading = false,
  syncFailed = false,
  onRetrySync,
  canLoadEarlier = false,
  loadingEarlier = false,
  onLoadEarlier,
  pinnedIds,
  onTogglePin,
  onOpenActions,
  onRecall,
  onForward,
  onEdit,
  onRetry,
}: MessageListProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [newCount, setNewCount] = useState(0);
  // 长历史窗口化：默认渲染最近 80 条，「显示更早的消息」每次再放 80 条。
  const [limit, setLimit] = useState(80);
  const prependRef = useRef<{ height: number } | null>(null);
  const prevCountRef = useRef(messages.length);
  const firstScroll = useRef(true);
  const previousLastKey = useRef<string | null>(null);
  const reduceMotion =
    typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  // 首次贴底瞬时完成；之后仅在底部附近跟随新消息（平滑）。
  useLayoutEffect(() => {
    const node = scrollRef.current;
    if (!node || !atBottom) return;
    if (firstScroll.current && messages.length > 0) {
      node.scrollTop = node.scrollHeight;
      firstScroll.current = false;
      return;
    }
    // reduced-motion 只把平滑滚动改成瞬时定位，不能跳过贴底逻辑。
    node.scrollTo({ top: node.scrollHeight, behavior: reduceMotion ? 'auto' : 'smooth' });
  }, [messages, atBottom, reduceMotion]);

  // 用户在翻看历史时来了新消息：扩大窗口保持可见区不跳动。
  useEffect(() => {
    const prev = prevCountRef.current;
    prevCountRef.current = messages.length;
    if (messages.length > prev && !atBottom && messages.length > limit) {
      setLimit((v) => v + (messages.length - prev));
    }
  }, [messages.length, atBottom, limit]);

  // 「显示更早的消息」后保持阅读位置（补偿新增高度）。
  useLayoutEffect(() => {
    const node = scrollRef.current;
    const saved = prependRef.current;
    if (!node || !saved) return;
    prependRef.current = null;
    node.scrollTop += node.scrollHeight - saved.height;
  }, [limit]);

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
      const next = distance < 80; // 阈值 80px：仅"已在底部附近"才跟随
      setAtBottom(next);
      if (next) setNewCount(0);
    };
    node.addEventListener('scroll', onScroll, { passive: true });
    return () => node.removeEventListener('scroll', onScroll);
  }, []);

  const setReplyTo = useReplyStore((s) => s.setReplyTo);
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
  const typingOthers = typing.filter((uid) => uid !== currentUserId);

  const visibleStart = Math.max(0, messages.length - limit);
  const visibleMessages = visibleStart > 0 ? messages.slice(visibleStart) : messages;
  const hiddenCount = visibleStart;

  const showEarlier = () => {
    const node = scrollRef.current;
    if (node) prependRef.current = { height: node.scrollHeight };
    setLimit((v) => v + 80);
  };

  // 点击引用条：滚到原消息并闪一下；若原消息在窗口之外先展开窗口。
  const jumpToMessage = (msgId: number, attempt = 0) => {
    const root = scrollRef.current;
    if (!root) return;
    const target = root.querySelector<HTMLElement>(`[data-mid="${msgId}"]`);
    if (!target) {
      if (attempt === 0) {
        const idx = messages.findIndex((m) => m.msgId === msgId);
        if (idx >= 0 && idx < visibleStart) {
          setLimit(messages.length - idx + 8);
          window.setTimeout(() => jumpToMessage(msgId, 1), 80);
          return;
        }
      }
      useUiStore.getState().pushToast(t('msg.jumpNotLoaded'), 'warn');
      return;
    }
    target.scrollIntoView({ block: 'center', behavior: reduceMotion ? 'auto' : 'smooth' });
    target.classList.remove('uf-msg--flash');
    void target.offsetWidth;
    target.classList.add('uf-msg--flash');
    window.setTimeout(() => target.classList.remove('uf-msg--flash'), 1400);
  };

  // 会话内搜索命中（111）点击：由 ChatPage 广播事件，窗口不够时自动展开再滚动。
  useEffect(() => {
    const onJump = (event: Event) => {
      const id = Number((event as CustomEvent).detail?.msgId);
      if (id) jumpToMessage(id);
    };
    window.addEventListener('ufot:jump-msg', onJump);
    return () => window.removeEventListener('ufot:jump-msg', onJump);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, visibleStart]);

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

      <div className="uf-thread">
        {messages.length === 0 ? (
          <div className="uf-thread__empty">
            {loading ? (
              <>
                <Icon name="spinner" size="lg" spin />
                <span>{t('msg.syncing')}</span>
              </>
            ) : syncFailed ? (
              <>
                <Icon name="wifiOff" size="lg" />
                <span>{t('msg.syncFailed')}</span>
                {onRetrySync ? (
                  <button type="button" className="uf-earlier" onClick={onRetrySync}>
                    {t('common.retry')}
                  </button>
                ) : null}
              </>
            ) : (
              <>
                <Icon name="chat" size="lg" />
                <span>{t('msg.empty')}</span>
              </>
            )}
          </div>
        ) : null}

        {hiddenCount > 0 ? (
          <button type="button" className="uf-earlier" onClick={showEarlier}>
            {t('msg.showEarlier', { n: hiddenCount })}
          </button>
        ) : canLoadEarlier && onLoadEarlier ? (
          <button type="button" className="uf-earlier" onClick={onLoadEarlier} disabled={loadingEarlier}>
            {loadingEarlier ? t('msg.syncing') : t('msg.loadEarlier')}
          </button>
        ) : null}

        {visibleMessages.map((message) => {
          const day = formatDay(message.sentAt);
          const showDay = day !== lastDay;
          lastDay = day;
          const mine = message.senderId === currentUserId;
          const senderLabel =
            showSenders && !mine
              ? (senderName ? senderName(message.senderId) : t('msg.senderN', { id: message.senderId }))
              : undefined;
          const reply = message.replyTo !== undefined ? byId.get(message.replyTo) : undefined;
          const replyLabel = reply
            ? reply.senderId === currentUserId
              ? t('msg.you')
              : senderName
                ? senderName(reply.senderId)
                : t('msg.senderN', { id: reply.senderId })
            : undefined;
          const key = messageKey(message);
          const pinned = Boolean(pinnedIds?.includes(message.msgId));
          return (
            <div key={key} className={showDay ? 'uf-msg-group uf-msg-group--day' : 'uf-msg-group'}>
              {showDay ? <div className="uf-daysep">{day}</div> : null}
              <MessageRow
                message={message}
                mine={mine}
                senderLabel={senderLabel}
                reply={reply}
                replyLabel={replyLabel}
                pinned={pinned}
                onTogglePin={onTogglePin ? () => onTogglePin(message.msgId, !pinned) : undefined}
                onJumpToReply={jumpToMessage}
                onOpenActions={onOpenActions}
                onReply={() => setReplyTo(message)}
                onEdit={() => onEdit(message.msgId)}
                onForward={() => onForward(message.msgId)}
                onRecall={() => onRecall(message.msgId)}
                onRetry={() => onRetry(message.msgId)}
              />
            </div>
          );
        })}

        {typingOthers.length > 0 ? (
          <div className="uf-typing" aria-live="polite">
            <Shimmer text={t('chat.typing')} />
          </div>
        ) : null}
      </div>

      {!atBottom ? (
        <div className="uf-jumpwrap">
          <button type="button" className="uf-jump" onClick={jumpToLatest}>
            <Icon name="back" size="sm" />
            {newCount > 0 ? t('msg.newMessages', { n: newCount }) : t('msg.jumpToLatest')}
          </button>
        </div>
      ) : null}
    </div>
  );
}
