/**
 * 应用外壳：侧边导航（桌面）、底部标签栏（手机）、连接状态指示。
 * 只保留会话与设置两个真实可用的页面。
 */

import { NavLink, Outlet } from 'react-router-dom';
import { Icon } from '@/ui/primitives/Icon';
import { useConnStore } from '@/core/store/bridge';
import { useUiStore } from '@/core/store/ui';
import { t } from '@/core/i18n/messages';

export function AppShell() {
  const state = useConnStore((s) => s.state);
  const latency = useConnStore((s) => s.latencyMs);
  const pushToast = useUiStore((s) => s.pushToast);

  const connLabel =
    state === 'open'
      ? t('conn.connected')
      : state === 'connecting'
        ? t('conn.connecting')
        : state === 'reconnecting'
          ? t('conn.reconnecting')
          : state === 'failed'
            ? t('conn.failed')
            : t('conn.disconnected');

  return (
    <div className="uf-shell">
      <nav className="uf-rail" aria-label={t('nav.mainNavigation')}>
        <span className="uf-rail__logo" title="UFOT">UF</span>
        <NavLink to="/chats" className={({ isActive }) => `uf-rail__item${isActive ? ' uf-rail__item--active' : ''}`} aria-label={t('nav.chats')}>
          <Icon name="chat" />
        </NavLink>
        <NavLink to="/me" className={({ isActive }) => `uf-rail__item${isActive ? ' uf-rail__item--active' : ''}`} aria-label={t('nav.me')}>
          <Icon name="user" />
        </NavLink>
        <div className="uf-grow" />
        <button
          type="button"
          className="uf-rail__item"
          aria-label={t('conn.statusLabel', { label: connLabel })}
          title={`${connLabel}${latency ? ` · ${latency}ms` : ''}`}
          onClick={() =>
            pushToast(
              state === 'open'
                ? t('conn.connectedLatency', { n: latency ?? 0 })
                : connLabel,
              state === 'open' ? 'info' : 'warn',
            )
          }
        >
          <Icon name="online" />
        </button>
      </nav>

      <main id="main" className="uf-main"><Outlet /></main>

      <nav className="uf-bottomtabs" aria-label={t('nav.bottom')}>
        <NavLink to="/chats" className={({ isActive }) => `uf-bottomtabs__item${isActive ? ' uf-bottomtabs__item--active' : ''}`}>
          <Icon name="chat" />
          <span>{t('nav.chats')}</span>
        </NavLink>
        <NavLink to="/me" className={({ isActive }) => `uf-bottomtabs__item${isActive ? ' uf-bottomtabs__item--active' : ''}`}>
          <Icon name="user" />
          <span>{t('nav.me')}</span>
        </NavLink>
      </nav>
    </div>
  );
}
