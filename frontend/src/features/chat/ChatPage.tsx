/** 会话详情（ChatGPT Web 复刻版）：顶栏 + 消息流 + 输入区。 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { t } from '@/core/i18n/messages';
import { useParams } from 'react-router-dom';
import { Avatar, Button, EmptyState, IconButton } from '@/ui/primitives/controls';
import { Dialog } from '@/ui/primitives/Dialog';
import { useConfirm } from '@/ui/primitives/confirm';
import { MessageList } from './MessageList';
import { MessageActionSheet } from './MessageActionSheet';
import { EditDialog } from './EditDialog';
import { ForwardDialog } from './ForwardDialog';
import { Composer } from './Composer';
import { useReplyStore } from './replyStore';
import { conversationTitle, userLabel } from './titleUtil';
import { ConvType } from '@/core/domain/conv';
import { useConvStore } from '@/core/store/conv';
import { useProfileStore } from '@/core/store/profiles';
import { useMsgStore } from '@/core/store/msg';
import { useAuthStore } from '@/core/store/auth';
import { useUiStore } from '@/core/store/ui';
import { requestSync, requestMemberOp, sendReceipt, sendMutation, sendForward, sendMessage, sendEdit, useConnStore } from '@/core/store/bridge';
import { UserSearchBox } from './UserSearchBox';
import type { UserHit } from './userSearch';
import type { ChatMessage } from '@/core/domain/types';

const NO_TYPING: readonly number[] = [];

export function ChatPage() {
  const { convId: rawConvId } = useParams();
  const convId = Number(rawConvId ?? 0);
  const conv = useConvStore((s) => s.conversations[convId]);
  const allConversations = useConvStore((s) => s.conversations);
  const messages = useMsgStore((s) => s.messages[convId]);
  const typingRaw = useMsgStore((s) => s.typing[convId]);
  const typing = typingRaw ?? NO_TYPING;
  const userId = useAuthStore((s) => s.session?.user_id ?? 0);
  const pushToast = useUiStore((s) => s.pushToast);
  const confirm = useConfirm();
  const historyLoaded = useRef<Set<number>>(new Set());
  // 订阅资料缓存：显示名到达后标题/行内发送者名称自动刷新。
  useProfileStore((s) => s.names);
  const [infoOpen, setInfoOpen] = useState(false);
  const [sheetMsg, setSheetMsg] = useState<ChatMessage | null>(null);

  const list = messages ?? [];

  // 首次进入 / 重连后：拉历史（sinceSeq=0 全量；已拉过则按本地 lastSeq 增量补拉）。
  // 必须等 WS open：连接未就绪时 sendFrame 会静默失败，之前只在挂载时发一次，
  // 登录后立刻进入会话（WS 尚未 open）会导致历史永远空白。
  const connState = useConnStore((s) => s.state);
  useEffect(() => {
    if (!convId || connState !== 'open') return;
    if (historyLoaded.current.has(convId)) {
      const lastSeq = useMsgStore.getState().lastSeq[convId] ?? 0;
      requestSync(convId, lastSeq, 200);
      return;
    }
    historyLoaded.current.add(convId);
    requestSync(convId, 0, 200);
  }, [convId, connState]);

  // 进入会话 + 收到新消息：只对「本次新增」的他人消息补发已读回执。
  // 用 msgId 水位避免每来一条新消息就把整屏历史回执重发一遍。
  const readWatermark = useRef<Record<number, number>>({});
  useEffect(() => {
    if (!convId || !list.length) return;
    // 打开会话后把最新一条同步到会话列表（侧边栏预览/时间即时更新）。
    const latest = list[list.length - 1];
    if (latest) useConvStore.getState().touch(convId, latest);
    const maxMsgId = list.reduce((max, m) => Math.max(max, m.msgId), 0);
    if (!maxMsgId) return;
    const since = readWatermark.current[convId] ?? 0;
    const targets = list.filter((m) => m.senderId !== userId && m.msgId > since);
    if (!targets.length) return;
    for (const m of targets) sendReceipt(convId, m.msgId, 0);
    readWatermark.current[convId] = Math.max(since, maxMsgId);
    useMsgStore.getState().markRead(convId, maxMsgId);
    useConvStore.getState().clearUnread(convId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list.length, convId, userId]);

  // 切会话清空长按面板。
  useEffect(() => {
    setSheetMsg(null);
  }, [convId]);

  // 进入会话并连上 WS 后，补拉成员资料（单聊标题 / 群聊发送者名称）。
  const convMembers = conv?.members;
  useEffect(() => {
    if (connState !== 'open' || !convMembers?.length) return;
    useProfileStore.getState().ensure(convMembers.map((m) => m.userId));
  }, [connState, convMembers]);

  const title = conversationTitle(conv, convId, userId);
  const showSenders = conv?.convType === ConvType.GROUP;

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
  const [forwardOpen, setForwardOpen] = useState(false);
  const [forwardMsgId, setForwardMsgId] = useState(0);

  const editInitial = useMemo(
    () => list.find((m) => m.msgId === editMsgId)?.text ?? '',
    [list, editMsgId],
  );

  const handleEdit = (msgId: number) => {
    setEditMsgId(msgId);
    setEditOpen(true);
  };

  const submitEdit = async (text: string) => {
    if (!editMsgId) return;
    const origText = useMsgStore.getState().listOf(convId).find((m) => m.msgId === editMsgId)?.text ?? '';
    try {
      await sendEdit(convId, editMsgId, text);
      useMsgStore.getState().updateText(convId, editMsgId, text);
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
    setForwardOpen(true);
  };

  const submitForward = async (targetConvId: number) => {
    if (!forwardMsgId) return;
    try {
      await sendForward(convId, targetConvId, forwardMsgId);
      const target = allConversations[targetConvId];
      pushToast(
        t('msg.forwarded', {
          title: target ? conversationTitle(target, targetConvId, userId) : String(targetConvId),
        }),
        'info',
      );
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

  if (!convId) {
    return <EmptyState icon="chat" title={t('chat.notFoundTitle')} description={t('chat.notFoundDescription')} />;
  }

  const subtitleParts: string[] = [];
  const memberTotal = conv ? (conv.memberCount ?? conv.members?.length ?? 0) : 0;
  if (conv?.convType === ConvType.GROUP && memberTotal > 0) {
    subtitleParts.push(t('chat.memberCount', { n: memberTotal }));
  }
  if (typing.length > 0) subtitleParts.push(t('chat.typing'));
  const subtitle = subtitleParts.join(' · ');

  return (
    <div className="uf-chat">
      <header className="uf-chatbar">
        <IconButton
          icon="menu"
          label={t('chat.openSidebar')}
          className="uf-only-mobile"
          onClick={() => useUiStore.getState().setSidebarOpen(true)}
        />
        <div className="uf-chatbar__main">
          <span className="uf-chatbar__title truncate">{title}</span>
          {subtitle ? <span className="uf-chatbar__sub truncate">{subtitle}</span> : null}
        </div>
        <IconButton icon="info" label={t('chat.infoAria')} onClick={() => setInfoOpen(true)} />
      </header>

      <ConversationInfoDialog convId={convId} open={infoOpen} onClose={() => setInfoOpen(false)} />

      <MessageList
        key={convId}
        messages={list}
        currentUserId={userId}
        showSenders={showSenders}
        senderName={userLabel}
        typing={typing}
        onOpenActions={setSheetMsg}
        onRecall={handleRecall}
        onDelete={handleDelete}
        onForward={handleForward}
        onEdit={handleEdit}
        onRetry={handleRetry}
      />

      {sheetMsg ? (
        <MessageActionSheet
          message={sheetMsg}
          mine={sheetMsg.senderId === userId}
          onClose={() => setSheetMsg(null)}
          onReply={() => {
            useReplyStore.getState().setReplyTo(sheetMsg);
          }}
          onEdit={() => handleEdit(sheetMsg.msgId)}
          onForward={() => handleForward(sheetMsg.msgId)}
          onDelete={() => void handleDelete(sheetMsg.msgId)}
          onRecall={() => void handleRecall(sheetMsg.msgId)}
        />
      ) : null}

      <EditDialog
        open={editOpen}
        initialText={editInitial}
        onClose={() => setEditOpen(false)}
        onSave={submitEdit}
      />

      <ForwardDialog
        open={forwardOpen}
        convId={convId}
        onClose={() => setForwardOpen(false)}
        onForward={submitForward}
      />

      <Composer key={convId} convId={convId} />
    </div>
  );
}

/** 角色：0 成员 / 1 管理员 / 2 群主（与 server/data/pipe/conv.go 一致）。 */
function roleLabel(role: number): string {
  if (role >= 2) return t('chat.roleOwner');
  if (role === 1) return t('chat.roleAdmin');
  return t('chat.roleMember');
}

/** 会话信息弹窗：成员列表、群成员管理（群主/管理员可增删）、置顶与静音。 */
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
  const selfId = useAuthStore((s) => s.session?.user_id ?? 0);
  useProfileStore((s) => s.names);
  const pushToast = useUiStore((s) => s.pushToast);
  const confirm = useConfirm();

  const [addOpen, setAddOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [removingId, setRemovingId] = useState(0);

  useEffect(() => {
    if (open) {
      setAddOpen(false);
      setAdding(false);
      setRemovingId(0);
    }
  }, [open]);

  const members = useMemo(
    () => [...(conv?.members ?? [])].sort((a, b) => b.role - a.role || a.userId - b.userId),
    [conv?.members],
  );
  const isGroup = conv?.convType === ConvType.GROUP;
  const myRole = members.find((m) => m.userId === selfId)?.role ?? 0;
  const canManage = isGroup && myRole >= 1;

  const addMember = async (user: UserHit) => {
    if (adding) return;
    setAdding(true);
    try {
      await requestMemberOp(convId, [user.userId], true);
      useConvStore.getState().applyMemberAdd(convId, [user.userId], 0);
      pushToast(t('chat.addMemberDone'), 'info');
    } catch {
      pushToast(t('chat.addMemberFailed'), 'error');
    } finally {
      setAdding(false);
    }
  };

  const removeMember = async (userId: number) => {
    const ok = await confirm({
      message: t('chat.removeMemberConfirm', { name: userLabel(userId) }),
      confirmText: t('chat.removeMember'),
      danger: true,
    });
    if (!ok) return;
    setRemovingId(userId);
    try {
      await requestMemberOp(convId, [userId], false);
      useConvStore.getState().applyMemberRemove(convId, [userId]);
      pushToast(t('chat.removeMemberDone'), 'info');
    } catch {
      pushToast(t('chat.removeMemberFailed'), 'error');
    } finally {
      setRemovingId(0);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} title={t('chat.infoAria')}>
      <div className="uf-col" style={{ gap: 'var(--sp-3)' }}>
        <div className="uf-row">
          <Avatar name={conversationTitle(conv, convId, selfId)} size="lg" />
          <div className="uf-col" style={{ minWidth: 0 }}>
            <strong className="truncate">{conversationTitle(conv, convId, selfId)}</strong>
            <span className="uf-faint">{t('chat.infoId', { convId })}</span>
          </div>
        </div>
        <hr className="uf-divider" />
        <div className="uf-row" style={{ flexWrap: 'wrap' }}>
          <Button
            icon={conv?.pinned ? 'pinOff' : 'pin'}
            onClick={() => {
              togglePinned(convId);
              pushToast(conv?.pinned ? t('chat.unpinned') : t('chat.pinned'), 'info');
            }}
          >
            {conv?.pinned ? t('chat.unpin') : t('chat.pin')}
          </Button>
          <Button
            icon={conv?.muted ? 'volume' : 'volumeOff'}
            onClick={() => {
              toggleMuted(convId);
              pushToast(conv?.muted ? t('chat.unmuted') : t('chat.muted'), 'info');
            }}
          >
            {conv?.muted ? t('chat.unmute') : t('chat.mute')}
          </Button>
        </div>

        {isGroup ? (
          <>
            <hr className="uf-divider" />
            <div className="uf-row">
              <strong className="uf-label uf-grow">
                {t('chat.membersLabel', { n: conv?.memberCount ?? members.length })}
              </strong>
              {canManage ? (
                <Button
                  small
                  icon="userPlus"
                  aria-expanded={addOpen}
                  onClick={() => setAddOpen((v) => !v)}
                >
                  {t('chat.addMember')}
                </Button>
              ) : null}
            </div>

            {addOpen && canManage ? (
              <div className="uf-memberadd">
                <UserSearchBox
                  onPick={(user) => void addMember(user)}
                  excludeIds={[selfId, ...members.map((m) => m.userId)]}
                  allowManualId
                  autoFocus
                />
                {adding ? <span className="uf-faint">{t('chat.addMember')}…</span> : null}
              </div>
            ) : null}

            <div className="uf-memberlist">
              {members.length === 0 ? (
                <p className="uf-faint" style={{ margin: 0 }}>{t('chat.membersEmpty')}</p>
              ) : (
                members.map((member) => {
                  const removable =
                    canManage && member.userId !== selfId && member.role < myRole;
                  return (
                    <div key={member.userId} className="uf-row uf-memberrow">
                      <Avatar name={userLabel(member.userId)} size="sm" />
                      <span className="uf-grow truncate">
                        {userLabel(member.userId)}
                        {member.userId === selfId ? ` (${t('msg.you')})` : ''}
                      </span>
                      <span className="uf-faint uf-memberrole">{roleLabel(member.role)}</span>
                      {removable ? (
                        <IconButton
                          icon="trash"
                          label={`${t('chat.removeMember')}: ${userLabel(member.userId)}`}
                          size="sm"
                          danger
                          disabled={removingId === member.userId}
                          onClick={() => void removeMember(member.userId)}
                        />
                      ) : null}
                    </div>
                  );
                })
              )}
            </div>
          </>
        ) : null}
      </div>
    </Dialog>
  );
}
