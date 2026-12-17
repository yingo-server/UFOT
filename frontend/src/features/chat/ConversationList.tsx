/** 会话列表：搜索、置顶、静音、未读、最后一条预览；底部保留“现有会话 ID”入口。 */

import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Icon } from '@/ui/primitives/Icon';
import { Avatar, Badge, Button, EmptyState, IconButton, TextInput } from '@/ui/primitives/controls';
import { useConvStore } from '@/core/store/conv';
import { conversationFromPayload } from '@/core/store/conv';
import { useUiStore } from '@/core/store/ui';
import { requestListMyConversations } from '@/core/store/bridge';
import { t } from '@/core/i18n/messages';
import { formatTime } from './timeUtil';

import { conversationTitle } from './titleUtil';

export function ConversationList() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const activeConv = /^\/chats\/([^/]+)/.exec(pathname)?.[1] ?? '';
  const query = useConvStore((s) => s.query);
  const setQuery = useConvStore((s) => s.setQuery);
  const replaceAll = useConvStore((s) => s.replaceAll);
  const loading = useConvStore((s) => s.loading);
  const pushToast = useUiStore((s) => s.pushToast);
  // 用 store 的 visible() 接通搜索（含 query 过滤 + 置顶/活跃度排序）。
  // zustand v5：订阅稳定的原始引用，通过 useMemo 派生，避免 getState() 不触发渲染。
  const conversations = useConvStore((s) => s.conversations);
  const order = useConvStore((s) => s.order);
  const items = useMemo(
    () => useConvStore.getState().visible(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [query, order, conversations],
  );
  const [manualId, setManualId] = useState('');
  const joinInputId = 'uf-join-id-input';
  const focusJoin = () => {
    const el = document.getElementById(joinInputId) as HTMLInputElement | null;
    el?.focus();
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  };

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
    <button
      key={convId}
      type="button"
      className={`uf-conv${String(convId) === activeConv ? ' uf-conv--active' : ''}`}
      aria-current={String(convId) === activeConv ? 'true' : undefined}
      onClick={() => navigate(`/chats/${convId}`)}
    >
      <Avatar name={title || t('chat.fallbackTitlePlain')} />
      <span className="uf-conv__body">
        <span className="uf-conv__row">
          <span className="uf-conv__title truncate">{title || t('chat.fallbackTitlePlain')}</span>
          <span className="uf-faint">{time ? formatTime(time) : ''}</span>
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
      </div>
      <div className="uf-list__search uf-affix">
        <TextInput
          value={query}
          type="search"
          placeholder={t('chat.searchPlaceholder')}
          onChange={(event) => setQuery(event.target.value)}
          aria-label={t('chat.searchPlaceholder')}
          className="uf-affix__input"
        />
        {query ? (
          <IconButton
            icon="close"
            label={t('chat.clearSearch')}
            size="sm"
            className="uf-affix__btn"
            onClick={() => setQuery('')}
          />
        ) : null}
      </div>

      <div className="uf-list__scroll">
        {items.length === 0 ? (
          query.trim() ? (
            <EmptyState
              icon="search"
              title={t('chat.searchEmpty', { query: query.trim() })}
              action={<Button small onClick={() => setQuery('')}>{t('chat.clearSearch')}</Button>}
            />
          ) : (
            <EmptyState
              mark
              title={t('chat.emptyTitle')}
              description={t('chat.emptyDescription')}
              action={
                <Button small onClick={focusJoin} icon="link">
                  {t('chat.emptyAction')}
                </Button>
              }
            />
          )
        ) : (
          <>
            {pinned.length > 0 ? (
              <>
                <div className="uf-list__section">{t('chat.pin')}</div>
                {pinned.map((conv) =>
                  renderItem(conv.convId, conversationTitle(conv, conv.convId), conv.lastMessage?.text ?? '', conv.lastActivity ?? conv.lastSeq ?? 0, conv.unread ?? 0, Boolean(conv.muted), true),
                )}
              </>
            ) : null}
            {others.length > 0 ? (
              <>
                {pinned.length > 0 ? <div className="uf-list__section">{t('chat.other')}</div> : null}
                {others.map((conv) =>
                  renderItem(conv.convId, conversationTitle(conv, conv.convId), conv.lastMessage?.text ?? '', conv.lastActivity ?? conv.lastSeq ?? 0, conv.unread ?? 0, Boolean(conv.muted), false),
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
          id={joinInputId}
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
