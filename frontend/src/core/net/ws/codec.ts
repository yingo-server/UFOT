/**
 * WebSocket 帧编解码。
 *
 * 后端事实（docs/ws-protocol.md §2/§3）：
 * - 文本帧 = JSON，外层 envelope 字段为 snake_case；
 * - payload 在 JSON 线格式里是 **base64**（protobuf bytes 的 JSON 编码）；
 * - id 必须是数字（字符串 id 会被服务端判为坏帧并断连）；
 * - conv_id 与 user_id 互斥，同设直接判坏帧。
 */

export interface WireEnvelope {
  id?: number;
  ack_id?: number;
  kind: number;
  version?: number;
  request_id?: string;
  flags?: number;
  sent_at?: number;
  conv_id?: number;
  user_id?: number;
  payload?: string;
}

export interface DecodedFrame {
  id: number;
  ackId: number;
  kind: number;
  requestId: string;
  convId: number;
  userId: number;
  /** payload 解出的 JSON（服务端对 protobuf 负载可能解不出 JSON，此时为 null） */
  payload: Record<string, unknown> | null;
  /** 原始 base64 负载，供无法解析的场景兜底 */
  rawPayload: string | null;
}

export const WS_MAX_FRAME_BYTES = 64 * 1024;

/** UTF-8 安全的 base64 编码（btoa 只接受 latin1）。 */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function encodePayload(payload: unknown): string {
  const json = JSON.stringify(payload ?? {});
  return bytesToBase64(new TextEncoder().encode(json));
}

interface ProtoField { num: number; wire: number; v?: number; b?: Uint8Array }

function readVarint(b: Uint8Array, i: number): [number, number] {
  let v = 0;
  let shift = 0;
  let pos = i;
  while (pos < b.length && shift < 63) {
    const c = b[pos++]!;
    v += (c & 0x7f) * 2 ** shift;
    if ((c & 0x80) === 0) return [v, pos];
    shift += 7;
  }
  throw new Error('varint');
}

function protoFields(b: Uint8Array): ProtoField[] {
  const out: ProtoField[] = [];
  let i = 0;
  while (i < b.length) {
    const [tag, p1] = readVarint(b, i);
    i = p1;
    const num = Math.floor(tag / 8);
    const wire = tag & 7;
    if (!num) throw new Error('tag');
    if (wire === 0) {
      const [v, p2] = readVarint(b, i);
      i = p2;
      out.push({ num, wire, v });
    } else if (wire === 2) {
      const [len, p2] = readVarint(b, i);
      i = p2;
      if (i + len > b.length) throw new Error('len');
      out.push({ num, wire, b: b.subarray(i, i + len) });
      i += len;
    } else if (wire === 1) {
      if (i + 8 > b.length) throw new Error('fixed64');
      // fixed64 little-endian（Pong.client_ms / banned_until / expires_at）
      let lo = 0;
      for (let k = 7; k >= 0; k -= 1) lo = lo * 256 + b[i + k]!;
      i += 8;
      out.push({ num, wire, v: lo });
    } else if (wire === 5) {
      i += 4;
    } else throw new Error('wire');
  }
  return out;
}

const td = new TextDecoder();

/** 用户层本地控制帧（ERROR/KICKED/PONG/RATE_LIMITED/AUTH_RESULT/FEATURE_FLAGS）
 *  的 payload 是 base64(protobuf)，JSON.parse 解不出；按 kind 做最小解码，
 *  否则 code 永远为 0（4290 冷却/403 失败态/错误文案全部失效）。 */
function decodeControlProtobuf(kind: number, bytes: Uint8Array): Record<string, unknown> | null {
  try {
    const fs = protoFields(bytes);
    const get = (n: number) => fs.find((f) => f.num === n);
    const str = (n: number) => { const f = get(n); return f?.b ? td.decode(f.b) : ''; };
    const num = (n: number) => get(n)?.v ?? 0;
    switch (kind) {
      case 10:
        return { code: num(1), reason: str(2), retry_after_ms: num(3) };
      case 11:
        return { reason: str(1), banned_until: num(2) };
      case 13:
        return { scope: str(1), limit: num(2), retry_after_ms: num(3) };
      case 5:
        return { client_ms: num(1), server_ms: num(2) };
      case 3:
        return { ok: num(1) !== 0, error: str(2), user_id: num(3), session_id: str(4), expires_at: num(5) };
      case 12: {
        const flags: Record<string, string> = {};
        for (const f of fs) {
          if (f.num !== 2 || !f.b) continue;
          const sub = protoFields(f.b);
          const k = sub.find((x) => x.num === 1)?.b;
          const v = sub.find((x) => x.num === 2)?.b;
          if (k && v) flags[td.decode(k)] = td.decode(v);
        }
        return { version: num(1), flags };
      }
      default:
        return null;
    }
  } catch {
    return null;
  }
}

export function decodePayload(base64: string | undefined, kind = 0): {
  payload: Record<string, unknown> | null;
  raw: string | null;
} {
  if (!base64) return { payload: null, raw: null };
  try {
    const bytes = base64ToBytes(base64);
    const text = td.decode(bytes);
    const parsed = JSON.parse(text) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { payload: parsed as Record<string, unknown>, raw: base64 };
    }
    return { payload: null, raw: base64 };
  } catch {
    const bytes = base64ToBytes(base64);
    return { payload: decodeControlProtobuf(kind, bytes), raw: base64 };
  }
}

export interface EncodeOptions {
  kind: number;
  id?: number;
  ackId?: number;
  requestId?: string;
  convId?: number;
  userId?: number;
  payload?: unknown;
  sentAt?: number;
}

/** 组装并序列化一帧（文本帧）。 */
export function encodeFrame(options: EncodeOptions): string {
  const envelope: WireEnvelope = { kind: options.kind };
  if (options.id !== undefined) envelope.id = options.id;
  if (options.ackId !== undefined) envelope.ack_id = options.ackId;
  if (options.requestId) envelope.request_id = options.requestId;
  if (options.convId !== undefined) envelope.conv_id = options.convId;
  if (options.userId !== undefined) envelope.user_id = options.userId;
  envelope.sent_at = options.sentAt ?? Date.now();
  if (options.payload !== undefined) envelope.payload = encodePayload(options.payload);
  return JSON.stringify(envelope);
}

/** 解析服务端下行帧。 */
export function decodeFrame(text: string): DecodedFrame | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const kind = typeof rec.kind === 'number' ? rec.kind : 0;
  if (!kind) return null;
  const { payload, raw: rawPayload } = decodePayload(
    typeof rec.payload === 'string' ? rec.payload : undefined,
    kind,
  );
  return {
    id: typeof rec.id === 'number' ? rec.id : 0,
    ackId: typeof rec.ack_id === 'number' ? rec.ack_id : 0,
    kind,
    requestId: typeof rec.request_id === 'string' ? rec.request_id : '',
    convId: typeof rec.conv_id === 'number' ? rec.conv_id : 0,
    userId: typeof rec.user_id === 'number' ? rec.user_id : 0,
    payload,
    rawPayload,
  };
}

/** 估算帧字节长度（超 64KB 服务端会 ERROR 4000 后以 1003 关闭）。 */
export function frameByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}
