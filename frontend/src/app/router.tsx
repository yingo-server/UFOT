/** 路由表：只保留可用的登录、聊天、设置三块。 */

import { lazy, Suspense, useEffect } from 'react';
import { t, useLang } from '@/core/i18n/messages';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AppShell } from '@/ui/layout/AppShell';
import { useAuthStore } from '@/core/store/auth';
import type { ReactElement } from 'react';

/* 路由级代码分割：Login/Chat/Settings/Debug 按需加载。 */
const LoginPage = lazy(() =>
  import('@/features/auth/LoginPage').then((m) => ({ default: m.LoginPage })),
);
const ChatHome = lazy(() =>
  import('@/features/chat/ChatHome').then((m) => ({ default: m.ChatHome })),
);
const ChatPage = lazy(() =>
  import('@/features/chat/ChatPage').then((m) => ({ default: m.ChatPage })),
);
const SettingsPage = lazy(() =>
  import('@/features/settings/SettingsPage').then((m) => ({ default: m.SettingsPage })),
);
const DebugPage = lazy(() =>
  import('@/features/debug/DebugPage').then((m) => ({ default: m.DebugPage })),
);
const LegalPage = lazy(() =>
  import('@/features/auth/LegalPage').then((m) => ({ default: m.LegalPage })),
);
const LandingPage = lazy(() =>
  import('@/features/landing/LandingPage').then((m) => ({ default: m.LandingPage })),
);

function RouteFallback() {
  return <div className="uf-boot" aria-busy="true" />;
}

function lazyEl(node: ReactElement) {
  return <Suspense fallback={<RouteFallback />}>{node}</Suspense>;
}

function RouteEffects() {
  useLang();
  const { pathname } = useLocation();
  useEffect(() => {
    if (pathname === '/') {
      // 根首页（宣传页）：用品牌全称做标题，不抢焦点（焦点留给整页链接自身）。
      document.title = 'UFOT — Unfettered Freedom Of Thought';
      return;
    }
    const title = pathname.startsWith('/chats')
      ? t('nav.chats')
      : pathname.startsWith('/me')
        ? t('nav.me')
        : pathname.startsWith('/debug')
          ? t('debug.title')
          : pathname.startsWith('/terms')
          ? t('legal.termsTitle')
          : pathname.startsWith('/privacy')
          ? t('legal.privacyTitle')
          : pathname.startsWith('/login')
          ? t('auth.signIn')
          : 'UFOT';
    document.title = `${title} · UFOT`;
    const main = document.getElementById('main');
    if (main) {
      main.setAttribute('tabindex', '-1');
      main.focus();
    }
  }, [pathname]);
  return null;
}

function RequireAuth({ children }: { children: ReactElement }) {
  const status = useAuthStore((s) => s.status);
  const location = useLocation();
  if (status === 'unknown') {
    return <div className="uf-boot" aria-busy="true" />;
  }
  if (status !== 'authenticated') {
    // 保留邀请链接目标：登录/注册后回到原本要打开的会话。
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  }
  return children;
}

export function AppRoutes() {
  return (
    <>
      <RouteEffects />
      <a
        className="uf-skip"
        href="#main"
        onClick={(event) => {
          // HashRouter 下 href="#main" 会把路由 hash 改成 #main；改为直接聚焦主内容。
          event.preventDefault();
          const main = document.getElementById('main');
          if (main) {
            main.setAttribute('tabindex', '-1');
            main.focus();
          }
        }}
      >
        {t('app.skipToMain')}
      </a>
      <Routes>
        <Route path="/" element={lazyEl(<LandingPage />)} />
        <Route path="/login" element={lazyEl(<LoginPage />)} />
        <Route path="/terms" element={lazyEl(<LegalPage kind="terms" />)} />
        <Route path="/privacy" element={lazyEl(<LegalPage kind="privacy" />)} />
        <Route
          element={
            <RequireAuth>
              <AppShell />
            </RequireAuth>
          }
        >
          <Route path="/chats" element={lazyEl(<ChatHome />)} />
          <Route path="/chats/:convId" element={lazyEl(<ChatPage />)} />
          <Route path="/me" element={lazyEl(<SettingsPage />)} />
          <Route path="/debug" element={lazyEl(<DebugPage />)} />
          <Route path="*" element={<Navigate to="/chats" replace />} />
        </Route>
      </Routes>
    </>
  );
}
