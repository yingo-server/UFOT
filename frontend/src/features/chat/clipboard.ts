/**
 * 复制工具：优先 Async Clipboard API，失败或非安全上下文时回退到
 * 隐藏 textarea + execCommand。回退逻辑来自聊天参考实现，
 * 覆盖 http 内网部署、旧 WebView、剪贴板权限被拒三类真实环境。
 */

async function fallbackCopy(text: string): Promise<boolean> {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.top = '0';
  area.style.left = '-9999px';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.focus();
  area.select();
  area.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(area);
  return ok;
}

/** 复制纯文本；返回是否成功（调用方负责提示）。 */
export async function copyText(text: string): Promise<boolean> {
  if (!text) return false;
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 权限被拒或页面失焦：继续走回退路径。
    }
  }
  return fallbackCopy(text);
}
