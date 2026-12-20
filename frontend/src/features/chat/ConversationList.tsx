/**
 * 侧边栏：新会话、搜索、会话列表（标题 + 最近消息预览 + 时间 + 未读 / ⋯ 菜单）、
 * 底部「我的」与连接状态。折叠态（图标栏）：新会话 / 菜单（aria-haspopup=menu）/ 会话首字。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { Icon } from '@/ui/primitives/Icon';
import { BrandMark } from '@/ui/primitives/BrandMark';
import { IconButton, TextInput } from '@/ui/primitives/controls';
import { Menu, type MenuItem } from '@/ui/primitives/Menu';
import { NewConversationDialog } from './NewConversationDialog';
import { copyText } from './clipboard';
import { formatListTime } from './timeUtil';
import { useConvStore, conversationFromPayload } from '@/core/store/conv';
import { useProfileStore } from '@/core/store/profiles';
import { useAuthStore } from '@/core/store/auth';
import { useUiStore } from '@/core/store/ui';
import { useConnStore, requestListMyConversations, requestPin } from '@/core/store/bridge';
import { t } from '@/core/i18n/messages';
import { conversationTitle, previewText } from './titleUtil';
import { loadDraft } from './drafts';

export interface ConversationListProps {
  /** 是否处于折叠图标栏（平板 768–1024 默认；桌面手动折叠）。 */
  collapsed?: boolean;
  onExpand?: () => void;
  onCollapse?: () => void;
}

export function ConversationList({ collapsed = false, onExpand, onCollapse }: ConversationListProps) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const activeConv = /^\/chats\/([^/]+)/.exec(pathname)?.[1] ?? '';

  const query = useConvStore((s) => s.query);
  const setQuery = useConvStore((s) => s.setQuery);
  const replaceAll = useConvStore((s) => s.replaceAll);
  const conversations = useConvStore((s) => s.conversations);
  const order = useConvStore((s) => s.order);
  const togglePinned = useConvStore((s) => s.togglePinned);
  const toggleMuted = useConvStore((s) => s.toggleMuted);
  const pushToast = useUiStore((s) => s.pushToast);
  const listLoading = useConvStore((s) => s.loading);
  const connState = useConnStore((s) => s.state);
  const latency = useConnStore((s) => s.latencyMs);
  const selfId = useAuthStore((s) => s.session?.user_id ?? 0);
  const selfName = useAuthStore((s) => s.session?.profile?.display_name ?? '');
  // 订阅资料缓存：940 op2 返回显示名后，标题与拾起态自动刷新。
  const profileNames = useProfileStore((s) => s.names);

  const rawItems = useMemo(
    () => useConvStore.getState().visible(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [query, order, conversations, profileNames],
  );
  // 单聊没有 title（展示的是对方昵称）：按展示标题搜索也要命中。
  const kw = query.trim().toLowerCase();
  const items = kw
    ? rawItems.filter(
        (item) =>
          conversationTitle(item, item.convId, selfId).toLowerCase().includes(kw) ||
          item.title.toLowerCase().includes(kw) ||
          (item.lastMessage?.text ?? '').toLowerCase().includes(kw) ||
          item.members.some((m) => (profileNames[m.userId] ?? '').toLowerCase().includes(kw)),
      )
    : rawItems;

  const [newOpen, setNewOpen] = useState(false);
  const [listFailed, setListFailed] = useState(false);
  const [retryTick, setRetryTick] = useState(0);
  const [menu, setMenu] = useState<{ convId: number; x: number; y: number } | null>(null);
  const [railMenu, setRailMenu] = useState<{ x: number; y: number } | null>(null);
  const menuReturn = useRef<HTMLElement | null>(null);

  // 连接打开时（含首次登录后、断线重连后）拉"我的会话"列表（930 op7）。
  // 不能只在挂载时拉一次：挂载瞬间 WS 可能尚未 open，requestWithReply 会以
  // requestNotReady 立即失败且不会重试 → 侧边栏永远空。
  useEffect(() => {
    if (connState !== 'open') return;
    const refresh = async () => {
      useConvStore.setState({ loading: true });
      setListFailed(false);
      try {
        const result = await requestListMyConversations();
        const body = result.body as { items?: Record<string, unknown>[] } | undefined;
        const list = (body?.items ?? [])
          .map((item) => conversationFromPayload(item))
          .filter((c): c is NonNullable<typeof c> => Boolean(c));
        replaceAll(list);
        // 单聊标题需要对方资料：拿到列表后批量取一次显示名。
        useProfileStore.getState().ensure(
          list.flatMap((c) => c.members.map((m) => m.userId)),
        );
      } catch (error) {
        if (error instanceof Error) console.debug('[ufot] conversation list failed', error.message);
        setListFailed(true);
        pushToast(t('chat.listFailed'), 'error');
      } finally {
        useConvStore.setState({ loading: false });
      }
    };
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connState, retryTick]);

  useEffect(() => {
    const onReload = () => setRetryTick((v) => v + 1);
    window.addEventListener('ufot:reload-convs', onReload);
    return () => window.removeEventListener('ufot:reload-convs', onReload);
  }, []);

  const connLabel =
    connState === 'open'
      ? t('conn.connected')
      : connState === 'connecting'
        ? t('conn.connecting')
        : connState === 'reconnecting'
          ? t('conn.reconnecting')
          : connState === 'failed'
            ? t('conn.failed')
            : t('conn.disconnected');

  const convMenuItems = (convId: number): MenuItem[] => {
    const conv = conversations[convId];
    return [
      {
        key: 'pin',
        label: conv?.pinned ? t('chat.unpin') : t('chat.pin'),
        icon: conv?.pinned ? 'pinOff' : 'pin',
        onSelect: () => {
          const next = !conv?.pinned;
          // 221 PIN（msgId=0 = 会话置顶）成功后再改本地状态，失败不回滚错觉。
          void requestPin(convId, 0, next)
            .then(() => togglePinned(convId))
            .catch(() => pushToast(t('error.requestFailed'), 'error'));
        },
      },
      {
        key: 'mute',
        label: conv?.muted ? t('chat.unmute') : t('chat.mute'),
        icon: conv?.muted ? 'volume' : 'volumeOff',
        onSelect: () => toggleMuted(convId),
      },
      {
        key: 'copy',
        label: t('chat.copyId'),
        icon: 'copy',
        onSelect: () => {
          void copyText(String(convId)).then((ok) =>
            pushToast(ok ? t('chat.idCopied') : t('msg.copyFailed'), ok ? 'info' : 'error'),
          );
        },
      },
      {
        key: 'newtab',
        label: t('chat.openNewWindow'),
        icon: 'open',
        onSelect: () => window.open(`#/chats/${convId}`, '_blank', 'noopener'),
      },
    ];
  };

  // ---------- 折叠态：仅图标 ----------
  if (collapsed) {
    return (
      <>
        <nav className="uf-sb uf-sb--rail" aria-label={t('chat.layoutList')}>
          <span className="uf-sb__railbrand" aria-hidden="true">
            <BrandMark size={22} />
          </span>
          {onExpand ? (
            <button
              type="button"
              className="uf-sb__railbtn"
              aria-label={t('chat.expandSidebar')}
              title={t('chat.expandSidebar')}
              onClick={onExpand}
            >
              <Icon name="panel" />
            </button>
          ) : null}
          <button
            type="button"
            className="uf-sb__railbtn"
            aria-label={t('chat.newChat')}
            title={t('chat.newChat')}
            onClick={() => setNewOpen(true)}
          >
            <Icon name="compose" />
          </button>
          <button
            type="button"
            className="uf-sb__railbtn"
            aria-label={t('chat.more')}
            title={t('chat.more')}
            aria-haspopup="menu"
            aria-expanded={railMenu !== null}
            onClick={(event) => {
              menuReturn.current = event.currentTarget;
              const rect = event.currentTarget.getBoundingClientRect();
              setRailMenu({ x: rect.right + 4, y: rect.top });
            }}
          >
            <Icon name="moreVertical" />
          </button>
          <div className="uf-sb__rail-list">
            {items.map((conv) => {
              const title = conversationTitle(conv, conv.convId, selfId);
              const active = String(conv.convId) === activeConv;
              return (
                <button
                  key={conv.convId}
                  type="button"
                  className={`uf-sb__rail-item${active ? ' is-active' : ''}`}
                  title={title}
                  aria-label={title}
                  aria-current={active ? 'true' : undefined}
                  onClick={() => navigate(`/chats/${conv.convId}`)}
                >
                  {(title || '?').trim().slice(0, 1).toUpperCase()}
                  {conv.unread ? <span className="uf-sb__rail-dot" aria-hidden="true" /> : null}
                </button>
              );
            })}
          </div>
          <NavLink to="/me" className="uf-sb__railbtn" aria-label={t('nav.me')} title={t('nav.me')}>
            <Icon name="settings" />
          </NavLink>
        </nav>

        <NewConversationDialog open={newOpen} onClose={() => setNewOpen(false)} />

        {railMenu ? (
          <Menu
            items={[
              { key: 'new', label: t('chat.newChat'), icon: 'compose', onSelect: () => setNewOpen(true) },
              ...(onExpand
                ? [{ key: 'expand', label: t('chat.expandSidebar'), icon: 'panel' as const, onSelect: onExpand }]
                : []),
              { key: 'me', label: t('nav.me'), icon: 'settings', onSelect: () => navigate('/me') },
              { key: 'debug', label: t('debug.title'), icon: 'audit', onSelect: () => navigate('/debug') },
            ]}
            x={railMenu.x}
            y={railMenu.y}
            onClose={() => setRailMenu(null)}
            returnFocusTo={menuReturn.current}
            ariaLabel={t('chat.menu')}
          />
        ) : null}
      </>
    );
  }

  // ---------- 展开态 ----------
  return (
    <>
      <div className="uf-sb">
        <div className="uf-sb__brand">
          <BrandMark size={22} />
          <span className="uf-sb__wordmark">UFOT</span>
          <span className="uf-grow" />
          {onCollapse ? (
            <IconButton icon="panel" label={t('chat.collapseSidebar')} onClick={onCollapse} />
          ) : null}
          <IconButton
            icon="close"
            label={t('common.close')}
            className="uf-only-mobile"
            onClick={() => useUiStore.getState().setSidebarOpen(false)}
          />
        </div>
        <button type="button" className="uf-sb__new" onClick={() => setNewOpen(true)}>
          <Icon name="compose" size="sm" />
          <span>{t('chat.newChat')}</span>
        </button>

        <div className="uf-sb__search">
          <Icon name="search" size="sm" className="uf-sb__search-icon" />
          <TextInput
            value={query}
            type="search"
            className="uf-sb__search-input"
            placeholder={t('chat.searchPlaceholder')}
            aria-label={t('chat.searchPlaceholder')}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query ? (
            <button
              type="button"
              className="uf-sb__search-clear"
              aria-label={t('chat.clearSearch')}
              title={t('chat.clearSearch')}
              onClick={() => setQuery('')}
            >
              <Icon name="close" size="sm" />
            </button>
          ) : null}
        </div>

        <nav className="uf-sb__list" aria-label={t('chat.layoutList')}>
          {items.length === 0 && listLoading ? (
            <div className="uf-sb__empty" aria-label={t('chat.listTitle')}>
              <Icon name="spinner" size="sm" spin />
            </div>
          ) : items.length === 0 && listFailed ? (
            <div className="uf-sb__empty" role="alert">
              <span>{t('chat.listFailed')}</span>
              <button type="button" className="uf-sb__empty-act" onClick={() => setRetryTick((v) => v + 1)}>
                {t('common.retry')}
              </button>
            </div>
          ) : items.length === 0 ? (
            query.trim() ? (
              <div className="uf-sb__empty">
                <span>{t('chat.searchEmpty', { query: query.trim() })}</span>
                <button type="button" className="uf-sb__empty-act" onClick={() => setQuery('')}>
                  {t('chat.clearSearch')}
                </button>
              </div>
            ) : (
              <div className="uf-sb__empty">{t('chat.emptyTitle')}</div>
            )
          ) : (
            items.map((conv) => {
              const title = conversationTitle(conv, conv.convId, selfId);
              const active = String(conv.convId) === activeConv;
              const menuOpen = menu?.convId === conv.convId;
              const last = conv.lastMessage;
              const draft = previewText(loadDraft(conv.convId));
              const preview = draft
                ? `${t('chat.draftPrefix')}${draft}`
                : last
                  ? last.tombstone
                    ? t('msg.tombstone')
                    : previewText(last.text) ||
                      (last.media?.length ? t('msg.mediaPlaceholder') : '')
                  : '';
              const time = conv.lastActivity ? formatListTime(conv.lastActivity) : '';
              return (
                <div
                  key={conv.convId}
                  className={`uf-sb__item${active ? ' uf-sb__item--active' : ''}`}
                  data-menu-open={menuOpen ? 'true' : undefined}
                >
                  <button
                    type="button"
                    className="uf-sb__item-btn"
                    aria-current={active ? 'true' : undefined}
                    onClick={() => navigate(`/chats/${conv.convId}`)}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      menuReturn.current = null;
                      setMenu({ convId: conv.convId, x: event.clientX, y: event.clientY });
                    }}
                  >
                    <span className="uf-sb__item-line">
                      {conv.pinned ? <Icon name="pin" size="sm" className="uf-sb__pin" /> : null}
                      {conv.muted ? <Icon name="bellOff" size="sm" className="uf-sb__pin" /> : null}
                      <span className="uf-sb__title truncate">{title}</span>
                      {time ? <span className="uf-sb__time">{time}</span> : null}
                    </span>
                    <span className="uf-sb__item-line uf-sb__item-line--sub">
                      <span className="uf-sb__preview truncate">
                        {preview || t('chat.noMessages')}
                      </span>
                      {conv.unread ? (
                        <span className={`uf-sb__count${conv.muted ? ' uf-sb__count--muted' : ''}`}>
                          {conv.unread > 99 ? '99+' : conv.unread}
                        </span>
                      ) : null}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="uf-sb__more"
                    aria-label={t('chat.more')}
                    title={t('chat.more')}
                    aria-haspopup="menu"
                    aria-expanded={menuOpen ? 'true' : 'false'}
                    onClick={(event) => {
                      menuReturn.current = event.currentTarget;
                      const rect = event.currentTarget.getBoundingClientRect();
                      setMenu({ convId: conv.convId, x: rect.left - 128, y: rect.bottom + 4 });
                    }}
                  >
                    <Icon name="more" size="sm" />
                  </button>
                </div>
              );
            })
          )}
        </nav>

        <div className="uf-sb__foot">
          <NavLink to="/me" className={({ isActive }) => `uf-sb__link${isActive ? ' is-active' : ''}`}>
            <Icon name="userRound" size="sm" />
            <span className="uf-grow truncate">{selfName || t('nav.me')}</span>
            <Icon name="settings" size="sm" />
          </NavLink>
          <button
            type="button"
            className="uf-sb__link uf-sb__link--conn"
            title={`${connLabel}${latency ? ` · ${latency}ms` : ''}`}
            onClick={() =>
              pushToast(
                connState === 'open'
                  ? t('conn.connectedLatency', { n: latency ?? 0 })
                  : connLabel,
                connState === 'open' ? 'info' : 'warn',
              )
            }
          >
            <span className={`uf-sb__dot${connState === 'open' ? ' uf-sb__dot--open' : ''}`} aria-hidden="true" />
            <span className="uf-grow truncate">{connLabel}</span>
            {connState === 'open' && latency ? <span className="uf-sb__latency">{latency}ms</span> : null}
          </button>
        </div>
      </div>

      <NewConversationDialog open={newOpen} onClose={() => setNewOpen(false)} />

      {menu ? (
        <Menu
          items={convMenuItems(menu.convId)}
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          returnFocusTo={menuReturn.current}
          ariaLabel={t('chat.menu')}
        />
      ) : null}
    </>
  );
}
