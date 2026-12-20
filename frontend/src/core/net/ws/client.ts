/**
 * WebSocket 连接层：握手、心跳、指数退避重连、帧收发。
 *
 * 鉴权事实：
 * - 服务端握手只认 Cookie `access_token`；非浏览器客户端可用
 *   `Sec-WebSocket-Protocol: bearer, <token>`（本客户端走这条，适配跨源部署）。
 * - 禁止把 token 放 URL query。
 */

import { decodeFrame, encodeFrame, frameByteLength, WS_MAX_FRAME_BYTES } from './codec';
import { Kind } from './kinds';
import type { DecodedFrame } from './codec';
import { appendDebug } from '@/core/debug/db';

import { t } from '@/core/i18n/messages';

export type ConnectionState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed' | 'failed';

export interface WsClientOptions {
  url: string;
  /** access token（用于 Sec-WebSocket-Protocol 携带） */
  token?: string | null;
  /** 心跳间隔，默认 20s（对齐后端 60s 读超时） */
  heartbeatMs?: number;
  /** 退避基数，默认 500ms；上限 8s */
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  onFrame: (frame: DecodedFrame) => void;
  onState?: (state: ConnectionState, detail?: string) => void;
  onClose?: (info: { code: number; reason: string; willReconnect: boolean }) => void;
}

const BACKOFF_JITTER = 0.2;

export class WsClient {
  private socket: WebSocket | null = null;
  private readonly options: {
    url: string;
    token: string | null;
    heartbeatMs: number;
    backoffBaseMs: number;
    backoffMaxMs: number;
    onFrame: (frame: DecodedFrame) => void;
    onState: (state: ConnectionState, detail?: string) => void;
    onClose: (info: { code: number; reason: string; willReconnect: boolean }) => void;
  };
  private nextId = 1;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private attempt = 0;
  private manuallyClosed = false;
  /** 被服务端明确拒绝（401/403/4290）后的冷却截止时间 */
  private cooldownUntil = 0;
  private readonly onNetworkBack: () => void;

  constructor(options: WsClientOptions) {
    this.options = {
      url: options.url,
      token: options.token ?? null,
      heartbeatMs: options.heartbeatMs ?? 20_000,
      backoffBaseMs: options.backoffBaseMs ?? 500,
      backoffMaxMs: options.backoffMaxMs ?? 8_000,
      onFrame: options.onFrame,
      onState: options.onState ?? (() => undefined),
      onClose: options.onClose ?? (() => undefined),
    };
    // 网络恢复/回到前台：不等 8s 退避，立即重连。
    this.onNetworkBack = () => {
      if (this.manuallyClosed) return;
      if (this.socket && this.socket.readyState <= WebSocket.OPEN) return;
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      this.attempt = 0;
      this.connect();
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.onNetworkBack);
      document.addEventListener('visibilitychange', this.onVisibility);
    }
  }

  private onVisibility = (): void => {
    if (typeof document !== 'undefined' && !document.hidden) this.onNetworkBack();
  };

  get state(): ConnectionState {
    if (!this.socket) return this.manuallyClosed ? 'closed' : 'idle';
    switch (this.socket.readyState) {
      case WebSocket.OPEN:
        return 'open';
      case WebSocket.CONNECTING:
        return 'connecting';
      default:
        return 'closed';
    }
  }

  /** 当前可用的帧 id（严格自增数字）。 */
  allocateId(): number {
    return this.nextId++;
  }

  connect(): void {
    this.manuallyClosed = false;
    if (this.socket && this.socket.readyState <= WebSocket.OPEN) return;
    if (Date.now() < this.cooldownUntil) {
      this.options.onState?.('reconnecting', t('ws.rateLimitCooldown'));
      // 冷却重连不能走 scheduleReconnect（manuallyClosed 可能是 close() 留下的
      // true 会被其首行吞掉）；直接在冷却结束后重新 connect。
      if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
      const wait = Math.max(50, this.cooldownUntil - Date.now() + 50);
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        this.connect();
      }, wait);
      return;
    }
    this.options.onState?.('connecting');

    // 浏览器 WebSocket 无法显式携带 Cookie 头；服务端握手只认 HttpOnly
    // access_token Cookie（部署要求 /ws 与 /api 由同一网关终结并下发）。
    // 曾尝试 Sec-WebSocket-Protocol: bearer —— 服务端 upgrader 未配置
    // Subprotocols、101 不回显，浏览器按 RFC6455 直接以 1006 拒绝；所谓
    // "降级到 Cookie" 的分支只是重复一次必然失败的握手。移除该死代码，
    // 只保留唯一可用路径，避免误导排查。
    let socket: WebSocket;
    try {
      socket = new WebSocket(this.options.url);
    } catch (error) {
      this.options.onState?.('failed', error instanceof Error ? error.message : t('ws.constructFailed'));
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;

    // 连接超时：浏览器在部分网络下会长期停留在 CONNECTING 而不触发 onclose，
    // 10s 后主动关闭以触发重连，避免界面永远停在「连接中」。
    this.connectTimer = setTimeout(() => {
      if (this.socket === socket && socket.readyState === WebSocket.CONNECTING) {
        try { socket.close(); } catch { /* ignore */ }
      }
    }, 10_000);

    socket.onopen = () => {
      if (this.socket !== socket) { socket.close(); return; }
      if (this.connectTimer) { clearTimeout(this.connectTimer); this.connectTimer = null; }
      this.attempt = 0;
      this.options.onState?.('open');
      this.startHeartbeat();
      // 上报能力：服务端据此改用水位线 + 拉取模式。
      this.send(Kind.CLIENT_CAPS, { pull_capable: true });
    };

    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      if (typeof event.data !== 'string') return;
      const frame = decodeFrame(event.data);
      void appendDebug({
        kind: 'ws-recv', direction: 'in', url: this.options.url,
        body: event.data.length > 2000 ? `${event.data.slice(0, 2000)}…` : event.data,
        error: frame ? `kind=${frame.kind} req=${frame.requestId || '-'}` : 'decode-failed',
      });
      if (!frame) return;
      if (frame.kind === Kind.ERROR) {
        const code = Number(frame.payload?.code ?? 0);
        if (code === 4290) {
          // L4：被服务端断开，短时间内不重连。
          this.cooldownUntil = Date.now() + 60_000;
        }
      }
      this.options.onFrame(frame);
    };

    socket.onerror = () => {
      // 浏览器不会给出更多细节，真正的信息在 onclose。
    };

    socket.onclose = (event) => {
      // 陈旧 socket 的关闭回调不得影响更新的连接（快速重连/切号竞态）。
      if (this.socket !== socket) return;
      if (this.connectTimer) { clearTimeout(this.connectTimer); this.connectTimer = null; }
      this.stopHeartbeat();
      this.socket = null;
      const now = Date.now();
      const cooling = !this.manuallyClosed && now < this.cooldownUntil;
      const willReconnect = !this.manuallyClosed && !cooling;
      if (cooling) {
        // 4290 冷却：断开是预期行为；等冷却结束再 connect（不能标 closed，
        // 否则没人再触发重连，也绕开 scheduleReconnect 的 manuallyClosed 检查）。
        this.options.onState?.('reconnecting', event.reason);
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        this.reconnectTimer = setTimeout(() => {
          this.reconnectTimer = null;
          this.connect();
        }, Math.max(50, this.cooldownUntil - now + 50));
      } else {
        this.options.onState?.(willReconnect ? 'reconnecting' : 'closed', event.reason);
        if (willReconnect) this.scheduleReconnect();
      }
      this.options.onClose?.({ code: event.code, reason: event.reason, willReconnect });
    };
  }

  /** 主动断开且不再重连。 */
  close(): void {
    this.manuallyClosed = true;
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.onNetworkBack);
      document.removeEventListener('visibilitychange', this.onVisibility);
    }
    this.stopHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    this.socket?.close(1000, 'client closed');
    this.socket = null;
    this.options.onState?.('closed');
  }

  /** 发送一帧；返回分配的帧 id（0 = 未发出）。 */
  sendWithId(
    kind: number,
    payload?: unknown,
    options: { convId?: number; userId?: number; requestId?: string; ackId?: number } = {},
  ): number {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return 0;
    const id = this.allocateId();
    const text = encodeFrame({
      kind,
      id,
      payload,
      convId: options.convId,
      userId: options.userId,
      requestId: options.requestId,
      ackId: options.ackId,
    });
    if (frameByteLength(text) > WS_MAX_FRAME_BYTES) {
      this.options.onState?.('failed', t('ws.frameTooLarge'));
      return 0;
    }
    socket.send(text);
    void appendDebug({
      kind: 'ws-send', direction: 'out', url: this.options.url,
      body: text.length > 2000 ? `${text.slice(0, 2000)}…` : text,
      error: `kind=${kind} req=${options.requestId || '-'}`,
    });
    return id;
  }

  /** 发送一帧；返回是否发送成功。 */
  send(
    kind: number,
    payload?: unknown,
    options: { convId?: number; userId?: number; requestId?: string; ackId?: number } = {},
  ): boolean {
    return this.sendWithId(kind, payload, options) > 0;
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      this.send(Kind.PING, { client_ms: Date.now() });
    }, this.options.heartbeatMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.manuallyClosed) return;
    if (this.reconnectTimer) return;
    const base = Math.min(this.options.backoffMaxMs, this.options.backoffBaseMs * 2 ** this.attempt);
    const jitter = base * BACKOFF_JITTER * (Math.random() * 2 - 1);
    const delay = Math.max(250, Math.round(base + jitter));
    this.attempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }
}
