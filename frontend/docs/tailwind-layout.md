# UFOT 前端 · Tailwind 布局基础与断点规则

适用范围：`frontend/`（不覆盖 `server/`）。状态：**可接入基础**，未重写组件。现有 MD1 样式（`src/styles/{tokens,base,ui,layout,features}.css`）保持不动；`src/styles/tailwind.css` 已提供 `@tailwind base/components/utilities`、reduced-motion 与安全区，待后续在 `src/main.tsx` 顶部引入后逐组件迁移。

Tailwind 版本：v3.4.x（`package.json` 中 `tailwindcss ^3.4.17`，`postcss ^8.5.6`，`autoprefixer ^10.4.21`）。配置：`tailwind.config.ts`（content = `./index.html`, `./src/**/*.{ts,tsx}`，darkMode = `[data-theme="dark"]`），`postcss.config.cjs`。

## 主题令牌（黑白底 + 正红/正黄/正蓝，禁 emoji）

| 类别 | Tailwind token | 值 | 来源 |
|---|---|---|---|
| 底色 | `bg-surface` / `bg-bg` | `var(--surface)` / `var(--bg)`（亮 `#fafafa`、暗 `#121212`） | `src/styles/tokens.css:66,80`（light/dark 块） |
| 文字 | `text-ink` | `var(--text)`（亮 `#212121`、暗 `#f5f5f5`） | `src/styles/tokens.css:69,84` |
| 强调蓝 | `blue` / `text-blue` / `bg-blue` | `#1d4ed8` 正蓝 | `src/styles/tokens.css:47` |
| 强调红 | `red` | `#e5484d` 正红 | `src/styles/tokens.css:49` |
| 强调黄 | `yellow` | `#f5a524` 正黄 | `src/styles/tokens.css:51` |
| 圆角/阴影 | `rounded-card` / `shadow-elev1` | `2px` / MD1 elev-1 | `src/styles/tokens.css:25,57` |

所有图标继续使用 FontAwesome SVG 组件（`package.json:14-18`），**禁止使用 emoji 作图标或文案**。

## 平台断点表

| 平台 | 判定条件 | 导航形态 | 布局规则 |
|---|---|---|---|
| portrait mobile（竖屏手机） | `(orientation: portrait) and (max-width: 767px)`（token `pt`；现有 `layout.css:91`） | 底部 Tab 栏（`.uf-bottomtabs`），`env(safe-area-inset-bottom)` 内边距 | 单列；shell 单列并预留底部 tab 高度（`layout.css:92`）；列表/详情用 `data-pane` 切换（`layout.css:88-90`）；触摸目标 ≥48px（`tokens.css:35`） |
| landscape mobile（横屏手机） | `(orientation: landscape) and (max-height: 500px)`（token `ls`；新增，覆盖宽度>767 的矮屏） | **禁止底部 Tab**：改为左侧窄栏（`≥64px`，复用 `.uf-rail`）或顶栏（`≥56px`，复用 `.uf-topbar`）；二选一，避免占满屏幕高度 | shell 两列 `rail + main` 或单列 + 顶栏；`padding-bottom: 0`；`tailwind.css` 中 `.uf-bottomtabs { display:none !important }`；内容区 `min-height:0` 可滚动；输入区压缩（保持 composer ≥48px） |
| tablet（平板） | `(min-width: 768px) and (max-width: 1023px)`（token `tab`；现有 `layout.css:87`） | 左侧 rail 常驻（64px） | shell 两列 `rail + main`；聊天区单列 + `data-pane` 切换（`layout.css:88-90`）；列表宽 300px（`tokens.css:101`）；底部 tab 隐藏 |
| desktop（桌面） | `(min-width: 1024px)`（token `desk`；现有 `layout.css:87` 的上界） | 左侧 rail 常驻 | shell 两列 `rail + main`；聊天区三列 `list(340px) + detail`（`layout.css:53`）；列表与详情并排，无 pane 切换；隐藏底栏 |

Tailwind 用法示例：`pt:flex-col ls:flex-row tab:grid desk:grid-cols-[var(--rail-w)_minmax(0,1fr)]`；媒体查询 token 已定义于 `tailwind.config.ts`，与现有 CSS 媒体查询保持一致，避免双套断点漂移。

## 横屏底部导航改造原则（强制）

1. 只要 `(orientation: landscape) and (max-height: 500px)` 命中，`.uf-bottomtabs` 一律 `display:none`（`tailwind.css` @layer utilities），shell 的 `padding-bottom` 归零。
2. 导航容器由组件渲染两个变体：侧边 `.uf-nav-side`（宽 64px，复用 `.uf-rail` 结构）或顶栏 `.uf-nav-top`（高 56px，复用 `.uf-topbar` 结构）。优先侧边栏，窄于 640px 且横屏时可用顶栏。
3. 输入区与消息区不得因导航占位被压到不可见：`min-height:0` + `overflow-y:auto`（`layout.css:50,78`）。
4. 安全区：横屏左右安全区用于侧边栏 `padding-left: env(safe-area-inset-left)`；竖屏底部安全区保留给底部 tab（`layout.css:74`）。

## 接入步骤（后续任务，非本次范围）

1. 安装依赖：`npm install`（本次未执行）；确认 `node_modules/tailwindcss` 可用。
2. 在 `src/main.tsx` 顶部加 `import '@/styles/tailwind.css';`（当前引入顺序见 `src/main.tsx:10-14`），置于旧样式之前，先验证无视觉回归。
3. 按页面逐步把 `.uf-*` 替换为 Tailwind 工具类；主题切换继续用 `[data-theme='dark']`（`tokens.css:70`）。
4. 验证：`npx tsc --noEmit`（非产物命令）；**禁止** `npm run build` / `vite build` 等任何构建命令，禁止提交与 SSH 生产。

## 证据索引

- 无 Tailwind/PostCSS 配置：`find . -maxdepth 2 -name 'tailwind*' -o -name 'postcss*'` 仅得到 `vite.config.ts`。
- 依赖缺失：原 `package.json:24-30` 无 tailwind/postcss/autoprefixer；`node_modules` 仅 postcss 8.5.34（Vite 传递依赖）。
- 断点来源：`src/styles/layout.css:86,91,92`（`max-width:1023px` 两列转单列、手机隐藏 rail）；尺寸令牌：`src/styles/tokens.css:33-35`。
- 安全区/减弱动效现状：`src/styles/layout.css:74`、`src/styles/base.css:124`。
