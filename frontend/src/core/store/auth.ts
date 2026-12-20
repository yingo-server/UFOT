/**
 * 认证状态：会话持久化、令牌轮换（单飞）、登出。
 * 登录流程收敛为唯一一种：email + username + password（见 domain/auth.ts 的后端缺口说明）。
 */

import { create } from 'zustand';
import { ApiError, setAuthTokenProvider, userMessage } from '@/core/net/http';
import * as authApi from '@/core/domain/auth';
import type { AuthMethods, Session } from '@/core/domain/types';
import { t } from '@/core/i18n/messages';
import { revokePushSubscription } from '@/core/pwa/install';

const SESSION_KEY = 'ufot.session';

type AuthStatus = 'unknown' | 'anonymous' | 'authenticated';

interface AuthState {
  status: AuthStatus;
  session: Session | null;
  methods: AuthMethods | null;
  methodsError: string | null;
  busy: boolean;
  error: string | null;
  /** 最近一次失败的机器码（如 EMAIL_TAKEN）——仅用于 UI 分支（如引导去登录），不展示。 */
  errorCode: string | null;
  notice: string | null;

  loadMethods: (signal?: AbortSignal) => Promise<void>;
  restore: () => Promise<void>;
  register: (input: RegisterInput) => Promise<boolean>;
  loginWithPassword: (input: LoginInput) => Promise<boolean>;
  loginGuest: () => Promise<boolean>;
  acceptSession: (session: Session) => void;
  logout: () => Promise<void>;
  setPassword: (password: string, currentPassword?: string) => Promise<void>;
  updateProfile: (patch: { display_name?: string }) => void;
  clearError: () => void;
  setNotice: (notice: string | null) => void;
}

/** 注册输入：email + username + password（POST /api/auth/register）。 */
export interface RegisterInput {
  email: string;
  username: string;
  password: string;
}

/** 密码登录输入：email + password（POST /api/auth/password）。 */
export interface LoginInput {
  email: string;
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
let refreshFailures = 0;

function armRefresh(session: Session | null, retryFloorMs = 0): void {
  clearRefreshTimer();
  if (!session) return;
  const lead = 60_000;
  const remaining = session.expires_at - Date.now();
  // 不要用固定 5s 兜底把「剩余不足 60s 的有效会话」立刻再轮换（跨标签页会触发
  // 后端整族重放吊销）。过期时：首次立即续期；失败重试按 retryFloorMs 退避，
  // 避免已过期 + 网络错误时 0ms 死循环。
  const delay = remaining <= 0 ? retryFloorMs : Math.max(retryFloorMs, remaining - lead, 1_000);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    const current = useAuthStore.getState().session;
    if (!current || current.refresh_token !== session.refresh_token) return;
    refreshOnce(current)
      .then((next) => {
        if (next) {
          refreshFailures = 0;
          useAuthStore.setState({ session: next, status: 'authenticated' });
          armRefresh(next);
        } else {
          persist(null);
          useAuthStore.setState({ status: 'anonymous', session: null });
        }
      })
      .catch(() => {
        // 网络抖动：保留会话，指数退避后再试（不清空，避免误踢）。
        refreshFailures = Math.min(refreshFailures + 1, 4);
        armRefresh(current, Math.min(60_000, 5_000 * 2 ** (refreshFailures - 1)));
      });
  }, Math.min(delay, 2_147_000_000));
}

async function refreshOnce(session: Session): Promise<Session | null> {
  // 其它标签页可能已轮换同一 refresh 家族：先采用存储里的新会话，避免拿旧
  // token 触发后端重放检测（整族吊销）。
  const stored = loadPersisted();
  if (stored && stored.refresh_token !== session.refresh_token && stored.expires_at > Date.now()) {
    return stored;
  }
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
  errorCode: null,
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

  async register(input) {
    set({ busy: true, error: null, errorCode: null, notice: null });
    try {
      const session = await authApi.register(input);
      persist(session);
      set({ session, status: 'authenticated', busy: false });
      armRefresh(session);
      return true;
    } catch (error) {
      const code = error instanceof ApiError ? error.code : null;
      set({
        error: userMessage(error, 'auth.registerFailed'),
        errorCode: code,
        busy: false,
      });
      return false;
    }
  },

  async loginWithPassword(input) {
    set({ busy: true, error: null, errorCode: null, notice: null });
    try {
      const session = await authApi.loginPassword(input.email, input.password);
      persist(session);
      set({ session, status: 'authenticated', busy: false });
      armRefresh(session);
      return true;
    } catch (error) {
      const code = error instanceof ApiError ? error.code : null;
      set({
        error: userMessage(error, 'auth.loginFailed'),
        errorCode: code,
        busy: false,
      });
      return false;
    }
  },

  acceptSession(session) {
    persist(session);
    set({
      session,
      status: 'authenticated',
      busy: false,
      error: null,
      errorCode: null,
      notice: null,
    });
    armRefresh(session);
  },

  async loginGuest() {
    set({ busy: true, error: null, errorCode: null, notice: null });
    try {
      const session = await authApi.loginGuest();
      persist(session);
      set({ session, status: 'authenticated', busy: false });
      armRefresh(session);
      return true;
    } catch (error) {
      const code = error instanceof ApiError ? error.code : null;
      set({
        error: userMessage(error, 'auth.guestFailed'),
        errorCode: code,
        busy: false,
      });
      return false;
    }
  },

  async logout() {
    const session = get().session;
    // 先同步清理本地会话：SW 未激活/被禁用时 revokePushSubscription 可能长期
    // pending，不能因此卡住登出（用户确认后无反应）。推送退订与后端撤销随后
    // 异步执行并有超时兜底。
    persist(null);
    clearRefreshTimer();
    set({ session: null, status: 'anonymous' });
    const revoke = Promise.race([
      revokePushSubscription().catch(() => undefined),
      new Promise<void>((resolve) => window.setTimeout(resolve, 1500)),
    ]);
    void Promise.allSettled([
      revoke,
      session
        ? Promise.race([
            authApi.logout(session.refresh_token).catch(() => undefined),
            new Promise<void>((resolve) => window.setTimeout(resolve, 4000)),
          ])
        : Promise.resolve(),
    ]);
  },

  async setPassword(password, currentPassword = '') {
    set({ busy: true, error: null });
    try {
      // 服务端修改密码后会撤销全部旧 refresh 家族并为当前设备签发新会话。
      const session = await authApi.setPassword(password, currentPassword);
      persist(session);
      set({ session, status: 'authenticated', busy: false, notice: t('auth.passwordUpdated') });
      armRefresh(session);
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
    set({ error: null, errorCode: null });
  },

  setNotice(notice) {
    set({ notice });
  },
}));

// HTTP 层通过这里取 Bearer 令牌（跨源部署时 Cookie 不会被浏览器带上）。
setAuthTokenProvider(() => useAuthStore.getState().session?.access_token ?? null);
