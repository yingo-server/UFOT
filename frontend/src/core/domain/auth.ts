/** 认证领域层：唯一登录流程 = email + username + password（前端表单）。
 *
 * 后端事实（docs/client-contract.md §2、server/internal/authsvc/otp.go、handlers.go）：
 * - 没有同时接收 email + username + password 的一体化注册/登录端点。
 * - /api/auth/email/link + /api/auth/email/poll：输入 email，首次点击魔法链接即自动注册
 *   （resolveUser forceCreate），但**不接收 password/username**。
 * - /api/auth/password：接收 account（phone/email/username）+ password，但密码必须已设置，
 *   未知账号返回 401（不会自动建号）。
 * - 最接近的组合：email/link → email/poll（注册/登录）→ 登录后 password/set 设置密码；
 *   username 仅作前端校验，无后端字段承载（后端用 email 派生显示名）。
 * - 会话 expires_at 为毫秒；refresh 重放会吊销整族令牌，并发 refresh 做单飞。
 */

import { env } from '@/core/config/env';
import { ApiError, request } from '@/core/net/http';
import type { AuthMethods, Session } from './types';

const DEVICE_KEY = 'ufot.device_id';

export function getDeviceId(): string | undefined {
  try {
    const value = localStorage.getItem(DEVICE_KEY);
    // 服务端要求 device_id 是服务端签发过的（g_ 前缀），否则会重新签发。
    return value && value.startsWith('g_') ? value : undefined;
  } catch {
    return undefined;
  }
}

export function rememberDeviceId(deviceId: string): void {
  try {
    localStorage.setItem(DEVICE_KEY, deviceId);
  } catch {
    /* 隐私模式下忽略 */
  }
}

/** 探测登录方式（公开、限流；UI 不再展示 tab，仅兼容保留）。 */
export async function fetchAuthMethods(signal?: AbortSignal): Promise<AuthMethods> {
  const body = await request<{ methods: AuthMethods }>('/api/auth/methods', {
    base: env.apiBase,
    auth: false,
    signal,
  });
  return {
    phone: Boolean(body.methods?.phone),
    email: Boolean(body.methods?.email),
    password: Boolean(body.methods?.password),
    guest: Boolean(body.methods?.guest),
  };
}

export interface ChallengeResponse {
  ok: boolean;
  challenge_id: string;
  channel: string;
  expires_in: number;
  resend_after: number;
  link?: string;
}

/** 注册并登录：唯一入口 email + username + password。 */
export async function register(input: { email: string; username: string; password: string }): Promise<Session> {
  const session = await request<Session>('/api/auth/register', {
    method: 'POST',
    base: env.apiBase,
    auth: false,
    body: {
      email: input.email.trim(),
      username: input.username.trim(),
      password: input.password,
      device_id: getDeviceId(),
    },
  });
  if (session?.device_id) rememberDeviceId(session.device_id);
  return session;
}

export async function requestEmailLink(email: string): Promise<ChallengeResponse> {
  return request<ChallengeResponse>('/api/auth/email/link', {
    method: 'POST',
    base: env.apiBase,
    auth: false,
    body: { email },
  });
}

/** 轮询邮箱魔法链接；未点击时后端回 409 PENDING。 */
export async function pollEmailLink(email: string, challengeId?: string): Promise<Session | null> {
  const body: Record<string, unknown> = { email };
  if (challengeId) body.challenge_id = challengeId;
  const deviceId = getDeviceId();
  if (deviceId) body.device_id = deviceId;
  try {
    const session = await request<Session>('/api/auth/email/poll', {
      method: 'POST',
      base: env.apiBase,
      auth: false,
      body,
    });
    rememberDeviceId(session.device_id);
    return session;
  } catch (error) {
    if (error instanceof ApiError && error.code === 'PENDING') return null;
    throw error;
  }
}

/** 游客登录：新设备创建 guest 身份；不填昵称也可。 */
export async function loginGuest(nickname = ''): Promise<Session> {
  const body: Record<string, unknown> = {};
  if (nickname.trim()) body.nickname = nickname.trim();
  const deviceId = getDeviceId();
  if (deviceId) body.device_id = deviceId;
  const session = await request<Session>('/api/auth/guest', {
    method: 'POST',
    base: env.apiBase,
    auth: false,
    body,
  });
  if (session?.device_id) rememberDeviceId(session.device_id);
  return session;
}

/** 已登录状态下设置/替换密码（≥10 字符）；替换已有密码必须带当前密码。 */
export async function setPassword(password: string, currentPassword = ''): Promise<Session> {
  return request<Session>('/api/auth/password/set', {
    method: 'POST',
    base: env.apiBase,
    body: { password, current_password: currentPassword },
  });
}

/** 已知账号+密码时直接用 password 端点登录（account 可为 email/username）。 */
export async function loginPassword(account: string, password: string): Promise<Session> {
  const body: Record<string, unknown> = { account, password };
  const deviceId = getDeviceId();
  if (deviceId) body.device_id = deviceId;
  const session = await request<Session>('/api/auth/password', {
    method: 'POST',
    base: env.apiBase,
    auth: false,
    body,
  });
  rememberDeviceId(session.device_id);
  return session;
}

export async function refreshSession(refreshToken: string): Promise<Session> {
  const body: Record<string, unknown> = { refresh_token: refreshToken };
  const deviceId = getDeviceId();
  if (deviceId) body.device_id = deviceId;
  const session = await request<Session>('/api/auth/refresh', {
    method: 'POST',
    base: env.apiBase,
    auth: false,
    body,
  });
  rememberDeviceId(session.device_id);
  return session;
}

export async function logout(refreshToken?: string): Promise<{ ok: boolean; revoked: boolean }> {
  return request<{ ok: boolean; revoked: boolean }>('/api/auth/logout', {
    method: 'POST',
    base: env.apiBase,
    body: refreshToken ? { refresh_token: refreshToken } : {},
  });
}
