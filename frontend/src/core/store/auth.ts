/**
 * 认证状态：会话持久化、令牌轮换（单飞）、登出。
 * 登录流程收敛为唯一一种：email + username + password（见 domain/auth.ts 的后端缺口说明）。
 */

import { create } from 'zustand';
import { ApiError, setAuthTokenProvider, userMessage } from '@/core/net/http';
import * as authApi from '@/core/domain/auth';
import type { AuthMethods, Session } from '@/core/domain/types';
import { t } from '@/core/i18n/messages';

const SESSION_KEY = 'ufot.session';

type AuthStatus = 'unknown' | 'anonymous' | 'authenticated';

interface AuthState {
  status: AuthStatus;
  session: Session | null;
  methods: AuthMethods | null;
  methodsError: string | null;
  busy: boolean;
  error: string | null;
  notice: string | null;

  loadMethods: (signal?: AbortSignal) => Promise<void>;
  restore: () => Promise<void>;
  login: (input: LoginInput) => Promise<void>;
  logout: () => Promise<void>;
  setPassword: (password: string) => Promise<void>;
  updateProfile: (patch: { display_name?: string }) => void;
  clearError: () => void;
  setNotice: (notice: string | null) => void;
}

/** 唯一登录输入：email + username + password。 */
export interface LoginInput {
  email: string;
  username: string;
  password: string;
}

function loadPersisted(): Session | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Session;
    if (!parsed?.access_token || !parsed?.refresh_token) return null;
    return parsed;
  } catch {
    return null;
  }
}

function persist(session: Session | null): void {
  try {
    if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    /* 忽略存储失败 */
  }
}

/** 令牌轮换单飞：并发 refresh 会触发后端重放检测并吊销整族令牌。 */
let refreshInFlight: Promise<Session | null> | null = null;

/** 到期前自动续期的定时器（提前 60s）。 */
let refreshTimer: ReturnType<typeof setTimeout> | null = null;

function clearRefreshTimer(): void {
  if (refreshTimer) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
}

/** 依据会话到期时间排一次续期；失败按网络错误退避重排，鉴权错误回登录态。 */
function armRefresh(session: Session | null): void {
  clearRefreshTimer();
  if (!session) return;
  const lead = 60_000;
  const delay = Math.max(5_000, session.expires_at - Date.now() - lead);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    const current = useAuthStore.getState().session;
    if (!current || current.refresh_token !== session.refresh_token) return;
    refreshOnce(current)
      .then((next) => {
        if (next) {
          useAuthStore.setState({ session: next, status: 'authenticated' });
          armRefresh(next);
        } else {
          persist(null);
          useAuthStore.setState({ status: 'anonymous', session: null });
        }
      })
      .catch(() => {
        // 网络抖动：保留会话，稍后再试（不清空，避免误踢）。
        armRefresh(current);
      });
  }, Math.min(delay, 2_147_000_000));
}

async function refreshOnce(session: Session): Promise<Session | null> {
  if (!refreshInFlight) {
    refreshInFlight = authApi
      .refreshSession(session.refresh_token)
      .then((next) => {
        persist(next);
        return next;
      })
      .catch((error) => {
        if (error instanceof ApiError && error.isAuthError) return null;
        throw error;
      })
      .finally(() => {
        refreshInFlight = null;
      });
  }
  return refreshInFlight;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  status: 'unknown',
  session: null,
  methods: null,
  methodsError: null,
  busy: false,
  error: null,
  notice: null,

  async loadMethods(signal) {
    try {
      const methods = await authApi.fetchAuthMethods(signal);
      set({ methods, methodsError: null });
    } catch (error) {
      set({ methodsError: userMessage(error, 'auth.methodsFailed') });
    }
  },

  async restore() {
    const persisted = loadPersisted();
    if (!persisted) {
      set({ status: 'anonymous', session: null });
      return;
    }
    set({ status: 'authenticated', session: persisted });
    // access token 过期（按毫秒判断）就静默续期；失败则回登录态。
    const expired = Date.now() > persisted.expires_at - 30_000;
    if (!expired) {
      armRefresh(persisted);
      return;
    }
    try {
      const next = await refreshOnce(persisted);
      if (!next) {
        // refresh 失败（401/404/网络）→ 旧会话已不可用，清掉回登录页。
        persist(null);
        set({ status: 'anonymous', session: null });
      } else {
        set({ session: next });
        armRefresh(next);
      }
    } catch {
      /* 续期失败不阻塞 UI，安排重试；用户也可手动重登 */
      armRefresh(persisted);
    }
  },

  async login(input) {
    set({ busy: true, error: null, notice: null });
    try {
      // 先尝试注册（新用户）；邮箱已存在（409 EMAIL_TAKEN）则降级为
      // 密码登录（老用户）。两种路径都返回一致的 Session。
      let session: Session;
      try {
        session = await authApi.register({
          email: input.email,
          username: input.username,
          password: input.password,
        });
      } catch (err) {
        const code = (err as { code?: string }).code ?? '';
        if (code !== 'EMAIL_TAKEN' && code !== 'USERNAME_TAKEN') throw err;
        session = await authApi.loginPassword(input.email, input.password);
      }
      persist(session);
      set({ session, status: 'authenticated', busy: false });
      armRefresh(session);
    } catch (error) {
      set({ error: userMessage(error, 'auth.loginFailed'), busy: false });
    }
  },

  async logout() {
    const session = get().session;
    try {
      if (session) await authApi.logout(session.refresh_token);
    } catch {
      /* 登出失败不阻塞本地清理 */
    }
    persist(null);
    clearRefreshTimer();
    set({ session: null, status: 'anonymous' });
  },

  async setPassword(password) {
    set({ busy: true, error: null });
    try {
      await authApi.setPassword(password);
      set({ busy: false, notice: t('auth.passwordUpdated') });
    } catch (error) {
      set({ error: userMessage(error, 'auth.passwordChangeFailed'), busy: false });
      throw error;
    }
  },

  updateProfile(patch) {
    const session = get().session;
    if (!session) return;
    const next: Session = {
      ...session,
      profile: { ...(session.profile ?? {}), ...patch },
    };
    persist(next);
    set({ session: next });
  },

  clearError() {
    set({ error: null });
  },

  setNotice(notice) {
    set({ notice });
  },
}));

// HTTP 层通过这里取 Bearer 令牌（跨源部署时 Cookie 不会被浏览器带上）。
setAuthTokenProvider(() => useAuthStore.getState().session?.access_token ?? null);
