/**
 * 媒体上传（后端只有 HTTP 面，WS presign 未实现）。
 *
 * 后端事实（docs/client-contract.md §4）：
 * - POST /api/media/upload，multipart，字段名 file，字段名写错会 400；
 * - 图片 8MB / 音频 2MB / 文件 20MB；魔数白名单 JPEG/PNG/WEBP/GIF/OGG/MP3；
 * - 单用户每日 50 次；同字节重复上传返回 200（内容寻址）。
 * - 服务端会用自己的魔数判定覆盖客户端声明的 mime，因此本地只做**前置预检**。
 */

import { env } from '@/core/config/env';
import { request } from '@/core/net/http';
import type { MediaItem } from './types';
import { t } from '@/core/i18n/messages';
import { expireMedia, requestMediaPresign, sendMediaReady } from '@/core/store/bridge';

export const MEDIA_LIMITS = {
  image: 8 * 1024 * 1024,
  audio: 2 * 1024 * 1024,
  file: 20 * 1024 * 1024,
} as const;

export interface UploadResult {
  media_id: string;
  mime: string;
  mtype: number;
  size: number;
}

const EXTENSION_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  mp3: 'audio/mpeg',
};

/** 上传前本地预检：大小上限 + 扩展名与白名单。返回可展示的错误文案。 */
export function precheckFile(file: File): string | null {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (!EXTENSION_MIME[ext]) {
    return t('media.unsupportedType', { ext, list: Object.keys(EXTENSION_MIME).join(' / ') });
  }
  const limit = file.type.startsWith('image/')
    ? MEDIA_LIMITS.image
    : file.type.startsWith('audio/')
      ? MEDIA_LIMITS.audio
      : MEDIA_LIMITS.file;
  if (file.size > limit) {
    return t('media.tooLarge', { n: Math.round(limit / 1024 / 1024) });
  }
  return null;
}

/** 上传单个文件，返回服务端登记的媒体条目。
 *  优先走 WS 300 MEDIA_PRESIGN → 301 + HTTP POST ?presign_id= → 302 READY；
 *  旧后端 / presign 失败时回退到直接 POST /api/media/upload。 */
export async function uploadMedia(file: File, signal?: AbortSignal): Promise<MediaItem> {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  const mime = file.type || EXTENSION_MIME[ext] || 'application/octet-stream';
  let presignMediaId = '';
  let uploadPath = '/api/media/upload';
  try {
    const pre = await requestMediaPresign(mime, file.size, file.name);
    const info = (pre.body ?? {}) as Record<string, unknown>;
    const mediaId = typeof info.mediaId === 'string' ? info.mediaId : '';
    const rawUrl = typeof info.uploadUrl === 'string' ? info.uploadUrl : '';
    // 只接受同源相对路径；绝不把带 Authorization 的 multipart 发往任意域。
    const uploadUrl = rawUrl.startsWith('/') && !rawUrl.startsWith('//') ? rawUrl : '';
    if (pre.ok && mediaId && uploadUrl) {
      presignMediaId = mediaId;
      uploadPath = uploadUrl;
    }
  } catch {
    /* 旧后端没有 300 handler → 走普通上传 */
  }
  const form = new FormData();
  form.append('file', file, file.name);
  try {
    const body = await request<UploadResult>(uploadPath, {
      method: 'POST',
      base: env.apiBase,
      body: form,
      timeoutMs: 0, // 大文件弱网上传可能超过默认 20s；用 AbortController 取消
      signal,
    });
    if (presignMediaId) void sendMediaReady(body.media_id || presignMediaId);
    return {
      mediaId: body.media_id,
      mtype: body.mtype,
      mime: body.mime,
      size: body.size,
      name: file.name,
    };
  } catch (error) {
    const status = Number((error as { status?: number; code?: number })?.status ?? 0);
    if (presignMediaId) {
      void expireMedia(presignMediaId).catch(() => undefined);
      // 业务拒绝（400/401/403/413/415 等）不重试，避免浪费配额/掩盖错误；
      // 仅 presign 失效类（404/409/410）或无状态网络错误用普通上传兜底一次。
      if (status && status !== 404 && status !== 409 && status !== 410 && status < 500) throw error;
      const retry = new FormData();
      retry.append('file', file, file.name);
      const body = await request<UploadResult>('/api/media/upload', {
        method: 'POST',
        base: env.apiBase,
        body: retry,
        timeoutMs: 0,
        signal,
      });
      return {
        mediaId: body.media_id,
        mtype: body.mtype,
        mime: body.mime,
        size: body.size,
        name: file.name,
      };
    }
    throw error;
  }
}

/** 媒体读取地址（需带鉴权，浏览器直接 <img src> 不带 Cookie → 用 fetch + blob URL）。 */
export function mediaUrl(mediaId: string): string {
  return `${env.apiBase}/api/media/${encodeURIComponent(mediaId)}`;
}

/** 拉取媒体字节（跨源部署时必须走 fetch + Authorization）。 */
export async function fetchMediaBlob(mediaId: string): Promise<Blob> {
  return request<Blob>(`/api/media/${encodeURIComponent(mediaId)}`, {
    base: env.apiBase,
    expect: 'blob',
  });
}

/** 下载媒体文件（需鉴权）：fetch blob → 触发浏览器下载。 */
export async function downloadMediaBlob(mediaId: string, name: string): Promise<void> {
  const blob = await fetchMediaBlob(mediaId);
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = name || mediaId;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
}
