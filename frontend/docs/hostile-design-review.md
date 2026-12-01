# UFOT 前端敌意评审报告 · 终极版

> 评审标准（按用户校准）：
> - 宪法层：Apple HIG（apple-design-skill/references/hig/）
> - 细节层：Material Design 3（material-3 skill）
> - 功能/状态完备性：flutter-ui-design skill（states/verification 标准）
> - 代码评审：flutter-code-review skill（residue/lifecycle 规则）
>
> 评审范围：frontend/src/ 全部 44 个文件、styles/ 5 个 CSS、tailwind.config.ts、docs/ 3 篇、git log -30。
> 全程只读。所有批评均带 file:line，可复核，无一编造。

---

## 1. 总评（不留活口版）

**这个前端是一个精心装修的门厅后面藏着毛坯房的样板间：注释层是资深架构师写的，对比度标注是 WCAG 审计员写的，git commit message 是 CTO 写的——唯独用户看到的东西，是一个实习生在周五下午做的。它最大的成就是让"代码质量"和"产品质量"在同一仓库里实现了彻底脱钩：读代码的人会以为这是个明日之星，用产品的人三分钟就会回去用微信网页版。**

一句话定性：**宣称"宪法 HIG、细节 MD3"的项目，shape scale 第一档数字都对不上 MD3 文档（tokens.css:31-34 的 6px > 3px 倒挂 vs MD3 的 4/8/12/16/28 单调递增），这不是风格分歧，是虚假宣传。**

---

## 2. 二十宗罪（按"用户当场卸载的概率"排序）

### 罪① 图片上传全链路通了，然后前端把图片显示为文件名文本

- `media.ts` 整整 100 行：魔数白名单、大小预检、multipart 上传、内容寻址去重、`fetchMediaBlob`（media.ts:88-93，注释还专门写了"跨源部署时必须走 fetch + Authorization"——说明作者**知道** blob URL 是唯一正解）。
- 然后 `MessageList.tsx:110-121`：`<Icon name="image" />` + 文件名 `<span>`。
- 全库 0 次 `createObjectURL`、0 次 `fetchMediaBlob` 调用。
- **上传功能是给硬盘写的，不是给用户写的。** 用户拍了张照发出去，对方收到一行 "photo.jpg"。这不是功能缺失，这是功能欺诈。

### 罪② 搜索框：界面上有，逻辑库里也有，中间那根线没人接

- `conv.ts:193-210` 的 `visible()` 完整实现了 keyword 过滤 + 置顶优先 + 活跃度排序。
- `ConversationList.tsx:27-31` 偏偏自己手搓了一份 `order.map(...).filter(Boolean)`，**跳过了 query**。
- 用户对着一个不产生任何效果的输入框打字，这是 UI 设计里最古老的侮辱形式：假装在听。
- sota-frontend-design rules/04：交互控件必须至少实现 happy path——这个搜索连 happy path 都没有。

### 罪③ 转发弹窗：打开即替你选中第一个会话

- `ChatPage.tsx:152-156`：`setForwardTarget(others[0]?.convId ?? 0)`。
- 加上 `:173` 列表里选中态只有一行底色差异——一个手抖，你的私房话就进了工作群。
- 转发是 IM 里第三高频的不可逆操作，这里的默认值设计等于在枪上装自动扳机。
- 而且 `others[0]` 的顺序来自 `Object.values()` 的插入序——**转发目标取决于 JS 对象键序**，比没有默认值更危险，因为用户以为自己在选。
- HIG alerts.md › destructive actions 与 flutter-ui-design "one primary recovery action" 均禁止不可逆操作的隐式默认值。

### 罪④ 撤回/删除/编辑/转发：四个关键写操作全部盲发

- `bridge.ts:189-207` 四个函数是裸 `sendFrame`。
- 同一文件 `:66-96` 的 `requestWithReply` 有 request_id 配对、8 秒超时、错误归一——**作者写好了解法，然后没有用它**。
- `ChatPage.tsx:76-90` 更妙：发帧后**无条件**本地 `applyTombstone` + toast「已删除」。WS 断线时这一帧进黑洞，用户看到"已删除"，对方还看着原文。
- commit `35b20bb` "fix(ux): no infinite clock" 修了消息发送——同一个坑在其他四个操作里原样保留。这不是疏忽，是选择性失明。

### 罪⑤ 每条自己的消息下面焊死五个 44px 按钮

- `MessageList.tsx:143-149` + `features.css` `.uf-bubble__actions .uf-iconbtn { width: 44px; height: 44px }`。
- 回复、编辑、转发、删除、撤回——五连排，永远可见，永远占布局。发 10 条消息 = 50 个按钮。
- Telegram 的做法是长按 context menu，HIG edit-menus.md / context-menus.md 都是这么规定的。
- 这里的"设计决策"实为"没想过 hover/long-press 怎么做"。

### 罪⑥ 中文输入法回车直接发送半成品拼音

- `Composer.tsx:116-121`：`if (event.key === 'Enter' && !event.shiftKey) submit()`。
- 没有 `event.nativeEvent.isComposing` 判断。
- **一个界面全中文、i18n 以中文为默认语言的 IM，输入中文时按回车选词会把拼音原文发出去。**
- 任何一个中国用户在第一次发消息时就会撞上，然后卸载。修复是一行代码。

### 罪⑦ 「正在输入…」是永动机

- 发送端：`Composer.tsx:105-108` 只在 onChange 发 true；`bridge.ts:165-168` 的 false 分支全库无人调用——死分支。
- 接收端：`msg.ts:197-203` setTyping 无任何超时清除。
- 对方停止输入、锁屏、杀进程、进坟，「正在输入…」都会挂在 `ChatPage.tsx:142` 的副标题上直到宇宙热寂。
- Telegram 用 6 秒超时解决了 2013 年就存在的问题。

### 罪⑧ 登录流程泄露产品精神状态

- `LoginPage.tsx`：登录需要 **email + username + password 三个字段全部必填**（`auth.ts:27-31` 注释自己承认是"后端缺口"的妥协）。
- 用邮箱登录还要再输一遍用户名——全球没有任何主流产品这么做，因为用户根本不知道自己的 username 是什么。
- 加上 git log `1cb367c` "auto fall back to password login when email already registered"——注册/登录边界靠猜。
- 这不是登录页，这是后端 API 形状的 X 光片直接糊在了用户脸上。

### 罪⑨ 三套视觉宪法、三套 type scale、两套字体栈同时生效

- 宪法 A：`tokens.css` 头注释（"无渐变无阴影、圆角 3/6px"）；
- 宪法 B：`tailwind.config.ts`（Roboto 字体栈、2px 卡片圆角、elev1-6 阴影、红黄蓝三原色）；
- 宪法 C：`docs/md1-rewrite-plan.md`（标题"已完成"的 MD1 方案）。
- 字体：`base.css:27` 是 `-apple-system,...`，`tailwind.config.ts` fontFamily 是 `Roboto,...`——登录页 Roboto，登录后 PingFang。
- 字号：tokens.css 六档（含 **13.5px 半像素**）+ tailwind 六档（12/14/16/20/24/34）互不相交。
- HIG design-principles › Consistency 的第一条就是"一个 app 一套语言"。这里一套 app 三套语言，还互相遗嘱继承：每份都宣布前一版死亡，但没人执行遗产分割。

### 罪⑩ Shape 尺度倒挂 + 自造数

- `tokens.css:31-34`：`--r-s:6px, --r-m:6px, --r-l:3px, --r-xl:3px`。small 比 large **大**。
- 这在一个号称讲 token 纪律的文件里，等于字典里 cat 排在 dog 前面还倒着拼。
- MD3 shape scale 是 4/8/12/16/28/full 单调递增（material-3/references/typography-and-shape.md:180-189）——宣称细节符合 MD3，第一档数字都对不上。

### 罪⑪ ui/platform/ 是 600 行从未被 import 的平行宇宙

- `PortraitLayout / LandscapeLayout / TabletLayout / DesktopLayout / index.ts / types.ts` + 一整篇 `docs/platform-ui.md`。
- 真实布局是 `AppShell.tsx` 的 CSS grid。
- 这些死组件还用着 `border-line`、`shadow-lg`、`rounded-t-xl`（PortraitLayout.tsx:17,21）——与宪法 A 的"无 hairline 无阴影"直接冲突。
- **为简历写的架构，让产品买单。** 一个资深工程师 clone 下来第一小时就会浪费在这里。

### 罪⑫ 幽灵 token 链：token 已死，引用还在

- `tailwind.config.ts` boxShadow 引用 `--elev-1/2/4/6`，该变量在 commit `9e700bf` 宣布"阴影仅保留 Dialog"时已从 tokens.css 删除。
- 现在 `elev1` 类编译出**空阴影**。
- commit `1240159` "Apple HIG audit" 声称完成审计——审计没发现自己仓库里的悬空引用。
- flutter-code-review 对此的定义：residue introduced by the change，改了声明、没清引用。

### 罪⑬ 平台断点系统只服务于一个页面

- `tailwind.config.ts:57-60`：`ls/pt/tab/desk` 四个精心设计的 raw media query 断点。
- grep 全库：`ls:` 前缀只在 `LoginPage.tsx:31`（`ls:py-4`）出现一次。**四个断点，一个消费者。**
- 与此同时 `layout.css` 用原生 `@media (max-width: 1023px)` 又写了一遍同样的断点逻辑。
- 同一套响应式策略在 CSS 和 Tailwind config 里各养一份，各活一份。

### 罪⑭ 会话标题通篇是"会话 3"这种数据库直译

- `ChatPage.tsx:53` `conv?.title || \`会话 ${convId}\``、`:173`、`:206`；`ConversationList.tsx:79` 同款。
- 用户看到的不是"张三"，是"会话 42"。私聊不显示对方名字，群聊不显示群名——**IM 的最基本人类化工作（把 ID 翻译成人名）没做**。
- `requestGetUser`（bridge.ts:275）就是为此准备的，调用次数：0。

### 罪⑮ 成员列表是"成员 7、成员 12"

- `ChatPage.tsx:238` `<span>成员 {member.userId}</span>`。
- 同样是没接 `requestGetUser`。群聊里所有人是编号——这不是极简主义，这是没写完。

### 罪⑯ 已读回执只回最后一条

- `ChatPage.tsx:48-55`：进入会话只对 `lastMsgId` 发一次回执，中间 200 条历史消息不回。
- 对方视角：你"已读"了他的第 1 条，却"未读"第 2-200 条——已读水位在数学上就是错的。
- 旁边还有一行 eslint-disable（`:55`）替这个错误作保。

### 罪⑰ 离线补拉是"进页面拉一次"，仅此而已

- `ChatPage.tsx:29` `historyLoaded = useRef(new Set())`——组件卸载即蒸发，手机端列表/详情切换（`layout.css` data-pane 机制强制这么做）**每次切回都全量重拉 200 条**。
- 真正的离线场景——WS 重连后按 lastSeq 增量补拉——不存在。
- `client.ts` 精心实现了指数退避重连（onclose → scheduleReconnect），重连成功后前端没有任何代码去补断线期间的消息。重连了一个寂寞。

### 罪⑱ 乐观消息的 React key 会突变 + 按客户端时钟排序

- `Composer.tsx:63` 本地 id 是负数自增（`msg.ts:49-52`），ACK 后 `msg.ts:88-92` 把 msgId 换成正数——`MessageList.tsx:96` 的 `key={message.msgId}` 随之突变，React 卸载重建该 DOM 节点，发消息的瞬间气泡闪烁重建。
- 同一条消息在 store 里被 `sort((a,b) => a.sentAt - b.sentAt)` 按**客户端时钟**排——多设备/时钟漂移下消息顺序会乱。
- 协议里有 `seq` 这个服务端序（msg.ts 自己都维护了 `lastSeq` 做缺口检测，排序时却不用它）。知道 seq 是真相，却用 sentAt 排序，这是全仓库最典型的"懂了但没用"。

### 罪⑲ 失败重试按钮：引用了一个不存在的 CSS 类

- `MessageList.tsx:154` `className="uf-retry"`——styles/ 目录 grep 零结果。
- 整个 app 里**唯一的发送失败恢复入口**，以浏览器默认样式的裸 `<button>` 呈现。
- flutter-ui-design 要求 failure state 必须有 primary recovery action——这里有一个 recovery action，它自己处于 unstyled failure state。失败处理的递归笑话。

### 罪⑳ 死接口墓园：后端能干的，前端全都不让干

十个正确实现、零调用的死接口：
1. `sendCreateConversation`（bridge.ts:221）
2. `sendMemberOp`（bridge.ts:229）
3. `sendPresence`（bridge.ts:212）
4. `sendReport`（bridge.ts:205）
5. `requestSearchUsers`（bridge.ts:270）
6. `requestGetUser`（bridge.ts:275）
7. `sendTyping(convId, false)`（bridge.ts:165）
8. `conv.visible()`（conv.ts:193）
9. `fetchMediaBlob`（media.ts:88）
10. `sendReceipt` 的 rtype=1 送达分支

**这个仓库的统一模式是：把后端协议理解得明明白白，然后一个 UI 都不给。它是协议文档的最佳读者、产品的最差代理。**

---

## 3. 细节绞刑架（80 条）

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

## 4. 功能坟场（对照 Telegram / WhatsApp / 微信）

### 会话与联系人
- 发起会话：**无任何入口**（只能手输数字 ID，ConversationList.tsx:135-147）。requestSearchUsers 死亡。
- 联系人/通讯录：无。requestGetUser 死亡（罪⑭⑮的直接原因）。
- 会话创建/拉人/踢人/改群名：协议层全有（bridge.ts:221-231），UI 层全无。
- 分享会话 ID（复制按钮）：无——用户连那个数字 ID 都不方便复制。
- 会话搜索：坏（罪②）。
- 消息内搜索：无。
- 置顶/静音：有，但存 localStorage（conv.ts:4 注释明说"服务端没有这个概念"）——**多设备不同步**，换台电脑置顶全飞。

### 消息能力
- 图片显示：无（罪①）。压缩/原图/九宫格/灯箱/保存：全部无从谈起，第一环就死了。
- 视频：accept 白名单不含任何 video 类型（Composer.tsx:95）。
- 文件（任意类型）：同上，20MB 档不可达。
- 语音：无录音、无播放、无波形、无倍速。accept 里的 audio/ogg 是摆设。
- 表情/贴纸/emoji picker/GIF：无。
- @提及：链路命名混乱（绞刑架 70），正文无高亮、无提醒。
- 引用回复：能发能显示，点击不跳转，原消息撤回后成幽灵引用。
- 编辑：无"已编辑"标记，编辑不广播确认。
- 撤回：无时限。
- 多选/批量操作/合并转发：无。
- 草稿：无。
- 未读分隔线（"N 条新消息"）：无。
- 消息定时/秒删/阅后即焚：无（产品名 "Unfettered Freedom Of Thought"，隐私功能为零，讽刺满分）。

### 可靠性 / 同步
- 离线发送队列：无，断线消息逐条手动点裸样式按钮重试。
- 重连补拉：无（罪⑰）。
- 已读回执：只回最后一条（罪⑯）；送达回执 rtype=1 无调用方。
- typing 超时：无（罪⑦）。
- 多设备：无已读/草稿/置顶同步；KICKED 帧有被动处理，无设备管理列表。
- 通知：Web Push 订阅流程存在（SettingsPage.tsx:70-95），但**前台新消息零通知**——无 Notification API、无标题未读数、无 favicon badge、无声音、无全局未读合计。切到别的 tab 就等于失联。
- 拉黑/举报/隐私：sendReport 死亡，无拉黑；muted 只是不显示 badge，不拦任何东西（因为没有东西可拦）。
- 空态/加载态/错误态：首屏白板无 skeleton；错误与空共享一个 EmptyState（绞刑架 52）；唯一失败恢复按钮无样式（罪⑲）。

---

## 5. 如果你是这个项目的下任维护者（验尸报告）

### 第一天你会发现
三套视觉宪法（罪⑨）、死布局层（罪⑪）、幽灵 token（罪⑫）。处理方式：全部删除，不许任何人讨论"以后可能有用"。这个仓库的历史模式（git log 十连 fix）就是每次只改一半——你要反着来：每删一个东西删干净，包括 docs 里的讣告。

### 第一周你要重写的三样

**1. 消息渲染层**（MessageList + media 渲染 + 排序 + key 策略）
- seq 排序替代 sentAt；稳定 key 用 clientMsgId；
- `fetchMediaBlob` + blob URL 图片渲染 + 灯箱；
- Intl.DateTimeFormat 统一日期时间；
- 长按/hover context menu 替换五连按钮；
- `event.nativeEvent.isComposing` 修复。
- 这一个组件集中了 6 宗罪。

**2. 写操作可靠性层**
- `sendMutation/sendEdit/sendForward` 全部迁到 `requestWithReply`；
- 本地乐观状态改为"确认后提交或超时回滚"；
- 补 typing 超时、重连按 lastSeq 补拉、批量已读到当前最大 seq。
- `requestWithReply` 已经存在——你的工作是**接线**，不是发明。

**3. Token 单一真相源**
- 删 tailwind.config.ts 的颜色/字体/阴影/圆角 override；
- shape 按 MD3 scale（4/8/12/16/28/full）、type 按 MD3 15 档或 HIG text styles、surface 按 tonal 单调层级、语义色配 on-* 对；
- LoginPage 迁回 uf-* 类；
- `ui/platform/` 六个文件 + `docs/platform-ui.md` + `docs/md1-rewrite-plan.md` 送进 git rm。
- 做完这三件事，这个仓库第一次做到"注释所说的 = 代码所是的"。

---

## 6. 最后判词

这个项目的注释与实现的距离，恰好等于野心与执行力的距离。

每一层都写着"对齐 HIG / MD3 / 协议契约"：
- tokens.css 的头注释里有精确到 0.01 的对比度数字；
- bridge.ts 的注释准确描述了 930/940 帧的 op 语义与 envelope 配对陷阱；
- client.ts 的注释诚实记录了一次失败的技术尝试。

**每一层的用户视角都是半成品。**

它证明了软件工程里最昂贵的东西不是写不出正确代码——
**是写出了正确代码却不调用它。**

---

*评审方法与证据基线：44 个源文件全量阅读；grep 验证死代码（visible/requestSearchUsers/createObjectURL/fetchMediaBlob/uf-retry/uf-only-mobile/dark:/uf-safe-area 均为 0 调用）；git log -30 用于核实宣称与实际的差距（三次视觉革命 commit：5c243a4 / 9e700bf / 1240159，每次只改一半）。全程未修改任何文件。*
