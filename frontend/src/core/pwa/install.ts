/**
 * PWA 安装与 Service Worker 生命周期（启动即注册，不依赖通知开关）。
 *
 * Chromium 会在站点满足安装条件时派发 beforeinstallprompt；我们缓存它，
 * 让「我的」页按钮可以触发原生安装弹窗。iOS Safari 没有该事件，改为显示
 * 分享 →「添加到主屏幕」的说明。Service Worker 在应用启动时即注册，安装
 * 后的 PWA 才能在后台收到 pushsubscriptionchange 等事件。
 */

import { create } from 'zustand';
import { env } from '@/core/config/env';
import { request } from '@/core/net/http';

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform?: string }>;
}

function detectStandalone(): boolean {
  try {
    if (window.matchMedia?.('(display-mode: standalone)').matches) return true;
    return Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
  } catch {
    return false;
  }
}

function detectIos(): boolean {
  try {
    const ua = navigator.userAgent || '';
    const iOS = /iPad|iPhone|iPod/.test(ua);
    // iPadOS 13+ 桌面 UA 伪装成 Mac，借助触控点识别。
    return iOS || (ua.includes('Macintosh') && (navigator.maxTouchPoints ?? 0) > 1);
  } catch {
    return false;
  }
}

interface PwaState {
  canInstall: boolean;
  installed: boolean;
  ios: boolean;
  promptEvent: InstallPromptEvent | null;
  install: () => Promise<boolean>;
}

export const usePwaStore = create<PwaState>((set, get) => ({
  canInstall: false,
  installed: false,
  ios: false,
  promptEvent: null,

  async install() {
    const event = get().promptEvent;
    if (!event) return false;
    try {
      await event.prompt();
      const choice = await event.userChoice;
      set({ promptEvent: null, canInstall: false });
      return choice.outcome === 'accepted';
    } catch {
      set({ promptEvent: null, canInstall: false });
      return false;
    }
  },
}));

/** 只能在浏览器调用；返回清理函数（StrictMode 下可重复挂载）。 */
export function initPwa(): () => void {
  if (typeof window === 'undefined') return () => {};

  const onPrompt = (event: Event) => {
    event.preventDefault();
    usePwaStore.setState({
      promptEvent: event as InstallPromptEvent,
      canInstall: true,
    });
  };
  const onInstalled = () => {
    usePwaStore.setState({ installed: true, canInstall: false, promptEvent: null });
  };

  window.addEventListener('beforeinstallprompt', onPrompt);
  window.addEventListener('appinstalled', onInstalled);
  usePwaStore.setState({ installed: detectStandalone(), ios: detectIos() });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
      // 非安全上下文/隐私模式等场景静默降级，不影响在线聊天。
    });
  }

  return () => {
    window.removeEventListener('beforeinstallprompt', onPrompt);
    window.removeEventListener('appinstalled', onInstalled);
  };
}


/** 登出前取消本设备的 Web Push 订阅（共享设备换号后旧账号不再推送）。 */
export async function revokePushSubscription(): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager?.getSubscription?.();
    if (!sub) return;
    await request('/api/push/unsubscribe', {
      method: 'POST',
      base: env.apiBase,
      body: { subscription: sub.toJSON() },
      timeoutMs: 5000,
    }).catch(() => undefined);
    await sub.unsubscribe().catch(() => undefined);
  } catch {
    /* 没有 SW/推送权限时忽略 */
  }
}
