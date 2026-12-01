# 细节绞刑架（80 条）

### UI / 视觉

1. `--r-full: 999px` 声明"仅 Tabs 使用"，但 MD3 里 full 圆角属于 FAB/指示 pill/搜索栏（material-3 component-catalog.md:185,227），UFOT 恰恰把这些组件全做成 6px 方角。
2. `--fs-sm: 13.5px` 半像素字号——MD3 Label Small 是 11sp/500，Title Small 是 14sp/500，13.5 谁都不是。
3. `--icon-sm/md/lg: 18/22/26px`——非 MD3 的 20/24px 体系，也非 SF Symbols 档位，第三套图标尺寸刻度。
4. `.uf-avatar` 方形头像（ui.css）——MD3 与 HIG 里 avatar 均为 corner-full 圆形，无任何体系支持方形。
5. `.uf-composer__input:hover { background: var(--bg) }`（features.css）——hover 让输入框降到页面背景色，层级向下走；MD3 hover 永远升高（state layer 叠加）。这是反着学 state layer，学出了负数。
6. `.uf-badge` 默认态：`--text-dim (#5c5c5c)` 底 + 白字 ≈ 4.0:1，11px 字号，低于 WCAG 4.5:1（apple accessibility.md 硬性要求）；tokens.css 里自己标注的对比度纪律在别处破了。
7. `.uf-btn:disabled { opacity: 0.45 }`——白 on #2563eb 降到 ~2.3:1，仅靠透明度承载状态语义，HIG accessibility.md 要求非色彩通道。
8. 徽标 `.uf-badge { border-radius: var(--r-s) }` 方形徽标——MD3 badge 全部 corner-full。
9. 顶栏 `background: transparent`（layout.css）+ 消息从其下滚过时无 scrim/elevation 变化——内容顶到标题底下直接重叠。
10. `--dur-fast: 120ms / --dur-base: 200ms` 两档固定 cubic-bezier——MD3 expressive 是 spring 物理，这是 MD2 语言。
11. Dialog 开有 `uf-dialog-in` 动画、关无任何动画，DOM 直接蒸发——动画界的半截工程。
12. 消息列表无平滑滚动：新消息瞬移贴底（MessageList.tsx:41-52）、jump 按钮瞬移（:64-67），2025 年无一处 scroll-behavior。
13. `.uf-badge` 11px 字号硬编码——不走任何 `--fs-*` token，字号纪律漏网（`.uf-bottomtabs__item` 也是硬编码 11px）。
14. `tokens.css:100-102` 亮色 `--text-faint` 与 `--text-dim` 同值 `#5c5c5c`——三档文字层级实为两档，`--text-faint` 是编译安慰剂。
15. MD3 Navigation Bar 规范 80dp + indicator pill（navigation-patterns.md:80-95），UFOT 的 `.uf-bottomtabs` 高度由内容撑、active 态只是变色，无指示 pill。
16. 没有 state layer 系统：交互反馈是 background 换色 + opacity 0.72 + scale(0.98) 三件套混搭——iOS 式按压和 MD3 式 state layer 各来一半。
17. `.uf-tab` 胶囊是全站唯一 full 圆角，而 MD3 里 segmented button 本不该用 full——抄 MD2 的旧式分段控件还抄了个例外当规则。

### 交互 / 功能细节

18. `ConversationList.tsx:71` 列表项无 `aria-current`，但 features.css:19 写了对应样式——选中的会话对 VoiceOver 不可辨识，宪法级 a11y 违规。
19. `ConversationList.tsx:99` 搜索框 `aria-label` 用 placeholder 文案——Field 包装器就在旁边却不用。
20. `MessageList.tsx` 无 `role="list"`/item 语义，气泡操作按钮组无 `role="toolbar"`——VoiceOver 听到五个匿名按钮连播。
21. `router.tsx:27-36` `RouteEffects` 每次路由切换强制 `main.focus()`——屏幕阅读用户焦点落点与视觉位置脱节；`tabindex=-1` 的 main 不是合理焦点目标。
22. `router.tsx:47` 通配路由 `*` 静默重定向 `/chats`——404 语义被吞。
23. 消息时间戳不带日期（MessageList.tsx:9-12）——隔天凌晨与三年前的消息显示同样的 "09:41"，长会话无法定位时间。
24. `formatTime` 双胞胎（MessageList.tsx:9-12 与 ConversationList.tsx:13-21）+ `formatDay`——三份手写日期格式化，0 次 `Intl.DateTimeFormat`，英文环境日期显示 `2025-6/3`。
25. 引用回复点击不跳转原消息；原消息被撤回后 `messages.find`（MessageList.tsx:99）找不到就静默不渲染，无降级文案——幽灵引用。
26. 编辑消息无"已编辑"标记（types.ts 连字段都没有），他人看不到编辑。
27. 撤回无时限（微信 2 分钟、Telegram 48 小时的基本约束都没有）。
28. mentions 无任何消费端：正文里 `@数字` 不高亮、无"有人@我"提醒，msg store 的 mentions 字段只写不读。
29. 草稿：无，切会话即焚（Composer 是每次挂载的新实例）。
30. 失败消息不可编辑只能原样重发（Composer.tsx:69-72 先清空再标记失败；handleRetry 原样重投）。
31. 文件选择 accept 白名单（Composer.tsx:95）与 `MEDIA_LIMITS.file` 20MB 档不自洽——UI 没有任何"文件"类目入口，20MB 限额与 file mtype 是纸上谈兵。
32. `media.ts:46-55` 扩展名白名单 vs `file.type` 前缀限额是两套判定——改名的文件通过预检、type 为空的合法图片走错限额档。
33. `AppShell.tsx:37-45` 连接诊断藏在点击弹出的 toast 里 4.2 秒自动消失——persistent 问题用 transient 反馈回答（HIG feedback.md 禁忌）。
34. Toast 队列非确定性：`useToastAutoDismiss`（Toast.tsx:47-56）每次新 toast 到达重置计时器却删 `items[0]`（最老的），并发 toast 消失顺序混沌；`slice(-3)`（ui.ts:56）砍第四条无动画。
35. Toast ICON_FOR 中 error 和 warn 都是 warning 图标（Toast.tsx:16-19）——错误与警告无视觉区分。
36. Toast 注释说"提示用蓝"，CSS 实现是灰 `.uf-toast--info { background: var(--surface-2) }`——注释与实现不符。
37. 登录页不用 `<form>`（LoginPage.tsx 无 form/onSubmit）——回车提交失效、密码管理器兼容性报废。
38. 登录页密码框 `autoComplete="new-password"`（LoginPage.tsx:50）——登录页应为 current-password，一行属性让密码管理器拒绝填充。
39. `client.ts` 心跳每 20s PONG → `useConnStore.setState({ latencyMs })` 每 20 秒触发订阅组件重渲染，为了一个 hover title 里的数字。
40. 应答帧不校验 id：`allocateId()`（client.ts:88）的自增 id 从未与回执核对，乱序/重放回执照单全收。
41. `debug/db.ts` 每条 WS 收发写 IndexedDB，无上限无轮转——重度用户一天几十万条；注释吹"No secrets"（header 脱敏了），但 `body` 存**完整聊天明文**。
42. `DebugPage.tsx:36` `<pre>` 渲染全部日志，十万条直接挂主线程，无虚拟化无分页。

### CSS / Token / 架构

43. `main.tsx:11-16` CSS import 顺序：tailwind.css 最前，其 base 层 body 样式被后进 tokens.css/base.css 覆盖——靠 import 顺序巧合压制冲突，动一下顺序就翻车。
44. `tailwind.css:30-33` `:root { color-scheme: light dark }` 与 tokens.css 的 `[data-theme] color-scheme` 双写打架，原生控件配色取决于文件顺序——又是赌运气。
45. `tailwind.config.ts` boxShadow 引用已删除的 `--elev-*`，编译出空阴影（见罪⑫）。
46. `tailwind.config.ts` `fontFamily.sans: ['Roboto',...]` vs `base.css:27` 的 `-apple-system,...`——同 app 两个字体栈。
47. `layout.css` 横屏断点含 `min-width: 768px`，`tailwind.css` 的 `uf-nav-landscape` 不含——同一"横屏"概念两个定义，768px 接缝处打架。
48. `tailwind.css:57-63` `.uf-nav-landscape` 发布了内容为两条注释的空 class。
49. `tailwind.css:4-6` 注释说"尚未在 main.tsx 引入"，main.tsx:11 第一行就 import 了——同一文件文档说谎两次。
50. `base.css:50-52` `*:hover { scrollbar-color }`——对所有元素挂 hover 选择器，全局性能毒药。
51. `ChatPage.tsx:31` `NO_TYPING` 模块级哨兵常量绕 zustand v5 引用稳定性——`useShallow` 就在那里，此模式已在 ConversationList.tsx:27-31 蔓延出第二处。
52. `ConversationList.tsx:43-52` `error instanceof Error ? console.error(error) : undefined;`——用三元执行 console.error 返回 undefined；且空态不区分"没会话"和"拉取失败"（:107 两种情况渲染同一 EmptyState），网络挂了用户看到"还没有会话"。
53. `AppShell.tsx:14-21` 与 `SettingsPage.tsx:53-59` 一字不差的 `connLabel` 五层三元嵌套复制粘贴——纯函数抄两遍，第三处迟早再抄。
54. `ChatPage.tsx:204` `ID：{convId}` 硬编码，而 messages.ts 里躺着现成的 `chat.infoId` key——文案 key 存在，页面不用，用裸中文。
55. `ChatPage.tsx` 约 8 处硬编码中文（:53 会话 N、:125 请从会话列表、:142 正在输入、:173、:206、:234 成员（N）、:238 成员 N、:117）；`SettingsPage.tsx:116,122,137` hint 全硬编码——commit `611a1b5` 宣称 "no hardcoded Chinese copy" 是说谎或没做完。
56. `env.ts:47-48` `wsSchemeWarning` 返回硬编码中文诊断串，且全库 0 调用——死函数还带文案。
57. `boot.tsx:14-15` + `LoginPage.tsx:15-18` 每次挂载都 `loadMethods()`，StrictMode 下至少两遍，结果只用来渲染一条用户无法处理的 warn。
58. `SettingsPage.tsx:85` 组件层裸调 `/api/push/subscribe`——其他一切 API 走 domain 层，push 订阅是唯一裸写 endpoint 的特例。
59. `SettingsPage.tsx:5` import 了 `getLang/setLang` 但全页无语言切换 UI——双语系统无切换入口。
60. main.tsx 用 HashRouter（:13）——2025 年新项目 hash 路由，深链接/SEO/切分全灭，无任何技术约束要求。
61. `MessageList.tsx:154` `uf-retry`、`ChatPage.tsx:117` `uf-only-mobile`、`MessageList.tsx:101` `uf-quote__text`——三个全库不存在的 CSS 类（最后一个仅靠继承的 truncate 撑着）。
62. 手机端核心导航路径（从详情返回列表）押在死类 `uf-only-mobile` 上——无样式的 back 按钮裸奔。
63. `client.ts:118-124` 那段"移除死代码"注释记录了曾把必然失败的 Sec-WebSocket-Protocol 握手发布到主干的黑历史——git blame 即忏悔录。
64. `auth.ts:96` token 过期判断信任本机时钟——时钟不准的用户陷入无限 refresh 循环。
65. `Dialog.tsx:9` 注释"MD1 风格"——MD1 已在 commit `5c243a4` 被宣布死亡，注释是考古现场；三份自相矛盾的视觉宣言同时活在仓库。
66. `ui/platform/*` 四布局 + index + types + docs/platform-ui.md：0 调用方（见罪⑪）。
67. `tokens.css` 头注释是写给评审的辩护词——"主色 #2563eb（白字 5.2:1）"标注得一丝不苟，然后 `.uf-badge` 用 4.0:1 的搭配、`.uf-btn:disabled` 2.3:1。纪律只存在于注释里。
68. `msg.ts:59` appendLocal 与 applyNew 各复制一份 `[...list, message].sort(by sentAt)`——重复实现（另见罪⑱的 seq 问题）。
69. `Composer.tsx:69` 失败时伪造 ACK 报文 `applyAck({ clientMsgId, msgId: 0, seq: 0, status: 1 })` 驱动 store——用假报文 hack 真状态机。
70. `Composer.tsx:64-77,84-87` mention 链路命名系统性谎言：参数叫 name 传的是 userId 字符串，叫 userId 的参数被 `void userId;` 处死；提取正则 `/@(\d{1,20})/g` 只认数字 ID。
71. `Composer.tsx:100-108` 每敲一字调 sendTyping(true)，节流塞在 bridge 层，职责错位且永不发 false。
72. `MessageList.tsx:99` render 内 O(n²) `messages.find`，无虚拟化，200 条起步即卡顿路径，无分页加载。
73. `ChatPage.tsx:29` historyLoaded 的 useRef(Set) 卸载即蒸发（另见罪⑰）。
74. `ChatPage.tsx:55` eslint-disable 压制依赖告警替错误作保（另见罪⑯）。
75. `ui.css .uf-overlay` 无过渡；`.uf-dialog` 无 exit 动画（另见绞刑架 11）。
76. `layout.css` data-pane 的 display:none 切换让手机端每次进出会话都重建 MessageList——与罪⑰的重复全量拉取叠加。
77. `env.ts` 注释宣称"严格对齐 docs/client-contract.md §1"——env 是全库少数写对的文件，反衬其余文件的"对齐"都是口头对齐。
78. `tailwind.config.ts` `darkMode: ['selector', '[data-theme="dark"]']` + tokens.css 的 data-theme 体系——Tailwind dark: 前缀能工作，但全库 `dark:` 类使用数：0。配置了没人用的暗色模式开关。
79. `tailwind.css` `.uf-safe-area`/`.uf-safe-bottom` 工具类：全库使用数 0——safe-area 处理实际散落在 layout.css/features.css 的手写 env() 里，工具类是摆设。
80. git log 十连 fix（`4ab802e`→`99575ac` "audit round 2/4"、"6-audit convergence"）——四次审计收敛之后，前端仍留着三个死类、十个死接口、一套幽灵 token。**审计收敛的是后端，前端是审计的化外之地。**

---

