# 二十宗罪（按"用户当场卸载的概率"排序）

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

