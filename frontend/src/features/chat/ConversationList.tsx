/** 会话列表：搜索、置顶、静音、未读、最后一条预览；底部保留“现有会话 ID”入口。 */

import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Icon } from '@/ui/primitives/Icon';
import { Avatar, Badge, Button, EmptyState, IconButton, TextInput } from '@/ui/primitives/controls';
import { useConvStore } from '@/core/store/conv';
import { conversationFromPayload } from '@/core/store/conv';
import { useUiStore } from '@/core/store/ui';
import { requestListMyConversations } from '@/core/store/bridge';
import { t } from '@/core/i18n/messages';

function formatTime(ts?: number): string {
  if (!ts) return '';
  const date = new Date(ts);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  }
  if (date.getFullYear() === now.getFullYear()) return `${date.getMonth() + 1}/${date.getDate()}`;
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
}

export function ConversationList() {
  const navigate = useNavigate();
  const query = useConvStore((s) => s.query);
  const setQuery = useConvStore((s) => s.setQuery);
  const replaceAll = useConvStore((s) => s.replaceAll);
  const loading = useConvStore((s) => s.loading);
  const pushToast = useUiStore((s) => s.pushToast);
  // 不调用 store 方法生成新数组（zustand v5 的 useSyncExternalStore 陷阱）：
  // 直接订阅稳定的原始引用，本地 useMemo 派生。
  const conversations = useConvStore((s) => s.conversations);
  const order = useConvStore((s) => s.order);
  const items = useMemo(
    () => order.map((id) => conversations[id]).filter((c): c is NonNullable<typeof c> => Boolean(c)),
    [order, conversations],
  );
  const [manualId, setManualId] = useState('');

  const refresh = async () => {
    useConvStore.setState({ loading: true });
    try {
      const result = await requestListMyConversations();
      const body = result.body as { items?: Record<string, unknown>[] } | undefined;
      const items = (body?.items ?? [])
        .map((item) => conversationFromPayload(item))
        .filter((c): c is NonNullable<typeof c> => Boolean(c));
      replaceAll(items);
    } catch (error) {
      error instanceof Error ? console.error(error) : undefined;
      pushToast(t('chat.listFailed'), 'error');
    } finally {
      useConvStore.setState({ loading: false });
    }
  };

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pinned = useMemo(() => items.filter((c) => c.pinned), [items]);
  const others = useMemo(() => items.filter((c) => !c.pinned), [items]);

  const renderItem = (
    convId: number,
    title: string,
    lastText: string,
    time: number,
    unread: number,
    muted: boolean,
    isPinned: boolean,
  ) => (
    <button key={convId} type="button" className="uf-conv" onClick={() => navigate(`/chats/${convId}`)}>
      <Avatar name={title || t('chat.fallbackTitlePlain')} />
      <span className="uf-conv__body">
        <span className="uf-conv__row">
          <span className="uf-conv__title truncate">{title || `会话 ${convId}`}</span>
          <span className="uf-faint">{formatTime(time)}</span>
        </span>
        <span className="uf-conv__row">
          <span className="uf-conv__preview truncate">{lastText || t('msg.empty')}</span>
          {muted ? <Icon name="bell" size="sm" className="uf-faint" /> : null}
          {isPinned ? <Icon name="list" size="sm" className="uf-faint" /> : null}
          {unread > 0 ? <Badge count={unread} tone="blue" /> : null}
        </span>
      </span>
    </button>
  );

  return (
    <>
      <div className="uf-list__top">
        <span className="uf-grow uf-topbar__title">{t('nav.chats')}</span>
        <IconButton icon="refresh" label={t('chat.refreshAria')} onClick={() => void refresh()} />
        <TextInput
          value={query}
          placeholder={t('chat.searchPlaceholder')}
          onChange={(event) => setQuery(event.target.value)}
          aria-label={t('chat.searchPlaceholder')}
        />
      </div>

      <div className="uf-list__scroll">
        {items.length === 0 ? (
          <EmptyState icon="chat" title={t('chat.emptyTitle')} description="输入现有会话 ID 可进入聊天。" />
        ) : (
          <>
            {pinned.length > 0 ? (
              <>
                <div className="uf-list__section">{t('chat.pin')}</div>
                {pinned.map((conv) =>
                  renderItem(conv.convId, conv.title, conv.lastMessage?.text ?? '', conv.lastActivity ?? conv.lastSeq ?? 0, conv.unread ?? 0, Boolean(conv.muted), true),
                )}
              </>
            ) : null}
            {others.length > 0 ? (
              <>
                {pinned.length > 0 ? <div className="uf-list__section">{t('chat.other')}</div> : null}
                {others.map((conv) =>
                  renderItem(conv.convId, conv.title, conv.lastMessage?.text ?? '', conv.lastActivity ?? conv.lastSeq ?? 0, conv.unread ?? 0, Boolean(conv.muted), false),
                )}
              </>
            ) : null}
          </>
        )}
        {loading && items.length > 0 ? (
          <div className="uf-faint" style={{ padding: 'var(--sp-2) var(--sp-3)' }}>{t('chat.refreshing')}</div>
        ) : null}
      </div>

      <div className="uf-list__footer" style={{ display: 'flex', gap: 'var(--sp-2)', alignItems: 'center', flexWrap: 'wrap' }}>
        <TextInput
          value={manualId}
          inputMode="numeric"
          placeholder={t('chat.manualIdPlaceholder')}
          aria-label={t('chat.manualIdPlaceholder')}
          onChange={(event) => setManualId(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && manualId.trim()) navigate(`/chats/${manualId.trim()}`);
          }}
        />
        <Button small style={{ flex: 'none', whiteSpace: 'nowrap' }} disabled={!manualId.trim()} onClick={() => navigate(`/chats/${manualId.trim()}`)}>{t("common.join")}</Button>
      </div>
    </>
  );
}
