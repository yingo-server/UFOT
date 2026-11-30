/**
 * 平台布局组件统一出口。
 * 按断点选择布局（选择逻辑由调用方 / 上层壳完成）：
 * - PortraitLayout: 竖屏手机
 * - LandscapeLayout: 横屏手机
 * - TabletLayout: 平板双栏
 * - DesktopLayout: 桌面三栏（rail + 列表 + 详情）
 */
export { PortraitLayout } from './PortraitLayout';
export { LandscapeLayout } from './LandscapeLayout';
export { TabletLayout } from './TabletLayout';
export { DesktopLayout } from './DesktopLayout';
export type { PlatformLayoutProps } from './types';
