# 第二轮补刀 · 前端（清单外新增）

> 第一轮 `hostile-design-review.md` 有 20 宗罪 + 80 细节，但按盲区清单复查后，以下 **14 条**均不在其清单里（注意：第一轮「绞刑架 18-21」只点到了极浅层的 aria 缺失；本轮聚焦的是系统性缺陷：运行时崩溃、错误边界、i18n 结构性失效、生命周期与 PWA 完整性）。每条均先 `grep` / `sed` 核实原文行号后落笔。宁可刻薄，不许编造。

---

## 补刀 F-01：`main.tsx` 在 `initLang()` 之前调用 `t()` —— 首个错误文案的语言偏好静默失效

- **证据**：
  - `frontend/src/main.tsx:19`：`if (!container) throw new Error(t('app.rootMissing'));`
  - `frontend/src/main.tsx:31-32`：`import { initLang, t } from '@/core/i18n/messages'; initLang();`
  - ES module 的 `import` 声明会被提升，所以 `t` 本身有定义（不会 ReferenceError）；但 `initLang()` 在 `:32` 才调用，而 `messages.ts:195` 的 `currentLang` 初始值是 `'zh'`（`:206` 的 `t()` 读 `entry[currentLang]`）。
- **为什么是问题**：一个"用户可见文案"调用发生在 `initLang()` 之前——用户选了 English，这行抛出的错误文案仍是中文。这不是致命 bug（#root 通常存在），但它是第一轮完全没提的初始化顺序错误：一旦把默认语言改成异步加载/URL 参数，这行就是第一个炸点。第一轮绞刑架 55 只批"硬编码中文残留"，没发现语言初始化顺序问题。
- **正确做法**：把 `initLang()` 挪到 `if (!container)` 之前；或更彻底，去掉这条 `throw` 里的 `t()`，改为 `throw new Error('Missing #root container')`（技术错误不需 i18n）。

## 补刀 F-02：无 ErrorBoundary —— 任何一次渲染 throw 白屏整个 app

- **证据**：`grep -rn 'ErrorBoundary\|componentDidCatch\|getDerivedStateFromError' frontend/src/` = **0 结果**。`main.tsx:29-35` 的 `<StrictMode><HashRouter><Boot><AppRoutes/></Boot>...` 没有任何 error boundary 包裹。
- **为什么是问题**：`MessageList` 的 `messages.find()`（`:175`）、`conversationTitle()` 里对 `conv.members[0]` 的解引用（`titleUtil.ts:11-12`）、`settings` 里 `auth.session?.profile` 的可选链——任何一处遇到异常 shape 的后端帧，React 19 默认行为是**卸载整棵组件树**，用户看到纯白页面且无法恢复（只能手动刷新，而刷新后如果数据来自 localStorage 会再次触发）。第一轮全文 347 行从未提过 ErrorBoundary。
- **正确做法**：在 `AppRoutes` 外层至少放一层 `<AppErrorBoundary fallback={...}>`（class 组件实现 `getDerivedStateFromError`）；关键子树（消息列表、会话列表）各放一层，fallback 提供"重试/返回会话列表/报告错误"按钮。

## 补刀 F-03：`MessageActions` 的 5 个按钮键盘用户无法触发打开态（aria 有，可达性无）

- **证据**：`MessageList.tsx:91-126` 的 `MessageActions` 用 `onPointerDown` + `onPointerUp` + `onPointerLeave` 控制 `open` 状态，CSS `features.css:65-68` 默认 `opacity:0; pointer-events:none;`，靠 `.uf-bubble:hover` 或 `.uf-bubble__actions--open` 或 `:focus-within` 显示。
- **为什么是问题**：
  1. 第一轮绞刑架 20 说"五个匿名按钮连播"，但**这轮代码已经加了 `role="toolbar"` 和每个 `IconButton` 的 `aria-label`**（`MessageList.tsx:114-121`）——第一轮批评的是旧版本，它没有复核当前代码是否已修。
  2. 真正的问题是键盘用户：按钮默认 `pointer-events:none`，Tab 能聚焦（`:focus-within` 会显示），但**第一次 Tab 进入时视觉上仍然隐藏**（focus-within 生效后可见，但 Tab 序列要先经过 5 个隐藏按钮——用户不知道自己在哪）。长按只在 `onPointerDown` 触发，键盘 Enter 不会触发 `startLongPress`。
  3. `role="toolbar"` 的 `aria-label` 是 `t('msg.action.reply')`（"回复"），给整个 5 按钮工具条命名为"回复"——语义错误。
- **正确做法**：用真正的 `button aria-expanded` 触发菜单，或把五个按钮改成 `<menu>` 语义；`aria-label` 改为 `msg.actions`；确保 `:focus-within` 与 `aria-expanded` 同步；键盘 Enter/Space 能展开动作组。

## 补刀 F-04：`MessageList` 的 `role="log" aria-live="polite"` 会把每条新消息读两遍，且把 200 条历史一次性灌给读屏

- **证据**：`MessageList.tsx:170`：`<div className="uf-msglist" ref={scrollRef} role="log" aria-live="polite" aria-relevant="additions">`。
- **为什么是问题**：第一轮绞刑架 20 说"无 role=list/item 语义"，但这轮它用的是 `role="log"`（不是 list），而且加了 `aria-live="polite"`。问题是：
  - `requestSync(convId, 0, 200)`（`ChatPage.tsx:31`）一次性插入 200 条消息，每一条都是 `aria-relevant="additions"` → VoiceOver 会把 200 条历史全文朗读一遍，用户进群就被 200 条消息淹没。
  - 自己发送的消息（`appendLocal` → `applyAck` 更新）也会触发新增朗读，而用户刚打字的内容不需要被复述。
- **正确做法**：`aria-live` 只挂在"新消息到达"的**单个**入口（比如 `role="status"` 的 sr-only 区域，内容为"收到 N 条新消息"），历史列表用普通 `role="list"`；对 `messages.length` 的变化做节流，只对"非本人发送 + 当前会话可见"的新增播报。

## 补刀 F-05：`--primary-text` 在亮色 `surface-2` 上的对比度踩线，且 `focus-visible` 错误地用填充色而非文字色

- **证据**：
  - `tokens.css:62`：`--primary-text: var(--primary-dark); /* 亮色文字态 #1d4ed8：on #ececec 5.81:1（--primary 仅 4.38） */` —— 注释自己承认直接用 `--primary` 作亮色文字只有 4.38:1（不达标），所以专门定义了 `--primary-text`。
  - 但 `base.css:50-52` 全局 `:focus-visible { outline: 2px solid var(--primary); }` 和 `tailwind.css:44-46` 的重复定义用的是 `--primary`（亮色 #2563eb），而非为文字可读性设计的 `--primary-text`；`ui.css:92` 同。
  - `SettingsPage.tsx:150-165` 三个主题按钮只调 `setTheme()`（`ui.ts:27` 仅改 `documentElement.dataset.theme`），没有任何对比度重算/CSS 层校验。
- **为什么是问题**：第一轮绞刑架 6/7 批的是 badge 和 disabled 态，没发现**焦点指示器本身**在亮色 `surface-2: #ececec` 上的对比度问题——`--primary` (#2563eb) on #ececec ≈ 4.38:1，低于非文字对比度 3:1 其实达标，但注释自己标注的 4.38 是"文字态不达标"；真正的缺陷是**两套语义色变量存在却用错地方**：作者定义了 `--primary-text` 专供亮色文字，却在 outline 上继续用 `--primary`。暗色态更有 `--primary-text: #60a5fa`（`tokens.css:95`），但 outline 仍用 `--primary: #2563eb`——深灰底 #0d0d0d 上 #2563eb 的对比度约 3.4:1，勉强及格却不是设计意图。
- **正确做法**：`:focus-visible` 的 outline 统一改用 `var(--primary-text)`；把对比度断言写进 CSS test 覆盖 light/dark 两态（第一轮表扬 tokens.css 注释纪律，但这轮证明纪律只写在注释里）。

## 补刀 F-06：`prefers-reduced-motion` 只压动画时长，没关掉 `scroll-behavior`/`aria-live` 的自动滚动

- **证据**：`base.css:107-111` 的 `@media (prefers-reduced-motion: reduce)` 只设 `animation-duration: 0.001ms` 和 `transition-duration: 0.001ms`；`MessageList.tsx:126-133` 的 `useLayoutEffect` 在新消息时强制 `node.scrollTop = node.scrollHeight`（瞬间跳转，无平滑也无尊重 reduced-motion 的分支）；`tailwind.css:69-77` 单独写了包含 `scroll-behavior: auto` 的 reduce 规则——两套 reduce 规则不一致。
- **为什么是问题**：前庭障碍用户对"新消息强制滚动"极其敏感；第二轮代码里 jump 按钮（`MessageList.tsx:155`）做的是瞬间 `scrollTop = scrollHeight`，而在 reduce 模式下应该**不自动滚动、只显示"有新消息"提示**。第一轮绞刑架 12 批评"无平滑滚动"，方向完全相反——无障碍要求恰恰是在 reduce 模式下不要自动滚动。
- **正确做法**：`useLayoutEffect` 读取 `matchMedia('(prefers-reduced-motion: reduce)').matches`，命中时不自动跳转，改为增量提示；统一两处 reduce 媒体查询到一份。

## 补刀 F-07：EventTarget 监听器泄漏 —— `initTheme()` 在 StrictMode 下注册两次 matchMedia，永不 remove

- **证据**：`ui.ts:60-65`：`matchMedia('(prefers-color-scheme: light)').addEventListener('change', ...)` — 没有保存返回值，没有对应的 `removeEventListener`。`boot.tsx:13` 的 `useEffect(() => { initTheme(); ... }, [])` 在 React 19 StrictMode 下开发模式会挂载两遍 → 注册两个永久监听器。
- **为什么是问题**：第一轮绞刑架 39 批评了心跳每 20s 重渲染，但没发现这个**真正的监听器泄漏**。生产模式 StrictMode 不双挂载，所以影响有限；但 HMR 热更新时 `initTheme()` 会被反复调用，每次泄漏一个监听器，长时间开发会积累。
- **正确做法**：`initTheme()` 返回 cleanup（`MediaQueryList.removeEventListener`），在 `Boot` 的 `useEffect` 返回中调用；或改成一次性的模块级 `let initialized = false` 守卫。

## 补刀 F-08：Service Worker 只做 push，`notificationclick` 永远聚焦 first window 而不是对应会话

- **证据**：`public/sw.js:38-44`：`const target = clients.find((client) => 'focus' in client); if (target) return target.focus(); return self.clients.openWindow('/');`。push 载荷（`sw.js:21-24`）只取 `title`/`body`，不带 `convId`。
- **为什么是问题**：第一轮**完全没有提到 Service Worker**（全文 grep 无 sw.js）。这是真实功能缺陷：用户点通知后落到**第一个窗口的当前页面**，而不是产生消息的会话——IM 通知的基本契约被破坏。另外 `tag: 'ufot-notification'` 固定值让所有会话的通知互相覆盖，多会话同时来消息只显示最后一条。
- **正确做法**：服务端 push payload 带 `convId`；SW 在 `notificationclick` 里 `clients.openWindow('/#/chats/<convId>')`（HashRouter）；`tag` 改为 `ufot-${convId}` 避免覆盖。

## 补刀 F-09：Service Worker 无 `pushsubscriptionchange` 处理 —— VAPID 密钥轮换后推送永久静默失效

- **证据**：`grep -rn 'pushsubscriptionchange' frontend/public frontend/src` = 0 结果（只在 `node_modules/typescript/lib/lib.webworker.d.ts` 有类型定义）。
- **为什么是问题**：浏览器在推送订阅过期/VAPID key 改变时触发 `pushsubscriptionchange`；不处理意味着**用户设备换了订阅，服务端 `pushsvc` 内存里还拿着旧 endpoint**，而 `pushsvc` 只有在收到 404/410 时才删除订阅（`pushsvc.go:216-220`）。结果是推送静默失效，没有任何一方知道。
- **正确做法**：在 `sw.js` 加 `self.addEventListener('pushsubscriptionchange', ...)`：用 `self.registration.pushManager.subscribe()` 重新订阅，POST 新 subscription 到 `/api/push/subscribe`（带上用户身份由 cookie 提供），旧 subscription 由服务端 `Clear` 或 `Add` 按 endpoint 覆盖。

## 补刀 F-10：SW 的 `skipWaiting()` + `clients.claim()` 无版本协商 —— 更新时可能让旧页面持有旧 push 订阅

- **证据**：`public/sw.js:2-9`：`install` 里无条件 `self.skipWaiting()`，`activate` 里无条件 `self.clients.claim()`；没有 `message` 事件监听，也没有 skipWaiting 的确认流程。
- **为什么是问题**：激进的 skipWaiting 会让新 SW 立即接管旧页面，而旧页面的 JS 上下文（React app）仍持有旧状态——尤其 SettingsPage 的 push 订阅流程（`SettingsPage.tsx:83-95`）跨 SW 生命周期时，endpoint 可能对不上新 SW 的 subscription。第一轮对 PWA 零覆盖。
- **正确做法**：`install` 不做 `skipWaiting`，改为 `postMessage({type:'SKIP_WAITING'})` 由页面确认后触发；`activate` 里 `clients.claim()` 保留但增加版本日志。

## 补刀 F-11：无 Web App Manifest，不可安装；`index.html` 缺 apple-mobile-web-app 系列 meta

- **证据**：`find frontend -iname '*manifest*'`（排除 node_modules）= 0；`frontend/index.html:1-19` 只有 viewport / color-scheme / description / icon 四个可用 meta；没有 `manifest` link，没有 `apple-mobile-web-app-capable`、`theme-color`、`apple-touch-icon`。
- **为什么是问题**：一个 IM 客户端不能在手机主屏安装，通知体验退化成 Safari 标签页。第一轮"功能坟场"列了几十个缺失功能，却没发现 PWA 最基础的 installability 为零。
- **正确做法**：新增 `public/manifest.webmanifest`（name/short_name/start_url `/#/chats`/display standalone/theme_color/background_color/icons 192+512 PNG）；`index.html` 加 `<link rel="manifest">`、`<meta name="theme-color">`、iOS meta；补图标资源。

## 补刀 F-12：`vite.config.ts` 把 `chunkSizeWarningLimit` 提到 900KB —— 首屏 bundle 失控被主动静音

- **证据**：`vite.config.ts:19`：`chunkSizeWarningLimit: 900`（默认 500）；全库 `grep -rn 'React.lazy\|lazy(\|Suspense' frontend/src/` = 0；`main.tsx:1-16` 静态 import 全部页面（LoginPage/ChatLayout/ChatPage/SettingsPage/DebugPage）+ 所有 CSS + `@fortawesome/free-solid-svg-icons` 整包（`Icon.tsx:12-56` 单文件 import 40+ 个图标定义）。
- **为什么是问题**：没有任何代码分割（route-level lazy）、没有 `React.memo`、没有 tree-shaking 友好图标按需引入。900KB 阈值等于告诉构建工具"我不想知道 bundle 有多大"。第一轮性能部分一字未提（它的"性能"最接近的是绞刑架 72 的 O(n²) find）。
- **正确做法**：`React.lazy` + `Suspense` 切 Login/Chat/Debug 路由；FontAwesome 改用 `library.add()` + 显式 icon imports 或 `@fortawesome/react-fontawesome` 的 tree-shakable 形式；恢复 `chunkSizeWarningLimit: 500` 并在 CI 里 `vite build` 后检查 gzip 大小预算。

## 补刀 F-13：无消息列表虚拟化，O(n²) `find` 与 200 条起步的 DOM 同时存在

- **证据**：`MessageList.tsx:175`：`const reply = messages.find((m) => m.msgId === message.replyTo)` 在 `messages.map()` 内 → O(n²)；`ChatPage.tsx:31`：`requestSync(convId, 0, 200)`；`DebugPage.tsx` 全量 `<pre>` 渲染（第一轮绞刑架 42 提到过 DebugPage，但没提 MessageList 的规模问题）。
- **为什么是问题**：200 条 × 每条平均 5 个按钮 + 气泡 DOM ≈ 1400 节点，加上引用查找 40000 次比较——在入门手机上滚动明显掉帧。第一轮绞刑架 72 点到了 `find`，但没把它和"无虚拟化、无分页、500 条后线性劣化"连起来。
- **正确做法**：引入 `@tanstack/react-virtual` 或 `react-window` 做窗口化；建立 `Map<msgId, ChatMessage>` 索引替代 `find`；`requestSync` 改分页（limit=50 + 滚动加载）。

## 补刀 F-14：i18n 占位符替换用 `replaceAll` 无转义 + en/zh 文案键不对等，语言切换靠整页 reload

- **证据**：
  - `messages.ts:213-221`：`t()` 用 `text.replaceAll('{' + k + '}', String(v))` — 无 ICU 复数/性别支持，也没法表达 `{n} 条消息` 的英文复数（现在所有 `{n}` 都是裸数字拼接）。
  - `SettingsPage.tsx:152-158`：切换语言用 `setLang('zh'); location.reload()` — 丢掉所有未保存的表单状态、WS 连接重建、正在输入的消息丢失。
  - `router.tsx:51`：`description="输入现有会话 ID 或从会话列表进入聊天。"` 硬编码中文（第一轮绞刑架 55 提到过 ChatPage/SettingsPage 的硬编码，但没提 **router.tsx** 这一处）；`titleUtil.ts:15` 的 `` `会话 ${convId}` `` 同样是硬编码中文（第一轮批了"会话 N"但归因于 ChatPage，实际逻辑已抽到 titleUtil）。
  - `AppShell.tsx:59`：`<nav aria-label="底部导航">` 硬编码中文且无 t()（绞刑架 55 的点名清单里没有 AppShell）。
- **为什么是问题**：第一轮绞刑架 54/55 说"文案 key 存在，页面不用"，但这轮代码里 ChatPage 已经改成 `t('chat.infoId')`、ConversationList 已用 `conversationTitle()` —— 第一轮批评的**具体行号已失效**。真正剩下的硬编码在它没查的文件（router/titleUtil/AppShell/env/client/http）。而且切换语言靠 reload 是产品级缺陷：用户正在输入的长消息直接消失。
- **正确做法**：补齐 `messages.ts` 的 `app.emptyConversationsHint` 引用（router.tsx:51 应调 `t()`）；`titleUtil.ts` 返回 key 而非文案；`AppShell.tsx:59` 用 `t('nav.bottom')`；`t()` 升级为 `Intl.MessageFormat`（复数/选择）；`setLang()` 改为 `setState` 触发重渲染而非 reload。

---

**第二轮前端合计：14 条新增问题**（全部不在第一轮 20 宗罪 / 80 细节清单内）。
EOF
