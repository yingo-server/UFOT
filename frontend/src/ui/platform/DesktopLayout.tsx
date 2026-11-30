/**
 * 桌面布局（desktop，lg+ 断点使用）。
 * 规则：rail + 列表 + 详情三栏 —— nav 为最左窄 rail，
 * main（列表）与 detail（详情）并排；detail 为空时 main 扩展。
 * 只处理 shell / 栅格 / 安全区，不含业务状态。
 */
import type { PlatformLayoutProps } from './types';

export function DesktopLayout({ nav, main, detail }: PlatformLayoutProps) {
  return (
    <div className="flex h-dvh w-full flex-row overflow-hidden">
      {/* 最左 rail 导航 */}
      <nav
        aria-label="primary"
        className="h-full w-16 shrink-0 overflow-y-auto border-r border-line bg-surface"
      >
        {nav}
      </nav>
      {/* 列表栏（main） */}
      <section
        aria-label="list"
        className="h-full min-w-0 w-80 shrink-0 overflow-hidden border-r border-line bg-surface"
      >
        {main}
      </section>
      {/* 详情栏（detail 可选） */}
      {detail ? (
        <aside
          aria-label="detail"
          className="h-full min-w-0 flex-1 overflow-hidden"
        >
          {detail}
        </aside>
      ) : (
        // 无 detail 时主区扩展占满剩余宽度
        <section aria-label="empty-detail" className="h-full min-w-0 flex-1" />
      )}
    </div>
  );
}
