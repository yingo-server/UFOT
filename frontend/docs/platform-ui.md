# 平台布局组件（src/ui/platform）

## 目的

按平台/断点拆分 UI 容器：每个布局只负责 shell、栅格、安全区（safe-area），
不引入业务状态，不 import core store。数据与交互全部通过 props 注入，
便于在不重写业务逻辑的前提下替换外层容器。

## 目录结构

```
src/ui/platform/
  PortraitLayout.tsx   竖屏手机：底部导航
  LandscapeLayout.tsx  横屏手机：顶部导航 + 可选侧详情
  TabletLayout.tsx     平板：左侧导航 + 双栏（main/detail 并排）
  DesktopLayout.tsx    桌面：rail + 列表 + 详情三栏
  types.ts             公共 props 类型 PlatformLayoutProps
  index.ts             统一出口
```

## 统一 Props

所有布局接受同一组 props（`types.ts`）：

```ts
interface PlatformLayoutProps {
  nav: ReactNode;      // 导航内容，布局只决定摆放位置
  main: ReactNode;     // 主内容区
  detail?: ReactNode;  // 可选详情区，允许为空
}
```

## 各布局规则

| 布局 | 适用断点 | 导航位置 | 内容结构 |
| --- | --- | --- | --- |
| PortraitLayout | 竖屏手机（< sm） | 底部标签栏（含 `pb-[env(safe-area-inset-bottom)]`） | main 占满剩余高度；detail 叠加为底部覆盖层 |
| LandscapeLayout | 横屏手机 | 顶部横条（含 `pt-[env(safe-area-inset-top)]`），避免底部栏占满高度 | main 与 detail（1/3 宽、max-w-sm）横向并列 |
| TabletLayout | 平板（md~lg） | 左侧栏（w-24） | main 与 detail 等宽双栏；detail 为空时 main 占满 |
| DesktopLayout | 桌面（lg+） | 最左 rail（w-16） | rail + 列表（main, w-80）+ 详情（detail, flex-1）三栏；detail 为空时占位扩展 |

## How to adopt

1. 在路由外壳处按断点选择布局（示例，不强制）：

   ```tsx
   import { DesktopLayout, PortraitLayout } from '@/ui/platform';

   <PortraitLayout nav={<MyTabs />} main={<ChatList />} detail={openChat ? <ChatDetail /> : undefined} />
   ```

2. `nav` 由调用方渲染（如现有 `AppShell` 中的 NavLink 列表拆出来传入），
   布局组件不感知路由、store 或 i18n。
3. `detail` 为 `undefined` 时所有布局均正确回退：
   - Portrait：不渲染覆盖层；
   - Landscape：main 占满；
   - Tablet：main 占满；
   - Desktop：详情位为空占位区。
4. 类名使用 Tailwind 语义色（`bg-surface`、`border-line`），需 Tailwind
   配置提供对应 token（Tailwind 配置由另一子代理添加；当前 `tailwind.config.ts`
   已存在，token 若缺失需在该配置中补齐）。

## 禁止事项

- 布局组件内不得 import `@/core/*`、不得调用 store、不得写业务状态。
- 不得在布局内放置业务文案/i18n 调用；aria-label 使用通用词（primary/detail）。
- 禁止运行任何构建命令；验证仅允许 `npx tsc --noEmit`。
