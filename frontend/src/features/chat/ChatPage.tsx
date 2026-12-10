/** 会话详情：顶栏、消息流、多选复制、输入区。 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { t } from '@/core/i18n/messages';
import { useNavigate, useParams } from 'react-router-dom';
import { Icon } from '@/ui/primitives/Icon';
import { Avatar, Button, EmptyState, IconButton, TextInput } from '@/ui/primitives/controls';
import { Dialog } from '@/ui/primitives/Dialog';
import { useConfirm } from '@/ui/primitives/confirm';
import { MessageList, messageKey } from './MessageList';
import { MessageActionSheet } from './MessageActionSheet';
import { Composer } from './Composer';
import { copyText } from './clipboard';
import { useReplyStore } from './replyStore';
import { formatTime } from './timeUtil';
import { conversationTitle } from './titleUtil';
import { useConvStore } from '@/core/store/conv';
import { useMsgStore } from '@/core/store/msg';
import { useAuthStore } from '@/core/store/auth';
import { useUiStore } from '@/core/store/ui';
import { requestSync, sendReceipt, sendMutation, sendForward, sendMessage, sendEdit } from '@/core/store/bridge';
import type { ChatMessage } from '@/core/domain/types';

const NO_TYPING: readonly number[] = [];

export function ChatPage() {
  const { convId: rawConvId } = useParams();
  const convId = Number(rawConvId ?? 0);
  const navigate = useNavigate();
  const conv = useConvStore((s) => s.conversations[convId]);
  const allConversations = useConvStore((s) => s.conversations);
  const messages = useMsgStore((s) => s.messages[convId]);
  const typingRaw = useMsgStore((s) => s.typing[convId]);
  const typing = typingRaw ?? NO_TYPING;
  const userId = useAuthStore((s) => s.session?.user_id ?? 0);
  const pushToast = useUiStore((s) => s.pushToast);
  const confirm = useConfirm();
  const historyLoaded = useRef<Set<number>>(new Set());
  const [infoOpen, setInfoOpen] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [sheetMsg, setSheetMsg] = useState<ChatMessage | null>(null);

  const list = messages ?? [];

  // 首次进入：拉一次历史（sinceSeq=0，服务端按 seq 升序逐条回 102）。
  useEffect(() => {
    if (!convId) return;
    if (historyLoaded.current.has(convId)) return;
    historyLoaded.current.add(convId);
    requestSync(convId, 0, 200);
  }, [convId]);

  // 进入会话 + 收到新消息：对会话内全部消息批量发已读回执到当前最大 seq。
  // 只回最后一条会让中间 200 条保持未读，已读水位在数学上就是错的。
  useEffect(() => {
    if (!convId || !list.length) return;
    const maxSeq = Math.max(0, ...list.map((m) => m.seq ?? 0));
    const maxMsgId = list.reduce((max, m) => Math.max(max, m.msgId), 0);
    if (!maxMsgId) return;
    const targets = list.filter((m) => m.senderId !== userId && m.msgId > 0);
    if (!targets.length) return;
    for (const m of targets) sendReceipt(convId, m.msgId, 0);
    useMsgStore.getState().markRead(convId, maxMsgId);
    void maxSeq; // seq 是当前水位上限，回执按 msgId 逐条发。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list.length, convId, userId]);

  // 切会话清空选中，避免把上一个会话的消息带进复制结果。
  useEffect(() => {
    setSelected(new Set());
    setSheetMsg(null);
  }, [convId]);

  const title = conversationTitle(conv, convId);

  const handleRecall = async (msgId: number) => {
    const ok = await confirm({ message: t('msg.recallConfirm'), confirmText: t('msg.action.recall'), danger: true });
    if (!ok) return;
    try {
      await sendMutation(convId, msgId, true);
      useMsgStore.getState().applyTombstone(convId, msgId, true);
      pushToast(t('msg.recalling'), 'info');
    } catch {
      pushToast(t('error.requestFailed'), 'error');
    }
  };

  const handleDelete = async (msgId: number) => {
    const ok = await confirm({ message: t('msg.deleteConfirm'), confirmText: t('common.delete'), danger: true });
    if (!ok) return;
    try {
      await sendMutation(convId, msgId, false);
      useMsgStore.getState().applyTombstone(convId, msgId, true);
      pushToast(t('msg.deleted'), 'info');
    } catch {
      pushToast(t('error.requestFailed'), 'error');
    }
  };

  const [editOpen, setEditOpen] = useState(false);
  const [editMsgId, setEditMsgId] = useState(0);
  const [editText, setEditText] = useState('');
  const [forwardOpen, setForwardOpen] = useState(false);
  const [forwardMsgId, setForwardMsgId] = useState(0);
  const [forwardTarget, setForwardTarget] = useState<number | null>(null);

  const handleEdit = (msgId: number, text: string) => {
    setEditMsgId(msgId);
    setEditText(text);
    setEditOpen(true);
  };

  const submitEdit = async () => {
    if (!editText.trim() || !editMsgId) return;
    const origText = useMsgStore.getState().listOf(convId).find((m) => m.msgId === editMsgId)?.text ?? '';
    try {
      await sendEdit(convId, editMsgId, editText.trim());
      useMsgStore.getState().updateText(convId, editMsgId, editText.trim());
      setEditOpen(false);
      setEditMsgId(0);
    } catch {
      // 8s 超时/失败：回滚乐观文本，不假装编辑成功。
      useMsgStore.getState().updateText(convId, editMsgId, origText);
      pushToast(t('error.requestFailed'), 'error');
    }
  };

  const handleForward = (msgId: number) => {
    setForwardMsgId(msgId);
    setForwardTarget(null); // 必须用户主动点选，禁止隐式默认（罪③）。
    const others = Object.values(useConvStore.getState().conversations).filter((c) => c.convId !== convId);
    if (!others.length) {
      pushToast(t('msg.forwardNoTarget'), 'warn');
      return;
    }
    setForwardOpen(true);
  };

  const submitForward = async () => {
    if (!forwardTarget || !forwardMsgId) return;
    try {
      await sendForward(convId, forwardTarget, forwardMsgId);
      const target = useConvStore.getState().conversations[forwardTarget];
      pushToast(t('msg.forwarded', { title: target ? conversationTitle(target, forwardTarget) : String(forwardTarget) }), 'info');
      setForwardOpen(false);
    } catch {
      pushToast(t('error.requestFailed'), 'error');
    }
  };

  const handleRetry = (msgId: number) => {
    const message = list.find((m) => m.msgId === msgId);
    if (!message) return;
    useMsgStore.getState().setStatus(convId, msgId, 'pending');
    const ok = sendMessage({
      convId,
      text: message.text,
      media: message.media,
      replyTo: message.replyTo,
      mentions: message.mentions,
      clientMsgId: message.clientMsgId ?? `retry-${Date.now()}`,
    });
    if (!ok) useMsgStore.getState().setStatus(convId, msgId, 'failed');
  };

  const toggleSelect = useCallback((key: string, additive: boolean) => {
    setSelected((prev) => {
      const next = new Set(additive ? prev : []);
      if (prev.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  // 复制选中消息：`[HH:mm] 发送者: 正文`，与参考实现的多选复制格式一致。
  const copySelected = useCallback(async () => {
    const chosen = list.filter((m) => selected.has(messageKey(m)));
    if (!chosen.length) return;
    const lines = chosen.map((m) => {
      const who = m.senderId === userId ? t('msg.you') : t('msg.senderN', { id: m.senderId });
      const body = m.tombstone
        ? t('msg.tombstone')
        : m.text || (m.media?.length ? t('msg.mediaPlaceholder') : '');
      return `[${formatTime(m.sentAt)}] ${who}: ${body}`;
    });
    const ok = await copyText(lines.join('\n'));
    pushToast(
      ok ? t('msg.copiedCount', { n: chosen.length }) : t('msg.copyFailed'),
      ok ? 'info' : 'error',
    );
    if (ok) setSelected(new Set());
  }, [list, selected, userId, pushToast]);

  // 多选键盘协议（借鉴参考实现）：Esc 取消、Ctrl/Cmd+C 复制、↑/↓ 在消息间移动。
  useEffect(() => {
    if (!selected.size) return;
    const onKey = (event: KeyboardEvent) => {
      const active = document.activeElement as HTMLElement | null;
      const typing =
        !!active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable);
      if (event.key === 'Escape') {
        setSelected(new Set());
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c' && !typing) {
        event.preventDefault();
        void copySelected();
        return;
      }
      if (!typing && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
        const keys = list.map(messageKey);
        if (!keys.length) return;
        event.preventDefault();
        const current = keys.find((key) => selected.has(key));
        const index = current ? keys.indexOf(current) : -1;
        const nextIndex =
          event.key === 'ArrowUp'
            ? Math.max(0, index - 1)
            : Math.min(keys.length - 1, index + 1);
        const targetKey = keys[nextIndex];
        if (!targetKey) return;
        setSelected(new Set([targetKey]));
        const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
        document
          .querySelector(`[data-mkey="${CSS.escape(targetKey)}"]`)
          ?.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected, list, copySelected]);

  const selectedCount = useMemo(
    () => list.reduce((n, m) => (selected.has(messageKey(m)) ? n + 1 : n), 0),
    [list, selected],
  );

  // 转发目标：订阅式派生，会话列表后续加载也能即时出现（不再用 getState()）。
  const forwardTargets = useMemo(
    () => Object.values(allConversations).filter((c) => c.convId !== convId),
    [allConversations, convId],
  );

  if (!convId) {
    return <EmptyState icon="chat" title={t('chat.notFoundTitle')} description={t('chat.notFoundDescription')} />;
  }

  return (
    <>
      <header className="uf-topbar">
        <IconButton
          icon="back"
          label={t('chat.backToList')}
          className="uf-only-mobile"
          onClick={() => navigate('/chats')}
        />
        <Avatar name={title} size="sm" />
        <div className="uf-col uf-grow">
          <span className="uf-topbar__title truncate">{title}</span>
          <span className="uf-topbar__sub">
            {conv?.memberCount ? t('chat.memberCount', { n: conv.memberCount }) : ''}
            {typing.length > 0 ? ` · ${t('chat.typing')}` : ''}
          </span>
        </div>
        <IconButton icon="info" label={t('chat.infoAria')} onClick={() => setInfoOpen(true)} />
      </header>

      <ConversationInfoDialog convId={convId} open={infoOpen} onClose={() => setInfoOpen(false)} />

      <MessageList
        key={convId}
        messages={list}
        currentUserId={userId}
        selectedKeys={selected}
        onToggleSelect={toggleSelect}
        onOpenActions={setSheetMsg}
        onRecall={handleRecall}
        onDelete={handleDelete}
        onForward={handleForward}
        onEdit={handleEdit}
        onRetry={handleRetry}
      />

      {selectedCount > 0 ? (
        <div className="uf-selbar" role="toolbar" aria-label={t('msg.selection')}>
          <span className="uf-selbar__count">{t('msg.selectedCount', { n: selectedCount })}</span>
          <Button small onClick={() => void copySelected()}>
            {t('msg.copy')}
          </Button>
          <IconButton icon="close" label={t('msg.clearSelection')} onClick={() => setSelected(new Set())} />
        </div>
      ) : null}

      {sheetMsg ? (
        <MessageActionSheet
          message={sheetMsg}
          mine={sheetMsg.senderId === userId}
          onClose={() => setSheetMsg(null)}
          onReply={() => {
            useReplyStore.getState().setReplyTo(sheetMsg);
          }}
          onEdit={() => handleEdit(sheetMsg.msgId, sheetMsg.text)}
          onForward={() => handleForward(sheetMsg.msgId)}
          onDelete={() => void handleDelete(sheetMsg.msgId)}
          onRecall={() => void handleRecall(sheetMsg.msgId)}
        />
      ) : null}

      <Dialog open={editOpen} onClose={() => setEditOpen(false)} title={t('msg.editTitle')}
        actions={<><Button onClick={() => setEditOpen(false)}>{t("common.cancel")}</Button><Button variant="primary" onClick={submitEdit}>{t("common.save")}</Button></>}>
        <TextInput value={editText} onChange={(e) => setEditText(e.target.value)} maxLength={2000} aria-label={t("msg.contentAria")} />
      </Dialog>

      <Dialog open={forwardOpen} onClose={() => setForwardOpen(false)} title={t('msg.forwardTitle')}
        actions={<><Button onClick={() => setForwardOpen(false)}>{t("common.cancel")}</Button><Button variant="primary" disabled={!forwardTarget} onClick={submitForward}>{t("msg.forward")}</Button></>}>
        <div className="uf-col" style={{ gap: 'var(--sp-2)' }}>
          {forwardTargets.length === 0 ? (
            <p className="uf-faint">{t('msg.forwardNoTarget')}</p>
          ) : null}
          {forwardTargets.map((c) => (
              <button key={c.convId} type="button" className="uf-conv" onClick={() => setForwardTarget(c.convId)}
                style={{ background: forwardTarget === c.convId ? 'var(--surface-2)' : undefined }}>
                <span className="uf-grow truncate">{conversationTitle(c, c.convId)}</span>
                {forwardTarget === c.convId ? <Icon name="check" size="sm" /> : null}
              </button>
            ))}
        </div>
      </Dialog>

      <Composer key={convId} convId={convId} />
    </>
  );
}

/** 会话信息占位弹窗（成员、置顶、静音等操作入口）。 */
export function ConversationInfoDialog({
  convId,
  open,
  onClose,
}: {
  convId: number;
  open: boolean;
  onClose: () => void;
}) {
  const conv = useConvStore((s) => s.conversations[convId]);
  const togglePinned = useConvStore((s) => s.togglePinned);
  const toggleMuted = useConvStore((s) => s.toggleMuted);
  const pushToast = useUiStore.getState().pushToast;

  return (
    <Dialog open={open} onClose={onClose} title={t('chat.infoAria')}>
      <div className="uf-col" style={{ gap: 'var(--sp-3)' }}>
        <div className="uf-row">
          <Avatar name={conv?.title} size="lg" />
          <div className="uf-col">
            <strong>{conversationTitle(conv, convId)}</strong>
            <span className="uf-faint">{t('chat.infoId', { convId })}</span>
          </div>
        </div>
        <hr className="uf-divider" />
        <div className="uf-row">
          <Button
            icon="list"
            onClick={() => {
              togglePinned(convId);
              pushToast(conv?.pinned ? t('chat.unpinned') : t('chat.pinned'), 'info');
            }}
          >
            {conv?.pinned ? t('chat.unpin') : t('chat.pin')}
          </Button>
          <Button
            icon="bell"
            onClick={() => {
              toggleMuted(convId);
              pushToast(conv?.muted ? t('chat.unmuted') : t('chat.muted'), 'info');
            }}
          >
            {conv?.muted ? t('chat.unmute') : t('chat.mute')}
          </Button>
        </div>
        {conv?.members?.length ? (
          <>
            <hr className="uf-divider" />
            <strong className="uf-label">{t('chat.membersLabel', { n: conv.members.length })}</strong>
            {conv.members.map((member) => (
              <div key={member.userId} className="uf-row">
                <Avatar name={`U${member.userId}`} size="sm" />
                <span className="uf-grow">{t('chat.memberRow', { userId: member.userId })}</span>
                <span className="uf-faint">{member.role === 1 ? t('chat.roleOwner') : t('chat.roleMember')}</span>
              </div>
            ))}
          </>
        ) : null}
      </div>
    </Dialog>
  );
}
