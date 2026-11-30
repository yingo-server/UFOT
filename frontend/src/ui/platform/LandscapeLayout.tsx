/**
 * 横屏手机布局（landscape phone / 小屏横置）。
 * 规则：横向 flex，nav 在顶部作为横向条（不占满高度），
 * 或通过 detail 提供侧边详情；避免底部栏挤压主区高度。
 * 只处理 shell / 栅格 / 安全区，不含业务状态。
 */
import type { PlatformLayoutProps } from './types';

export function LandscapeLayout({ nav, main, detail }: PlatformLayoutProps) {
  return (
    <div className="flex h-dvh w-full flex-col overflow-hidden">
      {/* 顶部横向导航条，避免底部栏占满高度 */}
      <header
        aria-label="primary"
        className="shrink-0 border-b border-line bg-surface pt-[env(safe-area-inset-top)]"
      >
        {nav}
      </header>
      <div className="flex min-h-0 flex-1 flex-row">
        {/* 主区：横屏下与详情并列，横向利用空间 */}
        <div className="relative min-w-0 flex-1 overflow-hidden">{main}</div>
        {detail ? (
          <aside
            aria-label="detail"
            className="w-1/3 max-w-sm min-w-0 shrink-0 overflow-hidden border-l border-line bg-surface"
          >
            {detail}
          </aside>
        ) : null}
      </div>
    </div>
  );
}
