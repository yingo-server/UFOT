/**
 * 平台布局组件的公共类型定义。
 *
 * 约束：布局组件只负责 shell / 栅格 / 安全区，不引入业务状态，
 * 不 import core store。数据与交互由调用方通过 props 注入。
 */
import type { ReactNode } from 'react';

/** 所有平台布局统一接受的 props。detail 允许为空。 */
export interface PlatformLayoutProps {
  /** 主导航内容（由调用方渲染，布局只决定摆放位置）。 */
  nav: ReactNode;
  /** 主内容区。 */
  main: ReactNode;
  /** 可选的详情区（双栏 / 三栏布局使用；为空时主区占满）。 */
  detail?: ReactNode;
}
