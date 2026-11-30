/**
 * 竖屏手机布局（portrait phone，< sm 断点使用）。
 * 规则：纵向 flex，nav 在底部作为标签栏；main 占满剩余高度；
 * detail 若提供则叠加为从底部滑入的覆盖层（保留导航可见）。
 * 只处理 shell / 栅格 / 安全区，不含业务状态。
 */
import type { PlatformLayoutProps } from './types';

export function PortraitLayout({ nav, main, detail }: PlatformLayoutProps) {
  return (
    <div className="flex h-dvh w-full flex-col overflow-hidden">
      {/* main 占满剩余高度，底部为导航预留空间 */}
      <div className="relative min-h-0 flex-1">
        <div className="absolute inset-0 overflow-hidden">{main}</div>
        {/* detail 作为覆盖层：仅在有内容时渲染 */}
        {detail ? (
          <div className="absolute inset-x-0 bottom-0 top-6 z-10 overflow-hidden rounded-t-xl bg-surface shadow-lg">
            {detail}
          </div>
        ) : null}
      </div>
      {/* 底部导航，兼容 iOS 安全区 */}
      <nav
        aria-label="primary"
        className="shrink-0 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)]"
      >
        {nav}
      </nav>
    </div>
  );
}
