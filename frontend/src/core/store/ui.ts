/** UI 状态：主题、轻提示。 */

import { create } from 'zustand';
import type { ToastItem, ToastTone } from '@/ui/primitives/Toast';

export type ThemeMode = 'dark' | 'light' | 'system';

const THEME_KEY = 'ufot.theme';

function loadTheme(): ThemeMode {
  try {
    const raw = localStorage.getItem(THEME_KEY);
    if (raw === 'dark' || raw === 'light' || raw === 'system') return raw;
  } catch {
    /* 忽略 */
  }
  return 'light';
}

function applyTheme(mode: ThemeMode): void {
  const prefersLight =
    typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: light)').matches;
  const resolved = mode === 'system' ? (prefersLight ? 'light' : 'dark') : mode;
  document.documentElement.dataset.theme = resolved;
  // 同步移动端浏览器地址栏/状态栏配色。
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', resolved === 'light' ? '#ffffff' : '#0b0c0e');
}

/** 501 ANNOUNCE / 502 MAINTENANCE 下发的全局提示条。 */
export interface ServiceNotice {
  kind: 'announce' | 'maintenance';
  title?: string;
  text: string;
  level?: string;
  beginAt?: number;
  endAt?: number;
}

interface UiState {
  theme: ThemeMode;
  serviceNotice: ServiceNotice | null;
  setServiceNotice: (notice: ServiceNotice | null) => void;
  /** 移动端侧边栏场景是否展开（<768px 时使用；桌面无影响）。 */
  sidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;
  toasts: ToastItem[];
  setTheme: (mode: ThemeMode) => void;
  pushToast: (text: string, tone?: ToastTone) => void;
  dismissToast: (id: number) => void;
}

let toastSeed = 1;

export const useUiStore = create<UiState>((set, get) => ({
  theme: loadTheme(),
  serviceNotice: null,
  setServiceNotice(notice) {
    set({ serviceNotice: notice });
  },
  sidebarOpen: false,
  setSidebarOpen(open) {
    set({ sidebarOpen: open });
  },
  toasts: [],
  setTheme(mode) {
    try {
      localStorage.setItem(THEME_KEY, mode);
    } catch {
      /* 忽略 */
    }
    applyTheme(mode);
    set({ theme: mode });
  },
  pushToast(text, tone = 'info') {
    const id = toastSeed++;
    set({ toasts: [...get().toasts, { id, text, tone }].slice(-3) });
  },
  dismissToast(id) {
    set({ toasts: get().toasts.filter((t) => t.id !== id) });
  },
}));

/** 启动时应用主题并监听系统主题变化；返回清理函数（StrictMode/HMR 下防泄漏）。 */
export function initTheme(): () => void {
  applyTheme(useUiStore.getState().theme);
  if (typeof matchMedia !== 'function') return () => undefined;
  const mq = matchMedia('(prefers-color-scheme: light)');
  const onChange = () => {
    if (useUiStore.getState().theme === 'system') applyTheme('system');
  };
  mq.addEventListener('change', onChange);
  return () => mq.removeEventListener('change', onChange);
}
