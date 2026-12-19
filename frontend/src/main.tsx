import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import { AppRoutes } from '@/app/router';
import { Boot } from '@/app/boot';
import { ToastStack, useToastAutoDismiss } from '@/ui/primitives/Toast';
import { ConfirmHost } from '@/ui/primitives/confirm';
import { useUiStore } from '@/core/store/ui';
import { ErrorBoundary } from '@/app/ErrorBoundary';
import { initLang } from '@/core/i18n/messages';

// 语言初始化必须先于任何 t() 调用（含下方 throw 的错误文案）。
initLang();

import '@/styles/tailwind.css';
import '@/styles/tokens.css';
import '@/styles/base.css';
import '@/styles/ui.css';
import '@/styles/layout.css';
import '@/styles/features.css';
import '@/styles/landing.css';
import '@/styles/touch.css';

function Toasts() {
  const toasts = useUiStore((s) => s.toasts);
  const dismiss = useUiStore((s) => s.dismissToast);
  useToastAutoDismiss(toasts, dismiss);
  return <ToastStack items={toasts} />;
}

const container = document.getElementById('root');
if (!container) throw new Error('Missing #root container');

createRoot(container).render(
  <StrictMode>
    <HashRouter>
      <ErrorBoundary>
        <Boot>
          <AppRoutes />
        </Boot>
        <Toasts />
        <ConfirmHost />
      </ErrorBoundary>
    </HashRouter>
  </StrictMode>,
);
