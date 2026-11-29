/** 路由表：只保留可用的登录、聊天、设置三块。 */

import { useEffect } from 'react';
import { t } from '@/core/i18n/messages';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AppShell } from '@/ui/layout/AppShell';
import { LoginPage } from '@/features/auth/LoginPage';
import { ChatLayout } from '@/features/chat/ChatLayout';
import { ChatPage } from '@/features/chat/ChatPage';
import { SettingsPage } from '@/features/settings/SettingsPage';
import { DebugPage } from '@/features/debug/DebugPage';
import { EmptyState } from '@/ui/primitives/controls';
import { useAuthStore } from '@/core/store/auth';
import type { ReactElement } from 'react';

function RouteEffects() {
  const { pathname } = useLocation();
  useEffect(() => {
    const title = pathname.startsWith('/chats')
      ? t('nav.chats')
      : pathname.startsWith('/me')
        ? t('nav.me')
        : pathname.startsWith('/debug')
          ? t('debug.title')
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
  if (status === 'unknown') {
    return <div className="uf-boot" aria-busy="true" />;
  }
  if (status !== 'authenticated') {
    return <Navigate to="/login" replace />;
  }
  return children;
}

function ChatPlaceholder() {
  return (
    <EmptyState icon="chat" title={t('app.emptyConversations')} description="输入现有会话 ID 或从会话列表进入聊天。" />
  );
}

export function AppRoutes() {
  return (
    <>
      <RouteEffects />
      <a className="uf-skip" href="#main">{t('app.skipToMain')}</a>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route
          element={
            <RequireAuth>
              <AppShell />
            </RequireAuth>
          }
        >
          <Route path="/" element={<Navigate to="/chats" replace />} />
          <Route path="/chats" element={<ChatLayout />}>
            <Route index element={<ChatPlaceholder />} />
            <Route path=":convId" element={<ChatPage />} />
          </Route>
          <Route path="/me" element={<SettingsPage />} />
          <Route path="/debug" element={<DebugPage />} />
          <Route path="*" element={<Navigate to="/chats" replace />} />
        </Route>
      </Routes>
    </>
  );
}
