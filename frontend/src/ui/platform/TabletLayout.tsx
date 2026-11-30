/**
 * 平板布局（tablet，md~lg 断点使用）。
 * 规则：双栏切换 —— nav 作为左侧栏，main 与 detail 并排；
 * detail 为空时 main 占满剩余宽度。
 * 只处理 shell / 栅格 / 安全区，不含业务状态。
 */
import type { PlatformLayoutProps } from './types';

export function TabletLayout({ nav, main, detail }: PlatformLayoutProps) {
  return (
    <div className="flex h-dvh w-full flex-row overflow-hidden">
      {/* 左侧导航栏 */}
      <nav
        aria-label="primary"
        className="h-full w-24 shrink-0 overflow-y-auto border-r border-line bg-surface pt-[env(safe-area-inset-top)]"
      >
        {nav}
      </nav>
      {/* 内容双栏：main 固定占一栏，detail 可选第二栏 */}
      <div className="flex min-h-0 min-w-0 flex-1">
        <section
          aria-label="main"
          className="min-w-0 flex-1 overflow-hidden pt-[env(safe-area-inset-top)]"
        >
          {main}
        </section>
        {detail ? (
          <aside
            aria-label="detail"
            className="min-w-0 flex-1 overflow-hidden border-l border-line bg-surface"
          >
            {detail}
          </aside>
        ) : null}
      </div>
    </div>
  );
}
