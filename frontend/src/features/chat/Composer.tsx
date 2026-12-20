/** 输入区：文本、附件上传、发送、输入中上报、回复引用、草稿与字数提示。 */

import { useEffect, useRef, useState } from 'react';
import { t } from '@/core/i18n/messages';
import { Icon } from '@/ui/primitives/Icon';
import { IconButton, Spinner } from '@/ui/primitives/controls';
import { useMsgStore, nextLocalId } from '@/core/store/msg';
import { useUiStore } from '@/core/store/ui';
import { useAuthStore } from '@/core/store/auth';
import { sendDraft, sendMessage, sendTyping, useConnStore } from '@/core/store/bridge';
import { precheckFile, uploadMedia } from '@/core/domain/media';
import { userMessage } from '@/core/net/http';
import type { MediaItem } from '@/core/domain/types';
import { useReplyStore } from './replyStore';
import { clearDraft, loadDraft, saveDraft } from './drafts';

const MAX_TEXT = 2000;
/** 接近上限才显示计数，避免每敲一字都多一行数字。 */
const COUNTER_THRESHOLD = Math.floor(MAX_TEXT * 0.75);

/** 常用表情（不引第三方表情包依赖；点击插入光标处）。 */
const EMOJIS = [
  '😀', '😄', '😂', '😊', '😉', '😍', '😘', '😎',
  '🤔', '🫡', '😅', '😭', '😡', '😴', '🥲', '🤗',
  '👍', '👎', '👏', '🙏', '👌', '🤝', '💪', '👋',
  '❤️', '🔥', '✨', '🎉', '💯', '🥳', '🤩', '🙂',
  '😐', '🙄', '😏', '😞', '😢', '😤', '🤯', '😱',
  '👀', '💬', '✅', '❌', '⭐', '🌙', '☀️', '🌸',
  '🍃', '☕', '🍜', '🎵', '📷', '📌', '💡', '🚀',
];

export function Composer({ convId }: { convId: number }) {
  const [text, setText] = useState(() => loadDraft(convId));
  const [pendingMedia, setPendingMedia] = useState<MediaItem[]>([]);
  const [uploading, setUploading] = useState(false);
  const uploadDepth = useRef(0);
  const uploadAbort = useRef<AbortController | null>(null);
  const [dragging, setDragging] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const emojiRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const typingStopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTypingAt = useRef(0);
  const pushToast = useUiStore((s) => s.pushToast);
  const replyTo = useReplyStore((s) => s.replyTo);
  const setReplyTo = useReplyStore((s) => s.setReplyTo);
  const userId = useAuthStore((s) => s.session?.user_id ?? 0);
  const connState = useConnStore((s) => s.state);
  const offline = connState !== 'open' && connState !== 'connecting' && connState !== 'idle';

  // 停止输入 3s 后发 typing=false，避免死分支（bridge.ts:165）。
  const scheduleTypingStop = () => {
    if (typingStopTimer.current) clearTimeout(typingStopTimer.current);
    typingStopTimer.current = setTimeout(() => {
      sendTyping(convId, false);
      typingStopTimer.current = null;
    }, 3000);
  };

  // 表情面板：点外面或 Esc 关闭。
  useEffect(() => {
    if (!emojiOpen) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (emojiRef.current?.contains(target as Node)) return;
      if (target?.closest?.('.uf-emoji-toggle')) return;
      setEmojiOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setEmojiOpen(false);
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [emojiOpen]);

  // 在光标处插入表情（超出上限不插）。
  const insertEmoji = (emoji: string) => {
    const node = textareaRef.current;
    const start = node?.selectionStart ?? text.length;
    const end = node?.selectionEnd ?? text.length;
    const next = text.slice(0, start) + emoji + text.slice(end);
    if (next.length > MAX_TEXT) return;
    setText(next);
    reportTyping();
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      const pos = start + emoji.length;
      el.setSelectionRange(pos, pos);
    });
  };

  // 打字状态节流：最多每 2.5s 上报一次 typing=true，避免逐字发包。
  const reportTyping = () => {
    const now = Date.now();
    if (now - lastTypingAt.current > 2500) {
      lastTypingAt.current = now;
      sendTyping(convId, true);
    }
    scheduleTypingStop();
  };

  useEffect(() => () => {
    if (typingStopTimer.current) clearTimeout(typingStopTimer.current);
    sendTyping(convId, false);
  }, [convId]);

  // 草稿按会话落盘（本地立即）+ 服务端 231 DRAFT（800ms 防抖，多端同步备用）。
  useEffect(() => {
    saveDraft(convId, text);
    const timer = window.setTimeout(() => sendDraft(convId, text), 800);
    return () => window.clearTimeout(timer);
  }, [convId, text]);

  // 自适应高度
  useEffect(() => {
    const node = textareaRef.current;
    if (!node) return;
    node.style.height = 'auto';
    node.style.height = `${Math.min(node.scrollHeight, 160)}px`;
  }, [text]);

  // "/" 聚焦输入框（参考实现的键盘协议）；弹窗打开或已在输入时不劫持。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
      if (document.querySelector('.uf-overlay, .uf-sheet-overlay, .uf-lightbox')) return;
      const active = document.activeElement as HTMLElement | null;
      if (
        active &&
        (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      textareaRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // 桌面宽屏进入会话时自动聚焦输入框（移动端不抢焦点，避免弹键盘）。
  useEffect(() => {
    if (typeof matchMedia !== 'function' || !matchMedia('(pointer: fine)').matches) return;
    if (window.innerWidth >= 1024) textareaRef.current?.focus();
  }, []);

  const submit = () => {
    if (uploading) {
      pushToast(t('composer.uploadingWait'), 'warn');
      return;
    }
    const body = text.trim();
    if (!body && pendingMedia.length === 0) return;
    if (connState !== 'open') {
      // 离线/重连中不发送、也不清空输入：保留正文与草稿，恢复后可直接再发。
      pushToast(t('composer.offline'), 'warn');
      return;
    }
    const clientMsgId = `c-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const mentions = Array.from(body.matchAll(/@(\d{1,20})/g)).map((m) => Number(m[1]));
    const local = {
      msgId: nextLocalId(),
      convId,
      seq: 0,
      senderId: userId,
      text: body,
      media: pendingMedia.length ? pendingMedia : undefined,
      replyTo: replyTo?.msgId,
      mentions: mentions.length ? mentions : undefined,
      sentAt: Date.now(),
      status: 'pending' as const,
      clientMsgId,
    };

    useMsgStore.getState().appendLocal(local);
    const ok = sendMessage({
      convId,
      text: body,
      media: pendingMedia,
      replyTo: replyTo?.msgId,
      mentions: mentions.length ? mentions : undefined,
      clientMsgId,
    });
    if (!ok) {
      // 发送前连接刚好断开：撤掉乐观气泡并保留输入与草稿，避免丢长文。
      useMsgStore.getState().discardLocal(convId, clientMsgId);
      pushToast(t('composer.sendFailed'), 'error');
      return;
    }
    setText('');
    clearDraft(convId);
    setPendingMedia([]);
    setReplyTo(null);
    setEmojiOpen(false);
    if (typingStopTimer.current) clearTimeout(typingStopTimer.current);
    typingStopTimer.current = null;
    lastTypingAt.current = 0;
    sendTyping(convId, false);
  };

  const onPickFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    if (uploadDepth.current > 0) {
      pushToast(t('msg.uploadingHint'), 'warn');
      return;
    }
    const picked = Array.from(files).slice(0, 9);
    uploadDepth.current += 1;
    setUploading(true);
    uploadAbort.current = new AbortController();
    const added: MediaItem[] = [];
    try {
      for (const file of picked) {
        const problem = precheckFile(file);
        if (problem) {
          pushToast(problem, 'warn');
          continue;
        }
        try {
          added.push(await uploadMedia(file, uploadAbort.current?.signal));
        } catch (error) {
          if (uploadAbort.current?.signal.aborted) break;
          pushToast(userMessage(error, 'composer.uploadFailed'), 'error');
        }
      }
      if (added.length) setPendingMedia((prev) => [...prev, ...added]);
    } finally {
      uploadDepth.current -= 1;
      if (uploadDepth.current === 0) {
        uploadAbort.current = null;
        setUploading(false);
      }
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const showCounter = text.length >= COUNTER_THRESHOLD;

  return (
    <div className="uf-composer-dock">
      <div
        className={`uf-composer${dragging ? ' uf-composer--drop' : ''}`}
        onDragOver={(event) => {
          if (event.dataTransfer?.types.includes('Files')) {
            event.preventDefault();
            setDragging(true);
          }
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          void onPickFiles(event.dataTransfer?.files ?? null);
        }}
      >
        {emojiOpen ? (
          <div className="uf-emoji" ref={emojiRef} role="dialog" aria-label={t('composer.emoji')}>
            {EMOJIS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                className="uf-emoji__btn"
                aria-label={emoji}
                onClick={() => insertEmoji(emoji)}
              >
                {emoji}
              </button>
            ))}
          </div>
        ) : null}

        {uploading ? (
          <div className="uf-composer__offline" role="status">
            <Icon name="spinner" size="sm" spin />
            <span>{t('msg.uploadingHint')}</span>
          </div>
        ) : offline ? (
          <div className="uf-composer__offline" role="status">
            <Icon name="wifiOff" size="sm" />
            <span>{t('composer.offline')}</span>
          </div>
        ) : null}

        {replyTo ? (
          <div className="uf-composer__reply">
            <Icon name="reply" size="sm" />
            <span className="truncate uf-grow">{replyTo.text || t('common.imagePlaceholder')}</span>
            <IconButton icon="close" label={t('msg.cancelReply')} size="sm" onClick={() => setReplyTo(null)} />
          </div>
        ) : null}

        {pendingMedia.length > 0 ? (
          <div className="uf-composer__attachments">
            {pendingMedia.map((media) => (
              <span key={media.mediaId} className="uf-chip">
                <Icon name={media.mtype === 1 ? 'image' : media.mtype === 2 ? 'mic' : 'file'} size="sm" />
                <span className="truncate">{media.name ?? media.mediaId}</span>
                <button
                  type="button"
                  className="uf-chip__remove"
                  aria-label={`${t('composer.removeAttachment')}: ${media.name ?? media.mediaId}`}
                  title={t('composer.removeAttachment')}
                  onClick={() =>
                    setPendingMedia((prev) => prev.filter((item) => item.mediaId !== media.mediaId))
                  }
                >
                  <Icon name="close" size="sm" />
                </button>
              </span>
            ))}
          </div>
        ) : null}

        {showCounter ? (
          <div className="uf-composer__meta">
            <span className="uf-faint">
              {text.length}/{MAX_TEXT}
            </span>
          </div>
        ) : null}

        <div className="uf-composer__row">
          <input
            ref={fileRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif,audio/ogg,audio/mpeg"
            hidden
            multiple
            onChange={(event) => void onPickFiles(event.target.files)}
          />
          <IconButton
            icon="attach"
            label={t('composer.attach')}
            className="uf-composer__attach"
            onClick={() => fileRef.current?.click()}
            disabled={uploading}
          />
          <IconButton
            icon="emoji"
            label={t('composer.emoji')}
            className="uf-emoji-toggle"
            aria-haspopup="dialog"
            aria-expanded={emojiOpen}
            onClick={() => setEmojiOpen((v) => !v)}
          />
          <textarea
            ref={textareaRef}
            className="uf-composer__input"
            rows={1}
            value={text}
            maxLength={MAX_TEXT}
            placeholder={t('composer.inputPlaceholder')}
            aria-label={t('composer.inputAria')}
            enterKeyHint="send"
            onChange={(event) => {
              setText(event.target.value);
              reportTyping();
            }}
            onPaste={(event) => {
              const files = event.clipboardData?.files;
              if (files && files.length > 0) {
                event.preventDefault();
                void onPickFiles(files);
              }
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Escape') {
                event.preventDefault();
                if (emojiOpen) {
                  setEmojiOpen(false);
                  return;
                }
                setText('');
                clearDraft(convId);
                if (typingStopTimer.current) clearTimeout(typingStopTimer.current);
                typingStopTimer.current = null;
                sendTyping(convId, false);
                event.currentTarget.blur();
                return;
              }
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                submit();
              }
            }}
          />
          {uploading ? <Spinner /> : null}
          <button
            type="button"
            className="uf-sendbtn"
            aria-label={t('common.send')}
            title={t('common.send')}
            onClick={submit}
            disabled={uploading || (!text.trim() && pendingMedia.length === 0)}
          >
            <Icon name="send" size="sm" />
          </button>
        </div>
      </div>
    </div>
  );
}
