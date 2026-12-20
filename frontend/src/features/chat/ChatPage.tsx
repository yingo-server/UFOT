/** 会话详情（ChatGPT Web 复刻版）：顶栏 + 消息流 + 输入区。 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { t } from '@/core/i18n/messages';
import { useParams } from 'react-router-dom';
import { Avatar, Button, EmptyState, IconButton, TextInput } from '@/ui/primitives/controls';
import { Icon } from '@/ui/primitives/Icon';
import { Dialog } from '@/ui/primitives/Dialog';
import { useConfirm } from '@/ui/primitives/confirm';
import { MessageList } from './MessageList';
import { MessageActionSheet } from './MessageActionSheet';
import { EditDialog } from './EditDialog';
import { ForwardDialog } from './ForwardDialog';
import { Composer } from './Composer';
import { useReplyStore } from './replyStore';
import { conversationTitle, userLabel } from './titleUtil';
import { formatListTime } from './timeUtil';
import { ConvType } from '@/core/domain/conv';
import { useConvStore, conversationFromPayload } from '@/core/store/conv';
import { useProfileStore } from '@/core/store/profiles';
import { useMsgStore } from '@/core/store/msg';
import { useAuthStore } from '@/core/store/auth';
import { useUiStore } from '@/core/store/ui';
import { requestSync, requestMemberOp, requestListMembers, requestSetRole, requestSearchMessages, requestBlock, requestListBlocks, requestPin, requestListPins, requestMute, sendReceipt, sendMutation, sendForward, sendMessage, sendEdit, useConnStore } from '@/core/store/bridge';
import { UserSearchBox } from './UserSearchBox';
import type { UserHit } from './userSearch';
import type { ChatMessage } from '@/core/domain/types';

const NO_TYPING: readonly number[] = [];

export function ChatPage() {
  const { convId: rawConvId } = useParams();
  const convId = Number(rawConvId ?? 0);
  const conv = useConvStore((s) => s.conversations[convId]);
  const convsLoaded = useConvStore((s) => s.loaded);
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
  const [historyLoading, setHistoryLoading] = useState(true);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchDone, setSearchDone] = useState(false);
  const [searchHits, setSearchHits] = useState<
    { msgId: number; senderId: number; sentAt: number; text: string }[]
  >([]);
  const [pinnedIds, setPinnedIds] = useState<number[]>([]);
  const [syncFailed, setSyncFailed] = useState(false);
  const [syncTry, setSyncTry] = useState(0);
  const [historyLimit, setHistoryLimit] = useState(200);
  const [loadingEarlier, setLoadingEarlier] = useState(false);

  const list = messages ?? [];

  const convIdRef = useRef(convId);
  convIdRef.current = convId;
  const searchSeq = useRef(0);

  // 切会话重置搜索面板 + 回复态（replyStore 是全局单例，不清会把旧会话引用带过去）。
  useEffect(() => {
    searchSeq.current += 1;
    setSearchOpen(false);
    setSearchQuery('');
    setSearchHits([]);
    setSearchBusy(false);
    setSearchDone(false);
    useReplyStore.getState().setReplyTo(null);
  }, [convId]);

  const runSearch = async () => {
    const q = searchQuery.trim();
    if (!q || !convId) return;
    const seq = ++searchSeq.current;
    const cid = convId;
    setSearchBusy(true);
    setSearchDone(false);
    try {
      const res = await requestSearchMessages(convId, q, 30);
      if (seq !== searchSeq.current || cid !== convIdRef.current) return;
      const body = (res.body ?? {}) as Record<string, unknown>;
      const raw = Array.isArray(body.items)
        ? body.items
        : Array.isArray(body.Items)
          ? body.Items
          : [];
      const hits = raw
        .map((item) => {
          const r = (item ?? {}) as Record<string, unknown>;
          const msgId = Number(r.msgId ?? r.msg_id ?? 0);
          if (!msgId) return null;
          return {
            msgId,
            senderId: Number(r.senderId ?? r.sender_id ?? 0),
            sentAt: Number(r.sentAt ?? r.sent_at ?? 0) || Date.now(),
            text: String(r.text ?? ''),
          };
        })
        .filter((x): x is { msgId: number; senderId: number; sentAt: number; text: string } => Boolean(x));
      setSearchHits(hits);
      setSearchDone(true);
    } catch {
      if (seq === searchSeq.current) pushToast(t('error.requestFailed'), 'error');
    } finally {
      if (seq === searchSeq.current) setSearchBusy(false);
    }
  };

  const jumpToHit = async (msgId: number) => {
    const exists = () => useMsgStore.getState().listOf(convId).some((m) => m.msgId === msgId);
    if (!exists()) {
      // 命中旧消息不在已加载范围：先拉更大范围（500 条）再跳转。
      try {
        await requestSync(convId, 0, 500);
        setHistoryLimit((v) => Math.max(v, 500));
      } catch {
        /* 拉取失败仍给提示 */
      }
    }
    if (!exists()) {
      pushToast(t('chat.searchHitNotLoaded'), 'warn');
      return;
    }
    window.dispatchEvent(new CustomEvent('ufot:jump-msg', { detail: { msgId } }));
  };

  // 首次历史到达前显示「正在同步消息…」；同步失败显示重试而不是「还没有消息」。
  useEffect(() => {
    setHistoryLoading(true);
    setSyncFailed(false);
  }, [convId]);
  useEffect(() => {
    if (list.length > 0) setHistoryLoading(false);
  }, [list.length]);

  // 首次进入 / 重连后：拉历史（sinceSeq=0 全量；已拉过则按本地 lastSeq 增量补拉）。
  // 等 WS open；以服务端 9 SYNC_RESULT 结束加载，失败可重试。
  const connState = useConnStore((s) => s.state);
  useEffect(() => {
    if (!convId || connState !== 'open') return;
    let alive = true;
    if (historyLoaded.current.has(convId)) {
      const lastSeq = useMsgStore.getState().lastSeq[convId] ?? 0;
      setSyncFailed(false);
      void requestSync(convId, lastSeq, 200)
        .then(() => {
          if (!alive) return;
          setHistoryLoading(false);
          setSyncFailed(false);
        })
        .catch(() => {
          if (!alive) return;
          historyLoaded.current.delete(convId);
          setHistoryLoading(false);
          setSyncFailed(true);
        });
      return;
    }
    // 成功后才记为已加载：连接中断/失败时下次 open 会重新全量拉。
    setHistoryLoading(true);
    setSyncFailed(false);
    void requestSync(convId, 0, 200)
      .then(() => {
        if (!alive) return;
        historyLoaded.current.add(convId);
        setHistoryLoading(false);
        setSyncFailed(false);
      })
      .catch(() => {
        if (!alive) return;
        historyLoaded.current.delete(convId);
        setHistoryLoading(false);
        setSyncFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [convId, connState, syncTry]);

  // 已加载窗口展示完（200/500 条）时，再向服务端拉更大范围的历史。
  const loadEarlier = async () => {
    if (loadingEarlier) return;
    setLoadingEarlier(true);
    try {
      const nextLimit = Math.min(500, historyLimit + 200);
      await requestSync(convId, 0, nextLimit);
      setHistoryLimit(nextLimit);
    } catch {
      pushToast(t('error.requestFailed'), 'error');
    } finally {
      setLoadingEarlier(false);
    }
  };

  // 221 PIN：进入会话后拉取置顶消息列表（930 op11）。
  useEffect(() => {
    setPinnedIds([]);
    if (!convId || connState !== 'open') return;
    let alive = true;
    requestListPins(convId)
      .then((ids) => {
        if (alive) setPinnedIds(ids);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [convId, connState]);

  // 进入会话 + 收到新消息：只对「本次新增」的他人消息补发已读回执。
  // 用 msgId 水位避免每来一条新消息就把整屏历史回执重发一遍。
  const readWatermark = useRef<Record<number, number>>({});
  useEffect(() => {
    if (!convId) return;
    // 只在页面可见时确认已读：后台标签页收到消息不该被标已读（会吞掉通知/未读）。
    const acknowledge = () => {
      if (document.hidden) return;
      const current = useMsgStore.getState().messages[convId] ?? [];
      if (!current.length) return;
      // 打开会话后把最新一条同步到会话列表（侧边栏预览/时间即时更新）。
      const latest = current[current.length - 1];
      if (latest) useConvStore.getState().touch(convId, latest);
      const maxMsgId = current.reduce((max, m) => Math.max(max, m.msgId), 0);
      if (!maxMsgId) return;
      const since = readWatermark.current[convId] ?? 0;
      // 只对最新一条他人消息发一次回执（打开 200 条历史不再瞬间打 200 帧）。
      let maxOtherId = 0;
      for (const m of current) {
        if (m.senderId !== userId && m.msgId > maxOtherId) maxOtherId = m.msgId;
      }
      if (maxOtherId > since) sendReceipt(convId, maxOtherId, 0);
      readWatermark.current[convId] = Math.max(since, maxMsgId);
      useMsgStore.getState().markRead(convId, maxMsgId);
      useConvStore.getState().clearUnread(convId);
    };
    acknowledge();
    document.addEventListener('visibilitychange', acknowledge);
    window.addEventListener('focus', acknowledge);
    return () => {
      document.removeEventListener('visibilitychange', acknowledge);
      window.removeEventListener('focus', acknowledge);
    };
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

  const toggleMessagePin = async (msgId: number, pinned: boolean) => {
    try {
      await requestPin(convId, msgId, pinned);
      setPinnedIds((prev) =>
        pinned ? (prev.includes(msgId) ? prev : [msgId, ...prev]) : prev.filter((id) => id !== msgId),
      );
      pushToast(t(pinned ? 'chat.messagePinned' : 'chat.messageUnpinned'), 'info');
    } catch {
      pushToast(t('error.requestFailed'), 'error');
    }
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

  if (!convId || (convsLoaded && !conv)) {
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
        <IconButton
          id="uf-chat-search-btn"
          icon="search"
          label={t('chat.searchMessages')}
          active={searchOpen}
          aria-expanded={searchOpen}
          onClick={() => setSearchOpen((v) => !v)}
        />
        <IconButton icon="info" label={t('chat.infoAria')} onClick={() => setInfoOpen(true)} />
      </header>

      {searchOpen ? (
        <section className="uf-msgsearch" aria-label={t('chat.searchMessages')}>
          <form
            className="uf-msgsearch__form"
            onSubmit={(event) => {
              event.preventDefault();
              void runSearch();
            }}
          >
            <Icon name="search" size="sm" />
            <TextInput
              className="uf-msgsearch__input"
              value={searchQuery}
              autoFocus
              placeholder={t('chat.searchMessagesPlaceholder')}
              aria-label={t('chat.searchMessagesPlaceholder')}
              onChange={(event) => setSearchQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Escape') return;
                event.preventDefault();
                setSearchOpen(false);
                setSearchQuery('');
                setSearchHits([]);
                setSearchDone(false);
                window.requestAnimationFrame(() => (document.getElementById('uf-chat-search-btn') as HTMLButtonElement | null)?.focus());
              }}
            />
            <Button
              type="submit"
              small
              variant="primary"
              loading={searchBusy}
              disabled={!searchQuery.trim()}
            >
              {t('chat.searchGo')}
            </Button>
            <IconButton
              icon="close"
              label={t('chat.closeSearch')}
              onClick={() => {
                setSearchOpen(false);
                setSearchQuery('');
                setSearchHits([]);
                setSearchDone(false);
              }}
            />
          </form>
          {searchHits.length > 0 ? (
            <div className="uf-msgsearch__list" role="list">
              {searchHits.map((hit) => (
                <button
                  key={hit.msgId}
                  type="button"
                  role="listitem"
                  className="uf-msgsearch__hit"
                  onClick={() => jumpToHit(hit.msgId)}
                >
                  <span className="uf-msgsearch__who">{userLabel(hit.senderId)}</span>
                  <span className="uf-msgsearch__time">{formatListTime(hit.sentAt)}</span>
                  <span className="uf-msgsearch__text truncate">{hit.text}</span>
                </button>
              ))}
            </div>
          ) : searchDone ? (
            <p className="uf-msgsearch__empty">{t('chat.searchNoMessages')}</p>
          ) : null}
        </section>
      ) : null}

      {pinnedIds.length > 0 ? (
        <div className="uf-pinnedbar" aria-label={t('chat.pinnedMessages')}>
          {pinnedIds.slice(0, 3).map((id) => {
            const target = list.find((m) => m.msgId === id);
            const label = target
              ? target.tombstone
                ? t('msg.tombstone')
                : target.text || t('msg.mediaPlaceholder')
              : t('chat.pinnedMsgId', { id });
            return (
              <div key={id} className="uf-pinnedbar__item">
                <button
                  type="button"
                  className="uf-pinnedbar__jump"
                  onClick={() =>
                    window.dispatchEvent(new CustomEvent('ufot:jump-msg', { detail: { msgId: id } }))
                  }
                >
                  <Icon name="pin" size="sm" />
                  <span className="truncate">{label}</span>
                </button>
                <IconButton
                  icon="close"
                  label={t('chat.unpinMessage')}
                  size="sm"
                  onClick={() => void toggleMessagePin(id, false)}
                />
              </div>
            );
          })}
        </div>
      ) : null}

      <ConversationInfoDialog convId={convId} open={infoOpen} onClose={() => setInfoOpen(false)} />

      <MessageList
        key={convId}
        messages={list}
        currentUserId={userId}
        showSenders={showSenders}
        senderName={userLabel}
        typing={typing}
        loading={historyLoading}
        syncFailed={syncFailed}
        onRetrySync={() => setSyncTry((v) => v + 1)}
        canLoadEarlier={list.length >= historyLimit}
        loadingEarlier={loadingEarlier}
        onLoadEarlier={() => void loadEarlier()}
        pinnedIds={pinnedIds}
        onTogglePin={(id, pinned) => void toggleMessagePin(id, pinned)}
        onOpenActions={setSheetMsg}
        onRecall={handleRecall}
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
          onRecall={() => void handleRecall(sheetMsg.msgId)}
          pinned={pinnedIds.includes(sheetMsg.msgId)}
          onTogglePin={() =>
            void toggleMessagePin(sheetMsg.msgId, !pinnedIds.includes(sheetMsg.msgId))
          }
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
  const [roleBusyId, setRoleBusyId] = useState(0);
  const [membersLoading, setMembersLoading] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [blockBusy, setBlockBusy] = useState(false);
  const [muteBusyId, setMuteBusyId] = useState(0);

  useEffect(() => {
    if (open) {
      setAddOpen(false);
      setAdding(false);
      setRemovingId(0);
      setRoleBusyId(0);
    }
  }, [open]);

  // 大群（>100 人）的 202 快照不带成员：打开弹窗时走 930 op6 拉一次全量成员。
  useEffect(() => {
    if (!open) return;
    const current = useConvStore.getState().conversations[convId];
    if (!current || current.convType !== ConvType.GROUP) return;
    const needsFetch = current.members.length === 0 || Boolean(current.membersOmitted);
    if (!needsFetch) return;
    let cancelled = false;
    setMembersLoading(true);
    requestListMembers(convId)
      .then((res) => {
        if (cancelled || !res.body || typeof res.body !== 'object') return;
        const body = res.body as Record<string, unknown>;
        const parsed = conversationFromPayload(body);
        if (!parsed) return;
        useConvStore.getState().upsertFromPayload(body);
        useProfileStore.getState().ensure(parsed.members.map((m) => m.userId));
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setMembersLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, convId]);

  const members = useMemo(
    () => [...(conv?.members ?? [])].sort((a, b) => b.role - a.role || a.userId - b.userId),
    [conv?.members],
  );
  const isGroup = conv?.convType === ConvType.GROUP;
  const myRole = members.find((m) => m.userId === selfId)?.role ?? 0;
  const canManage = isGroup && myRole >= 1;
  const peerId = !isGroup ? members.find((m) => m.userId !== selfId)?.userId ?? 0 : 0;

  // 451/452：打开单聊信息时读取黑名单状态（940 op6），刷新后不再显示旧状态。
  useEffect(() => {
    if (!open || !peerId) {
      setBlocked(false);
      return;
    }
    let alive = true;
    requestListBlocks()
      .then((ids) => {
        if (alive) setBlocked(ids.includes(peerId));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [open, peerId]);

  const toggleMemberMute = async (userId: number, muted: boolean) => {
    setMuteBusyId(userId);
    try {
      const until = muted ? 0 : Math.floor(Date.now() / 1000) + 3600;
      await requestMute(convId, until, userId);
      useConvStore.getState().applyMemberMute(convId, userId, until);
      pushToast(
        t(muted ? 'chat.unmuteMemberDone' : 'chat.muteMemberDone'),
        'info',
      );
    } catch {
      pushToast(t('chat.muteMemberFailed'), 'error');
    } finally {
      setMuteBusyId(0);
    }
  };

  const toggleBlock = async () => {
    if (!peerId || blockBusy) return;
    const next = !blocked;
    if (next) {
      const ok = await confirm({
        message: t('chat.blockConfirm'),
        confirmText: t('chat.block'),
        danger: true,
      });
      if (!ok) return;
    }
    setBlockBusy(true);
    try {
      await requestBlock(peerId, next);
      setBlocked(next);
      pushToast(next ? t('chat.blocked') : t('chat.unblocked'), 'info');
    } catch {
      pushToast(t('chat.blockFailed'), 'error');
    } finally {
      setBlockBusy(false);
    }
  };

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

  const changeRole = async (userId: number, role: number) => {
    setRoleBusyId(userId);
    try {
      await requestSetRole(convId, [userId], role);
      useConvStore.getState().applyMemberRole(convId, [userId], role);
      pushToast(role >= 1 ? t('chat.promoteDone') : t('chat.demoteDone'), 'info');
    } catch {
      pushToast(t('chat.roleChangeFailed'), 'error');
    } finally {
      setRoleBusyId(0);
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
              const next = !conv?.pinned;
              void requestPin(convId, 0, next)
                .then(() => {
                  togglePinned(convId);
                  pushToast(next ? t('chat.pinned') : t('chat.unpinned'), 'info');
                })
                .catch(() => pushToast(t('error.requestFailed'), 'error'));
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
          {peerId ? (
            <Button icon="ban" disabled={blockBusy} onClick={() => void toggleBlock()}>
              {blocked ? t('chat.unblock') : t('chat.block')}
            </Button>
          ) : null}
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
              {membersLoading && members.length === 0 ? (
                <p className="uf-faint" style={{ margin: 0 }}>{t('chat.membersLoading')}</p>
              ) : members.length === 0 ? (
                <p className="uf-faint" style={{ margin: 0 }}>{t('chat.membersEmpty')}</p>
              ) : (
                members.map((member) => {
                  const other = member.userId !== selfId;
                  const removable = canManage && other && member.role < myRole;
                  const canPromote = canManage && other && member.role === 0;
                  const canDemote = canManage && other && member.role === 1 && myRole >= 2;
                  const mutedNow = member.mutedUntil > Date.now() / 1000;
                  const canMute = canManage && other && member.role < myRole;
                  const busy =
                    roleBusyId === member.userId || removingId === member.userId || muteBusyId === member.userId;
                  return (
                    <div key={member.userId} className="uf-row uf-memberrow">
                      <Avatar name={userLabel(member.userId)} size="sm" />
                      <span className="uf-grow truncate">
                        {userLabel(member.userId)}
                        {member.userId === selfId ? ` (${t('msg.you')})` : ''}
                      </span>
                      <span className="uf-faint uf-memberrole">
                        {roleLabel(member.role)}
                        {mutedNow ? ` · ${t('chat.mutedTag')}` : ''}
                      </span>
                      {canMute ? (
                        <IconButton
                          icon={mutedNow ? 'volume' : 'volumeOff'}
                          label={`${mutedNow ? t('chat.unmuteMember') : t('chat.muteMember')}: ${userLabel(member.userId)}`}
                          size="sm"
                          disabled={busy}
                          onClick={() => void toggleMemberMute(member.userId, mutedNow)}
                        />
                      ) : null}
                      {canDemote ? (
                        <IconButton
                          icon="shield"
                          label={`${t('chat.demoteAdmin')}: ${userLabel(member.userId)}`}
                          size="sm"
                          disabled={busy}
                          onClick={() => void changeRole(member.userId, 0)}
                        />
                      ) : null}
                      {canPromote ? (
                        <IconButton
                          icon="shield"
                          label={`${t('chat.promoteAdmin')}: ${userLabel(member.userId)}`}
                          size="sm"
                          disabled={busy}
                          onClick={() => void changeRole(member.userId, 1)}
                        />
                      ) : null}
                      {removable ? (
                        <IconButton
                          icon="trash"
                          label={`${t('chat.removeMember')}: ${userLabel(member.userId)}`}
                          size="sm"
                          danger
                          disabled={busy}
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
