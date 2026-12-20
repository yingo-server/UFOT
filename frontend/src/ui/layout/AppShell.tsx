/**
 * 应用外壳（ChatGPT Web 复刻版）：260px 侧边栏 + 主区。
 * - >1024：侧边栏固定展开（可手动折叠；折叠后悬停屏幕左缘 18px，延迟 100ms 展开；离开 250ms 收起）
 * - 768–1024：默认折叠为图标栏（同上悬停展开）
 * - <768：侧边栏隐藏；汉堡按钮或左缘手势拉出全屏场景（共享背景、进度驱动、可反向拖动打断）
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { ConversationList } from '@/features/chat/ConversationList';
import { useUiStore } from '@/core/store/ui';
import { useAuthStore } from '@/core/store/auth';
import { useConnStore, connectWs } from '@/core/store/bridge';
import { t, useLang } from '@/core/i18n/messages';

function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(
    () => typeof matchMedia === 'function' && matchMedia(query).matches,
  );
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const mq = matchMedia(query);
    const onChange = () => setMatches(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}

/** 软键盘遮挡修正：iOS 上 visualViewport 缩小但 100dvh 不变，把差值写进 --kb。 */
function useKeyboardInset(): void {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const apply = () => {
      const inset = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      document.documentElement.style.setProperty('--kb', `${Math.round(inset)}px`);
    };
    apply();
    vv.addEventListener('resize', apply);
    vv.addEventListener('scroll', apply);
    return () => {
      vv.removeEventListener('resize', apply);
      vv.removeEventListener('scroll', apply);
      document.documentElement.style.removeProperty('--kb');
    };
  }, []);
}

/** 501/502 全局公告 / 维护提示条（Announce 可关闭，Maintenance 常驻直到服务端更新/重连）。 */
function ServiceNoticeBar() {
  const notice = useUiStore((s) => s.serviceNotice);
  const setNotice = useUiStore((s) => s.setServiceNotice);
  if (!notice) return null;
  const level = notice.kind === 'maintenance' ? 'maintenance' : notice.level ?? 'info';
  return (
    <div className={`uf-noticebar uf-noticebar--${level}`} role="status" aria-live="polite">
      <div className="uf-noticebar__body">
        {notice.kind === 'maintenance' ? (
          <strong className="uf-noticebar__title">{t('notice.maintenance')}</strong>
        ) : notice.title ? (
          <strong className="uf-noticebar__title">{notice.title}</strong>
        ) : null}
        <span className="uf-noticebar__text">{notice.text}</span>
      </div>
      {notice.kind === 'announce' ? (
        <button type="button" className="uf-noticebar__close" aria-label={t('common.close')} onClick={() => setNotice(null)}>
          <span aria-hidden="true">×</span>
        </button>
      ) : null}
    </div>
  );
}

/** 连接中断横幅：重连中 / 连接失败 / 已断开，带重试按钮（自动重连仍在跑）。 */
function ConnectionBanner() {
  const state = useConnStore((s) => s.state);
  if (state !== 'reconnecting' && state !== 'failed' && state !== 'closed') return null;
  const label =
    state === 'reconnecting'
      ? t('conn.banner.reconnecting')
      : state === 'failed'
        ? t('conn.banner.failed')
        : t('conn.banner.closed');
  const retry = () => {
    const token = useAuthStore.getState().session?.access_token ?? null;
    if (token) connectWs(token);
  };
  return (
    <div className="uf-connbar" role="status" aria-live="polite">
      <span className="uf-grow">{label}</span>
      <button type="button" className="uf-connbar__retry" onClick={retry}>
        {t('conn.retry')}
      </button>
    </div>
  );
}

export function AppShell() {
  useLang();
  useKeyboardInset();
  const isMobile = useMedia('(max-width: 767px)');
  const isTablet = useMedia('(min-width: 768px) and (max-width: 1024px)');
  const location = useLocation();

  // 桌面手动折叠 / 折叠后悬停展开（peek）
  const [collapsed, setCollapsed] = useState(false);
  const [peek, setPeek] = useState(false);

  // 手机全屏场景
  const mobileOpen = useUiStore((s) => s.sidebarOpen);
  const setMobileOpen = useUiStore((s) => s.setSidebarOpen);
  const [dragP, setDragP] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const sidebarRef = useRef<HTMLElement | null>(null);

  const baseCollapsed = isTablet || collapsed;
  const collapsedEff = !isMobile && baseCollapsed && !peek;

  // 路由变化：关闭移动场景
  useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname, setMobileOpen]);

  // Esc 关闭移动场景
  useEffect(() => {
    if (!isMobile || !mobileOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isMobile, mobileOpen, setMobileOpen]);

  // 折叠态：鼠标进入屏幕最左 18px 区域，延迟 100ms 展开
  useEffect(() => {
    if (isMobile || !baseCollapsed || peek) return;
    let timer: number | undefined;
    const onMove = (event: MouseEvent) => {
      if (event.clientX <= 18) {
        if (timer === undefined) {
          timer = window.setTimeout(() => {
            timer = undefined;
            setPeek(true);
          }, 100);
        }
      } else if (timer !== undefined) {
        window.clearTimeout(timer);
        timer = undefined;
      }
    };
    window.addEventListener('mousemove', onMove);
    return () => {
      window.removeEventListener('mousemove', onMove);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [isMobile, baseCollapsed, peek]);

  // 展开后的收起：鼠标离开侧边栏，延迟 250ms 收起
  useEffect(() => {
    if (!peek) return;
    const el = sidebarRef.current;
    if (!el) return;
    let timer: number | undefined;
    const onEnter = () => {
      if (timer !== undefined) {
        window.clearTimeout(timer);
        timer = undefined;
      }
    };
    const onLeave = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = undefined;
        setPeek(false);
      }, 250);
    };
    el.addEventListener('mouseenter', onEnter);
    el.addEventListener('mouseleave', onLeave);
    return () => {
      el.removeEventListener('mouseenter', onEnter);
      el.removeEventListener('mouseleave', onLeave);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [peek]);

  const expand = useCallback(() => {
    if (isTablet) setPeek(true);
    else setCollapsed(false);
  }, [isTablet]);

  const collapse = useCallback(() => {
    setPeek(false);
    if (!isTablet) setCollapsed(true);
  }, [isTablet]);

  // ---- 移动端全屏场景：进度驱动 p ∈ [0,1]，手势可反向拖动打断 ----
  const startMobileDrag = useCallback(
    (mode: 'open' | 'close', startX: number) => {
      let moved = false;
      const compute = (clientX: number) => {
        const span = window.innerWidth * 0.8;
        const dx = clientX - startX;
        const raw = mode === 'open' ? dx / span : 1 + dx / span;
        return Math.min(1, Math.max(0, raw));
      };
      const move = (ev: PointerEvent) => {
        if (!moved && Math.abs(ev.clientX - startX) < 8) return;
        moved = true;
        setDragging(true);
        setDragP(compute(ev.clientX));
      };
      const up = (ev: PointerEvent) => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        if (!moved) {
          setDragP(null);
          setDragging(false);
          return;
        }
        const p = compute(ev.clientX);
        setDragP(null);
        setDragging(false);
        setMobileOpen(mode === 'open' ? p > 0.3 : p > 0.7);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    },
    [setMobileOpen],
  );

  const p = dragP ?? (mobileOpen ? 1 : 0);

  // 移动端侧栏打开：把焦点移入侧栏（inert 主区不会抢焦点）；关闭时归还。
  const beforeOpenFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!isMobile) return;
    if (mobileOpen) {
      beforeOpenFocus.current = document.activeElement as HTMLElement | null;
      const id = window.requestAnimationFrame(() => sidebarRef.current?.focus());
      return () => window.cancelAnimationFrame(id);
    }
    const prev = beforeOpenFocus.current;
    beforeOpenFocus.current = null;
    if (prev && document.contains(prev)) prev.focus();
  }, [isMobile, mobileOpen]);

  return (
    <div
      className="uf-shell"
      data-collapsed={baseCollapsed ? 'true' : 'false'}
      data-peek={peek ? 'true' : 'false'}
      data-mobile-open={mobileOpen ? 'true' : 'false'}
      data-dragging={dragging ? 'true' : 'false'}
      style={{ ['--sb-p' as string]: isMobile ? p : 0 }}
    >
      <aside
        className="uf-sidebar"
        ref={sidebarRef}
        tabIndex={-1}
        role={isMobile && mobileOpen ? 'dialog' : undefined}
        aria-modal={isMobile && mobileOpen ? true : undefined}
        aria-label={isMobile && mobileOpen ? t('chat.layoutList') : undefined}
        aria-hidden={isMobile && !mobileOpen ? true : undefined}
        inert={isMobile && !mobileOpen ? true : undefined}
        onPointerDown={(event) => {
          if (isMobile && mobileOpen) startMobileDrag('close', event.clientX);
        }}
      >
        <ConversationList
          collapsed={collapsedEff}
          onExpand={isMobile ? undefined : expand}
          onCollapse={isMobile ? undefined : collapse}
        />
      </aside>

      <main id="main" className="uf-main" aria-hidden={isMobile && mobileOpen ? true : undefined} inert={isMobile && mobileOpen ? true : undefined}>
        <ServiceNoticeBar />
        <ConnectionBanner />
        <Outlet />
      </main>

      {isMobile && !mobileOpen ? (
        <div
          className="uf-edge"
          aria-hidden="true"
          onPointerDown={(event) => startMobileDrag('open', event.clientX)}
        />
      ) : null}
    </div>
  );
}
