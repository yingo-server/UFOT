/**
 * 侧边栏（ChatGPT Web 复刻版）：新会话按钮、搜索、会话列表（hover ⋯ 菜单 / 右键同一菜单）、
 * 底部设置与连接状态。折叠态（图标栏）：新会话 / 菜单（aria-haspopup=menu，键盘可达）/ 会话首字母。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { Icon } from '@/ui/primitives/Icon';
import { IconButton, TextInput } from '@/ui/primitives/controls';
import { Menu, type MenuItem } from '@/ui/primitives/Menu';
import { NewConversationDialog } from './NewConversationDialog';
import { copyText } from './clipboard';
import { useConvStore, conversationFromPayload } from '@/core/store/conv';
import { useUiStore } from '@/core/store/ui';
import { useConnStore, requestListMyConversations } from '@/core/store/bridge';
import { t } from '@/core/i18n/messages';
import { conversationTitle } from './titleUtil';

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
  const connState = useConnStore((s) => s.state);
  const latency = useConnStore((s) => s.latencyMs);

  const items = useMemo(
    () => useConvStore.getState().visible(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [query, order, conversations],
  );

  const [newOpen, setNewOpen] = useState(false);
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
      try {
        const result = await requestListMyConversations();
        const body = result.body as { items?: Record<string, unknown>[] } | undefined;
        const list = (body?.items ?? [])
          .map((item) => conversationFromPayload(item))
          .filter((c): c is NonNullable<typeof c> => Boolean(c));
        replaceAll(list);
      } catch (error) {
        if (error instanceof Error) console.debug('[ufot] conversation list failed', error.message);
        pushToast(t('chat.listFailed'), 'error');
      } finally {
        useConvStore.setState({ loading: false });
      }
    };
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connState]);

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
        icon: 'list',
        onSelect: () => togglePinned(convId),
      },
      {
        key: 'mute',
        label: conv?.muted ? t('chat.unmute') : t('chat.mute'),
        icon: 'bell',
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
              const title = conversationTitle(conv, conv.convId);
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
        <div className="uf-sb__top">
          <button type="button" className="uf-sb__new" onClick={() => setNewOpen(true)}>
            <Icon name="compose" size="sm" />
            <span>{t('chat.newChat')}</span>
          </button>
          {onCollapse ? (
            <IconButton icon="panel" label={t('chat.collapseSidebar')} onClick={onCollapse} />
          ) : null}
        </div>

        <div className="uf-sb__search">
          <TextInput
            value={query}
            type="search"
            placeholder={t('chat.searchPlaceholder')}
            aria-label={t('chat.searchPlaceholder')}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>

        <nav className="uf-sb__list" aria-label={t('chat.layoutList')}>
          {items.length === 0 ? (
            <div className="uf-sb__empty">
              {query.trim() ? t('chat.searchEmpty', { query: query.trim() }) : t('chat.emptyTitle')}
            </div>
          ) : (
            items.map((conv) => {
              const title = conversationTitle(conv, conv.convId);
              const active = String(conv.convId) === activeConv;
              const menuOpen = menu?.convId === conv.convId;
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
                    <span className="uf-sb__title truncate">{title}</span>
                    {conv.unread ? (
                      <span className="uf-sb__count">{conv.unread > 99 ? '99+' : conv.unread}</span>
                    ) : null}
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
            <Icon name="settings" size="sm" />
            <span>{t('nav.me')}</span>
          </NavLink>
          <button
            type="button"
            className="uf-sb__link"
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
            <span>{connLabel}</span>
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
