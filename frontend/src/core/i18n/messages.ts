/**
 * 用户可见文案：只提供中文与英文两种语言。
 * 技术代码、服务端原始 reason、HTTP status 等只允许写入 debug/log，
 * 不得通过 t() 展示给用户。
 */
import { useSyncExternalStore } from 'react';

export type Lang = 'zh' | 'en';

/** 语言变化订阅（供 useLang 触发重渲染，避免整页 reload）。 */
const langListeners = new Set<() => void>();

function syncDocumentLang(): void {
  try {
    document.documentElement.lang = currentLang === 'zh' ? 'zh-CN' : 'en';
  } catch {
    /* SSR/测试环境无 document */
  }
}

export function setLang(lang: Lang): void {
  if (currentLang === lang) return;
  currentLang = lang;
  syncDocumentLang();
  try {
    localStorage.setItem('ufot.lang', lang);
  } catch {
    // localStorage 被禁用时静默降级，不影响功能。
  }
  langListeners.forEach((fn) => fn());
}

/** 订阅当前语言；语言切换时组件自动重渲染，无需 location.reload。 */
export function useLang(): Lang {
  return useSyncExternalStore(
    (onStoreChange) => {
      langListeners.add(onStoreChange);
      return () => langListeners.delete(onStoreChange);
    },
    () => currentLang,
  );
}

export const MESSAGES = {
  'app.skipToMain': { zh: '跳到主要内容', en: 'Skip to main content' },
  'landing.enter': { zh: '进入 UFOT', en: 'Enter UFOT' },
  'app.emptyConversations': { zh: '选择一个会话', en: 'Select a conversation' },
  'app.emptyConversationsHint': { zh: '从左侧会话列表进入，或粘贴会话 ID。', en: 'Choose from the list on the left, or paste a conversation ID.' },
  'app.rootMissing': { zh: '缺少 #root 容器', en: 'Missing #root container' },
  'chat.layoutList': { zh: '会话列表', en: 'Conversation list' },
  'chat.layoutDetail': { zh: '会话内容', en: 'Conversation' },
  'chat.today': { zh: '今天', en: 'Today' },
  'chat.yesterday': { zh: '昨天', en: 'Yesterday' },
  'chat.confirmLogout': { zh: '退出后需要重新登录。确定退出吗？', en: 'You will need to sign in again. Log out?' },
  'auth.guestAccount': { zh: '游客登录', en: 'Guest account' },
  'auth.registeredAccount': { zh: '已注册账号', en: 'Registered account' },
  'settings.noNickname': { zh: '未设置昵称', en: 'No nickname set' },
  'settings.sessionId': { zh: '登录编号：{id}', en: 'Session ID: {id}' },
  'settings.saveNickname': { zh: '保存昵称', en: 'Save nickname' },
  'settings.changePassword': { zh: '修改密码', en: 'Change password' },
  'settings.currentPasswordLabel': { zh: '当前密码', en: 'Current password' },
  'settings.currentPasswordHint': { zh: '已设置过密码时必填；首次设置可留空', en: 'Required if you already have a password; leave empty for first-time setup' },
  'settings.currentPasswordRequired': { zh: '请填写当前密码', en: 'Enter your current password' },
  'debug.refresh': { zh: '刷新', en: 'Refresh' },
  'debug.clear': { zh: '清空', en: 'Clear' },
  'common.cancel': { zh: '取消', en: 'Cancel' },
  'common.save': { zh: '保存', en: 'Save' },
  'common.close': { zh: '关闭', en: 'Close' },
  'common.send': { zh: '发送', en: 'Send' },
  'common.refresh': { zh: '刷新', en: 'Refresh' },
  'common.clear': { zh: '清空', en: 'Clear' },
  'common.enable': { zh: '开启', en: 'Enable' },
  'common.join': { zh: '加入', en: 'Join' },
  'common.imagePlaceholder': { zh: '[图片]', en: '[Image]' },
  'common.confirm': { zh: '确定', en: 'Confirm' },
  'common.delete': { zh: '删除', en: 'Delete' },
  'common.confirmTitle': { zh: '请确认', en: 'Please confirm' },

  'nav.chats': { zh: '会话', en: 'Chats' },
  'nav.me': { zh: '我的', en: 'Me' },
  'nav.mainNavigation': { zh: '主导航', en: 'Main navigation' },

  'conn.connected': { zh: '已连接', en: 'Connected' },
  'conn.connecting': { zh: '连接中', en: 'Connecting' },
  'conn.reconnecting': { zh: '重连中', en: 'Reconnecting' },
  'conn.failed': { zh: '连接失败', en: 'Connection failed' },
  'conn.disconnected': { zh: '未连接', en: 'Not connected' },
  'conn.banner.reconnecting': { zh: '连接已中断，正在重连…', en: 'Connection lost. Reconnecting…' },
  'conn.banner.failed': { zh: '连接失败', en: 'Connection failed' },
  'conn.banner.closed': { zh: '连接已断开', en: 'Disconnected' },
  'conn.retry': { zh: '重试', en: 'Retry' },
  'notice.maintenance': { zh: '系统维护', en: 'Scheduled maintenance' },
  'conn.statusLabel': { zh: '连接状态：{label}', en: 'Connection status: {label}' },
  'conn.statusTitle': { zh: '连接状态', en: 'Connection status' },
  'conn.connectedLatency': { zh: '已连接（延迟 {n} 毫秒）', en: 'Connected (latency {n} ms)' },
  'conn.latencyMs': { zh: '{n} 毫秒', en: '{n} ms' },

  'auth.emailLabel': { zh: '邮箱', en: 'Email' },
  'auth.emailPlaceholder': { zh: 'you@example.com', en: 'you@example.com' },
  'auth.emailInvalid': { zh: '邮箱格式不正确', en: 'Invalid email format' },
  'auth.usernameLabel': { zh: '用户名', en: 'Username' },
  'auth.usernamePlaceholder': { zh: '用户名', en: 'Username' },
  'auth.usernameRequired': { zh: '用户名不能为空', en: 'Username is required' },
  'auth.passwordLabel': { zh: '密码', en: 'Password' },
  'auth.passwordRequired': { zh: '密码不能为空', en: 'Password is required' },
  'auth.passwordHint': { zh: '至少 10 个字符', en: 'At least 10 characters' },
  'auth.showPassword': { zh: '显示密码', en: 'Show password' },
  'auth.hidePassword': { zh: '隐藏密码', en: 'Hide password' },
  'auth.checkEmail': { zh: '请点击邮箱中的登录链接以完成登录。', en: 'Please click the sign-in link in your email to continue.' },
  'auth.passwordSetFailed': { zh: '登录成功，但密码设置失败，请稍后在「我的」中重试。', en: 'Signed in, but password setup failed. Please retry later in "Me".' },
  'auth.signIn': { zh: '登录', en: 'Sign in' },
  'auth.tabLogin': { zh: '登录', en: 'Sign in' },
  'auth.tabRegister': { zh: '注册', en: 'Sign up' },
  'auth.signUp': { zh: '注册并登录', en: 'Create account' },
  'auth.toLogin': { zh: '已有账号？去登录', en: 'Already have an account? Sign in' },
  'auth.usernameRule': { zh: '3–32 位，小写字母、数字或 . _ -', en: '3–32 chars: a–z, 0–9, . _ -' },
  'auth.usernameInvalid': { zh: '用户名需为 3–32 位小写字母、数字或 . _ -', en: 'Username must be 3–32 chars: a–z, 0–9, . _ -' },
  'auth.passwordMin': { zh: '密码至少 10 个字符', en: 'Password must be at least 10 characters' },
  'auth.registerFailed': { zh: '注册失败，请稍后重试。', en: 'Sign-up failed. Please try again.' },
  'auth.methodsFailed': { zh: '无法获取登录方式', en: 'Unable to load sign-in methods' },
  'auth.loginFailed': { zh: '登录失败，请检查输入后重试。', en: 'Sign-in failed. Please check your input and try again.' },
  'auth.emailTaken': { zh: '该邮箱已被注册，请直接登录或更换邮箱。', en: 'This email is already registered. Sign in or use another email.' },
  'auth.usernameTaken': { zh: '该用户名已被占用，请更换。', en: 'This username is taken. Please choose another.' },
  'auth.passwordUpdated': { zh: '密码已更新。', en: 'Password updated.' },
  'auth.passwordChangeFailed': { zh: '修改密码失败', en: 'Failed to update password' },

  'login.trust': { zh: '连接全程 TLS 加密，密码以 Argon2id 存储', en: 'TLS-encrypted in transit. Passwords stored as Argon2id.' },
  'login.legalPrefix': { zh: '继续即表示你同意', en: 'By continuing you agree to the' },
  'login.termsLink': { zh: '服务条款', en: 'Terms of Service' },
  'login.privacyLink': { zh: '隐私政策', en: 'Privacy Policy' },

  'legal.termsTitle': { zh: '服务条款', en: 'Terms of Service' },
  'legal.privacyTitle': { zh: '隐私政策', en: 'Privacy Policy' },
  'legal.terms1': { zh: 'UFOT 是自助部署的即时通讯服务，部署该实例的一方（下称“服务方”）对本实例的可用性、数据与安全负责。', en: 'UFOT is a self-hosted messaging service. The party that deploys the instance (the “operator”) is responsible for that instance\'s availability, data and security.' },
  'legal.terms2': { zh: '账号需以邮箱 + 用户名 + 密码创建，密码不少于 10 位。密码仅以 Argon2id 单向哈希存储，服务方与系统均不可读取明文。', en: 'Accounts require an email, username and a password of at least 10 characters. Passwords are stored only as one-way Argon2id hashes; nobody can read the plaintext.' },
  'legal.terms3': { zh: '消息与文件存储在服务方部署的服务器上。用户对所发布内容负责，不得发布违反法律法规的内容。', en: 'Messages and files are stored on the operator\'s server. You are responsible for what you send and must not publish content that violates applicable law.' },
  'legal.privacy1': { zh: '仅收集最低必要信息：邮箱、用户名与设备标识（本地随机生成，非硬件指纹）。', en: 'We collect only the minimum: email, username, and a device identifier (random, generated locally — not a hardware fingerprint).' },
  'legal.privacy2': { zh: '邮箱与用户名在数据库中按密码学哈希（HMAC）存储，明文不落盘；登录记录与频控计数按策略定期清理。', en: 'Emails and usernames are stored as HMAC digests, never in plaintext; login records and rate-limit counters are pruned on schedule.' },
  'legal.privacy3': { zh: '浏览器与服务器之间全程 TLS；WebSocket 走 wss 加密通道。', en: 'All browser-to-server traffic uses TLS; the WebSocket channel is encrypted (wss).' },
  'legal.privacy4': { zh: '本服务不含广告跟踪，不采集设备指纹，不出售个人信息。', en: 'No ad tracking, no device fingerprinting, no sale of personal data.' },

  'chat.other': { zh: '其他', en: 'Other' },
  'chat.refreshing': { zh: '正在刷新…', en: 'Refreshing…' },
  'chat.typing': { zh: '正在输入…', en: 'Typing…' },
  'chat.listTitle': { zh: '会话', en: 'Chats' },
  'chat.refreshAria': { zh: '刷新会话', en: 'Refresh conversations' },
  'chat.searchPlaceholder': { zh: '搜索会话名称或最近消息', en: 'Search conversation names or recent messages' },
  'chat.searchScopeHint': { zh: '仅搜索会话名称与最近一条消息；历史内容请用会话内搜索。', en: 'Only names and the latest message are searched here; use in-chat search for full history.' },
  'chat.clearSearch': { zh: '清除搜索', en: 'Clear search' },
  'chat.searchEmpty': { zh: '没有匹配「{query}」的会话', en: 'No conversations match "{query}"' },
  'chat.emptyTitle': { zh: '开始你的第一段对话', en: 'Start your first conversation' },
  'chat.emptyDescription': { zh: '新建一段对话开始；已是成员时可输入会话 ID 打开。', en: 'Start a new conversation; if you are already a member, open it by its ID.' },
  'chat.emptyAction': { zh: '打开已有会话 ID', en: 'Open a chat by ID' },
  'chat.manualIdPlaceholder': { zh: '粘贴会话 ID', en: 'Paste a conversation ID' },
  'chat.listFailed': { zh: '会话列表暂时打不开，请稍后重试', en: 'The conversation list is unavailable right now. Please try again later.' },
  'chat.fallbackTitle': { zh: '会话 {convId}', en: 'Conversation {convId}' },
  'chat.fallbackTitlePlain': { zh: '会话', en: 'Conversation' },
  'chat.notFoundTitle': { zh: '会话不存在', en: 'Conversation not found' },
  'chat.notFoundDescription': { zh: '该会话不存在或你还不是成员（需先被邀请/加入），请从会话列表选择或新建会话。', en: 'This conversation does not exist or you are not a member yet. Pick one from the list or start a new chat.' },
  'chat.backToList': { zh: '返回会话列表', en: 'Back to conversation list' },
  'chat.memberCount': { zh: '{n} 名成员', en: '{n} members' },
  'chat.infoAria': { zh: '会话信息', en: 'Conversation info' },
  'chat.infoTitle': { zh: '会话信息', en: 'Conversation info' },
  'chat.infoId': { zh: 'ID：{convId}', en: 'ID: {convId}' },
  'chat.pin': { zh: '置顶', en: 'Pin' },
  'chat.unpin': { zh: '取消置顶', en: 'Unpin' },
  'chat.pinned': { zh: '已置顶', en: 'Pinned' },
  'chat.unpinned': { zh: '已取消置顶', en: 'Unpinned' },
  'chat.mute': { zh: '静音', en: 'Mute' },
  'chat.unmute': { zh: '取消静音', en: 'Unmute' },
  'chat.muted': { zh: '已静音', en: 'Muted' },
  'chat.unmuted': { zh: '已取消静音', en: 'Unmuted' },
  'chat.membersLabel': { zh: '成员（{n}）', en: 'Members ({n})' },
  'chat.memberRow': { zh: '成员 {userId}', en: 'Member {userId}' },
  'chat.roleOwner': { zh: '群主', en: 'Owner' },
  'chat.roleMember': { zh: '成员', en: 'Member' },

  'msg.editTitle': { zh: '编辑消息', en: 'Edit message' },
  'msg.contentAria': { zh: '消息内容', en: 'Message content' },
  'msg.forwardTitle': { zh: '转发到', en: 'Forward to' },
  'msg.forward': { zh: '转发', en: 'Forward' },
  'msg.recalling': { zh: '正在撤回', en: 'Recalling…' },
  'msg.recallConfirm': { zh: '撤回后所有人都会看到「消息已撤回」。确定撤回吗？', en: 'After recall, everyone will see "Message recalled". Recall this message?' },
  'msg.deleted': { zh: '已删除', en: 'Deleted' },
  'msg.deleteConfirm': { zh: '删除后这条消息将不再显示。确定删除吗？', en: 'This message will no longer be shown. Delete it?' },
  'msg.forwardNoTarget': { zh: '暂时没有其他会话可以转发', en: 'No other conversation available to forward to' },
  'msg.forwarded': { zh: '已转发到「{title}」', en: 'Forwarded to "{title}"' },
  'msg.jumpToLatest': { zh: '回到最新', en: 'Jump to latest' },
  'msg.empty': { zh: '还没有消息，说点什么吧。', en: 'No messages yet. Say something.' },
  'msg.syncFailed': { zh: '消息同步失败', en: 'Could not sync messages' },
  'msg.loadEarlier': { zh: '加载更早的消息', en: 'Load earlier messages' },
  'msg.syncing': { zh: '正在同步消息…', en: 'Syncing messages…' },
  'msg.jumpToReplied': { zh: '跳到原消息', en: 'Jump to the replied message' },
  'msg.tombstone': { zh: '消息已撤回', en: 'Message recalled' },
  'msg.action.reply': { zh: '回复', en: 'Reply' },
  'msg.action.edit': { zh: '编辑', en: 'Edit' },
  'msg.action.forward': { zh: '转发', en: 'Forward' },
  'msg.action.delete': { zh: '删除', en: 'Delete' },
  'msg.action.recall': { zh: '撤回', en: 'Recall' },
  'msg.retryHint': { zh: '发送失败，点此重试', en: 'Failed to send. Tap to retry.' },
  'msg.cancelReply': { zh: '取消回复', en: 'Cancel reply' },
  'msg.newIncoming': { zh: '新消息：{text}', en: 'New message: {text}' },

  'composer.inputPlaceholder': { zh: '输入消息', en: 'Type a message' },
  'composer.inputAria': { zh: '消息输入框', en: 'Message input' },
  'composer.attach': { zh: '添加图片或文件', en: 'Add image or file' },
  'composer.uploadingWait': { zh: '附件上传中，请稍候再发送', en: 'Attachments are uploading — please wait before sending' },
  'composer.sendFailed': { zh: '消息没有发出去，请检查网络后重试', en: 'The message was not sent. Check your connection and try again.' },
  'composer.offline': { zh: '当前未连接，消息暂时无法发送', en: 'You are offline. Messages cannot be sent right now.' },
  'composer.uploadFailed': { zh: '文件没有传上去，请重试', en: 'The file failed to upload. Please try again.' },
  'media.unsupportedType': { zh: '不支持的文件类型（.{ext}）。仅支持 {list}。', en: 'Unsupported file type (.{ext}). Supported: {list}.' },
  'media.tooLarge': { zh: '文件超过上限（{n}MB）。', en: 'File exceeds the size limit ({n}MB).' },

  'settings.title': { zh: '我的', en: 'Me' },
  'settings.langLabel': { zh: '语言', en: 'Language' },
  'settings.themeLabel': { zh: '主题', en: 'Theme' },
  'settings.copyUserId': { zh: '复制用户 ID', en: 'Copy user ID' },
  'settings.userIdCopied': { zh: '已复制用户 ID', en: 'User ID copied' },
  'settings.userIdLabel': { zh: '用户 ID', en: 'User ID' },
  'auth.forgotEmail': { zh: '忘记密码？用邮箱登录', en: 'Forgot password? Sign in with email' },
  'auth.emailLinkButton': { zh: '发送登录链接', en: 'Send sign-in link' },
  'auth.emailLinkResend': { zh: '重新发送链接', en: 'Resend link' },
  'auth.emailLinkSent': { zh: '登录链接已发送到 {email}，请查收并点击链接；本页会自动完成登录。', en: 'A sign-in link was sent to {email}. Open it from your inbox; this page signs you in automatically.' },
  'auth.emailLinkFailed': { zh: '发送登录链接失败，请稍后重试', en: 'Could not send the sign-in link. Please try again.' },
  'auth.emailLinkWaiting': { zh: '等待你点击邮件中的链接…', en: 'Waiting for you to open the link in your email…' },
  'auth.backToPassword': { zh: '返回密码登录', en: 'Back to password sign-in' },
  'auth.guestSignIn': { zh: '以游客身份继续', en: 'Continue as guest' },
  'auth.guestFailed': { zh: '游客登录失败，请稍后重试', en: 'Guest sign-in failed. Please try again.' },
  'auth.noMethodAvailable': { zh: '管理员尚未开放任何登录方式，请联系站点管理员。', en: 'No sign-in method is enabled yet. Please contact the site administrator.' },
  'auth.methodDisabled': { zh: '该登录方式未开放，请使用其他方式。', en: 'That sign-in method is disabled. Please use another one.' },
  'auth.accountLocked': { zh: '密码错误次数过多，账号已暂时锁定。请先等待解锁时间后再试，继续尝试会延长锁定。', en: 'Too many failed attempts. Your account is temporarily locked — wait before trying again; retrying extends the lockout.' },
  'auth.currentPasswordRequired': { zh: '修改密码前请先填写当前密码。', en: 'Enter your current password to change it.' },
  'auth.currentPasswordInvalid': { zh: '当前密码不正确。', en: 'Current password is incorrect.' },
  'auth.guestRateLimit': { zh: '创建游客账号过于频繁，请稍后再试。', en: 'Too many guest accounts from this network. Try again later.' },
  'auth.registerRateLimit': { zh: '注册过于频繁，请稍后再试。', en: 'Too many sign-ups from this network. Try again later.' },
  'common.back': { zh: '返回', en: 'Back' },
  'common.retry': { zh: '重试', en: 'Retry' },
  'settings.card.account': { zh: '账号', en: 'Account' },
  'settings.card.nickname': { zh: '昵称', en: 'Nickname' },
  'settings.card.security': { zh: '安全', en: 'Security' },
  'settings.sessionIdLabel': { zh: '登录编号', en: 'Session ID' },
  'settings.card.appearance': { zh: '外观', en: 'Appearance' },
  'settings.card.notifications': { zh: '通知', en: 'Notifications' },
  'settings.card.install': { zh: '安装应用', en: 'Install app' },
  'settings.installHint': { zh: '安装到主屏幕，像原生应用一样打开。', en: 'Install to your home screen and open it like a native app.' },
  'settings.installButton': { zh: '安装 UFOT', en: 'Install UFOT' },
  'settings.installed': { zh: '已在本机安装', en: 'Installed on this device' },
  'settings.installManualHint': { zh: '在浏览器菜单中选「安装应用」或「添加到主屏幕」。', en: 'Use the browser menu to choose “Install app” or “Add to Home screen”.' },
  'settings.installIosHint': { zh: '点击浏览器菜单/分享按钮，选择「添加到主屏幕」（如当前浏览器不支持，请用 Safari 打开本页）。', en: 'Open the browser menu/Share and choose “Add to Home Screen” (if unsupported here, open this page in Safari).' },
  'settings.card.connection': { zh: '连接', en: 'Connection' },
  'settings.displayNameLabel': { zh: '显示昵称', en: 'Display name' },
  'settings.displayNameHint': { zh: '最多 32 个字符，保存后对方可见', en: 'Up to 32 characters, visible to others after saving' },
  'settings.newPasswordLabel': { zh: '新密码', en: 'New password' },
  'settings.newPasswordHint': { zh: '至少 10 个字符', en: 'At least 10 characters' },
  'settings.passwordTooShort': { zh: '密码至少 10 个字符', en: 'Password must be at least 10 characters' },
  'settings.nicknameSaved': { zh: '昵称已保存', en: 'Nickname saved' },
  'settings.saveFailed': { zh: '保存失败，请重试', en: 'Failed to save. Please try again.' },
  'settings.updateFailed': { zh: '修改失败', en: 'Failed to update' },
  'settings.theme.dark': { zh: '暗色', en: 'Dark' },
  'settings.theme.light': { zh: '浅色', en: 'Light' },
  'settings.theme.system': { zh: '跟随系统', en: 'System' },
  'settings.pushLabel': { zh: 'Web Push 通知', en: 'Web Push notifications' },
  'settings.pushDisable': { zh: '关闭推送', en: 'Disable push' },
  'settings.pushDisabled': { zh: '已关闭推送', en: 'Push disabled' },
  'settings.browserNotifyBlockedHint': { zh: '通知已被浏览器屏蔽：请在地址栏站点设置（或系统设置）中允许通知后返回本页。', en: 'Notifications are blocked: allow them in the browser site settings (or system settings), then return to this page.' },
  'settings.pushUnavailable': { zh: '推送暂未开启，请联系管理员配置。', en: 'Push is not enabled yet. Please contact the administrator.' },
  'settings.pushUnsupported': { zh: '当前浏览器不支持 Web Push', en: 'This browser does not support Web Push' },
  'settings.pushEnabled': { zh: '已开启推送通知', en: 'Push notifications enabled' },
  'settings.pushFailed': { zh: '开启推送失败', en: 'Failed to enable push notifications' },
  'settings.pushHelp': { zh: '如无法开启通知，请稍后再试或联系管理员。', en: 'If notifications cannot be enabled, try again later or contact the administrator.' },
  'settings.browserNotify': { zh: '浏览器通知', en: 'Browser notifications' },
  'settings.notifyGranted': { zh: '已允许', en: 'Allowed' },
  'settings.notifyDenied': { zh: '已被浏览器阻止', en: 'Blocked by browser' },
  'settings.notifyDefault': { zh: '未授权', en: 'Not granted' },
  'settings.enableBrowserNotify': { zh: '允许通知', en: 'Allow notifications' },
  'settings.browserNotifyEnabled': { zh: '已开启浏览器通知', en: 'Browser notifications enabled' },
  'settings.browserNotifyDenied': { zh: '未获授权：请在浏览器站点设置中允许通知', en: 'Not granted: allow notifications in your browser site settings' },
  'settings.browserNotifyUnsupported': { zh: '当前浏览器不支持通知', en: 'This browser does not support notifications' },
  'settings.logout': { zh: '退出登录', en: 'Log out' },
  'settings.logoutConfirm': { zh: '退出后需要重新登录。确定退出吗？', en: 'You will need to sign in again after logging out. Log out?' },

  'debug.title': { zh: '调试日志', en: 'Debug log' },
  'debug.summary': { zh: '共 {n} 条。所有 HTTP / WS 请求详情均已写入 IndexedDB（令牌已脱敏）。', en: '{n} entries. All HTTP/WS request details are stored in IndexedDB (tokens redacted).' },
  'debug.loading': { zh: '读取中…', en: 'Loading…' },
  'debug.empty': { zh: '（暂无日志）', en: '(No log entries)' },
  'debug.clearConfirm': { zh: '将删除全部 HTTP/WS 调试日志，不可恢复。确定清空吗？', en: 'All HTTP/WS debug logs will be deleted permanently. Clear them?' },

  'error.requestNotReady': { zh: '连接未就绪', en: 'Connection not ready' },
  'error.requestTimeout': { zh: '请求超时', en: 'Request timed out' },
  'error.sendFailed': { zh: '发送失败', en: 'Failed to send' },
  'error.requestFailed': { zh: '请求失败，请稍后重试。', en: 'The request failed. Please try again later.' },
  'error.operationFailed': { zh: '操作失败，请稍后重试。', en: 'The operation failed. Please try again later.' },
  'error.rateLimited': { zh: '发送过于频繁，请稍后再试', en: 'You are sending too quickly. Please try again shortly.' },
  'error.kickedDefault': { zh: '你已被管理员下线', en: 'You have been signed out by an administrator' },
  'error.401': { zh: '登录状态已过期，请重新登录。', en: 'Your session has expired. Please sign in again.' },
  'error.403': { zh: '你没有执行此操作的权限。', en: 'You do not have permission to perform this action.' },
  'error.404': { zh: '请求的内容不存在或已被删除。', en: 'The requested content does not exist or has been removed.' },
  'error.429': { zh: '操作过于频繁，请稍后再试。', en: 'Too many requests. Please try again later.' },
  'error.4290': { zh: '发送过于频繁，请稍后再试。', en: 'You are sending too quickly. Please try again shortly.' },
  'error.500': { zh: '服务暂时不可用，请稍后再试。', en: 'The service is temporarily unavailable. Please try again later.' },
  'error.boundaryTitle': { zh: '页面出错了', en: 'Something went wrong' },
  'error.boundaryHint': { zh: '页面渲染时发生意外错误，可尝试重新加载。', en: 'An unexpected error occurred while rendering. You can try reloading.' },
  'error.boundaryRetry': { zh: '重试', en: 'Retry' },
  'error.chunkTitle': { zh: '应用已更新', en: 'App updated' },
  'error.chunkHint': { zh: '新版本已发布。刷新页面即可继续使用。', en: 'A new version is available. Reload the page to continue.' },
  'error.reload': { zh: '刷新页面', en: 'Reload page' },
  'nav.bottom': { zh: '底部导航', en: 'Bottom navigation' },
  'msg.actions': { zh: '消息操作', en: 'Message actions' },
  'msg.copy': { zh: '复制', en: 'Copy' },
  'msg.copyWithTime': { zh: '复制（含时间）', en: 'Copy with time' },
  'msg.copied': { zh: '已复制', en: 'Copied' },
  'msg.copiedCount': { zh: '已复制 {n} 条消息', en: 'Copied {n} messages' },
  'msg.copyFailed': { zh: '复制失败，请手动选择文本', en: 'Copy failed. Please select the text manually.' },
  'msg.selectedCount': { zh: '已选 {n} 条', en: '{n} selected' },
  'msg.selection': { zh: '消息多选', en: 'Message selection' },
  'msg.clearSelection': { zh: '取消选择', en: 'Clear selection' },
  'msg.viewImage': { zh: '查看大图', en: 'View image' },
  'msg.closeImage': { zh: '关闭大图', en: 'Close image' },
  'msg.mediaPlaceholder': { zh: '[媒体]', en: '[media]' },
  'msg.you': { zh: '我', en: 'Me' },
  'msg.senderN': { zh: '用户 {id}', en: 'User {id}' },
  'msg.newMessages': { zh: '{n} 条新消息', en: '{n} new messages' },
  'ws.httpsPlainWarning': { zh: '当前页面是 HTTPS，但 VITE_WS_URL 是明文 ws://，浏览器会拦截 WebSocket。请把 VITE_WS_URL 改为 wss://。', en: 'This page is HTTPS but VITE_WS_URL is plain ws://; the browser will block the WebSocket. Change VITE_WS_URL to wss://.' },
  'ws.httpSecureWarning': { zh: '当前页面是 HTTP，但 VITE_WS_URL 是 wss://，多数浏览器会拒绝。请把 VITE_WS_URL 改为 ws://。', en: 'This page is HTTP but VITE_WS_URL is wss://; most browsers will reject it. Change VITE_WS_URL to ws://.' },
  'ws.rateLimitCooldown': { zh: '服务端限流冷却中', en: 'Server rate-limit cooldown' },
  'ws.constructFailed': { zh: 'WebSocket 构造失败', en: 'Failed to construct WebSocket' },
  'ws.frameTooLarge': { zh: '帧超过 64KB 上限，已拦截', en: 'Frame exceeds the 64KB limit and was dropped' },
  'http.networkFailed': { zh: '网络请求失败', en: 'Network request failed' },
  'error.NETWORK_ERROR': { zh: '网络连接失败，请检查网络后重试。', en: 'Network connection failed. Please check your connection and try again.' },
  'error.REQUEST_TIMEOUT': { zh: '请求超时，请稍后重试。', en: 'The request timed out. Please try again later.' },
  'error.UNKNOWN_ERROR': { zh: '发生未知错误，请稍后重试。', en: 'An unknown error occurred. Please try again later.' },
  'error.sendForbidden403': { zh: '你不是该会话成员，无法发送消息', en: 'You are not a member of this conversation and cannot send messages' },
  'chat.newChat': { zh: '新会话', en: 'New chat' },
  'chat.newChatTitle': { zh: '新建会话', en: 'New conversation' },
  'chat.newChatType': { zh: '会话类型', en: 'Conversation type' },
  'chat.typeDirect': { zh: '单聊', en: 'Direct' },
  'chat.typeGroup': { zh: '群聊', en: 'Group' },
  'chat.targetUser': { zh: '对方用户 ID', en: 'Recipient user ID' },
  'chat.targetUserPlaceholder': { zh: '用户 ID', en: 'User ID' },
  'chat.groupTitle': { zh: '群聊名称', en: 'Group name' },
  'chat.groupTitlePlaceholder': { zh: '群聊名称', en: 'Group name' },
  'chat.groupMembers': { zh: '成员用户 ID', en: 'Member user IDs' },
  'chat.groupMembersPlaceholder': { zh: '例如 12, 34', en: 'e.g. 12, 34' },
  'chat.create': { zh: '创建', en: 'Create' },
  'chat.createInvalidTarget': { zh: '请输入有效的用户 ID', en: 'Enter a valid user ID' },
  'chat.createInvalidGroup': { zh: '请填写群聊名称和至少一个成员 ID', en: 'Enter a group name and at least one member ID' },
  'chat.createFailed': { zh: '创建会话失败，请稍后重试', en: 'Could not create the conversation. Please try again.' },
  'chat.menu': { zh: '会话操作', en: 'Conversation options' },
  'chat.more': { zh: '更多', en: 'More' },
  'chat.copyId': { zh: '复制会话 ID', en: 'Copy conversation ID' },
  'chat.idCopied': { zh: '已复制会话 ID', en: 'Conversation ID copied' },
  'chat.openNewWindow': { zh: '在新窗口打开', en: 'Open in new window' },
  'chat.collapseSidebar': { zh: '收起侧边栏', en: 'Collapse sidebar' },
  'chat.expandSidebar': { zh: '展开侧边栏', en: 'Expand sidebar' },
  'chat.openSidebar': { zh: '打开会话列表', en: 'Open conversations' },
  'chat.homeTitle': { zh: '开始一段对话', en: 'Start a conversation' },
  'chat.homeSubtitle': { zh: '选一个最近的会话，或新建一段对话。', en: 'Pick up where you left off, or start something new.' },
  'chat.homePlaceholder': { zh: '粘贴会话 ID 开始', en: 'Paste a conversation ID to start' },
  'chat.homeRecent': { zh: '最近会话', en: 'Recent conversations' },
  'chat.joinById': { zh: '打开已有会话（ID）', en: 'Open an existing chat (ID)' },
  'chat.joinByIdPlaceholder': { zh: '会话 ID', en: 'Conversation ID' },
  'chat.joinByIdGo': { zh: '加入', en: 'Join' },
  'chat.draftPrefix': { zh: '草稿：', en: 'Draft: ' },
  'chat.noMessages': { zh: '暂无消息', en: 'No messages yet' },
  'chat.noConversations': { zh: '还没有会话', en: 'No conversations yet' },
  'chat.startNew': { zh: '新建会话', en: 'New conversation' },
  'chat.directHint': { zh: '对方的用户 ID 可在「我的」页查看。', en: 'The other person can find their user ID on the Me page.' },
  'chat.searchMessages': { zh: '搜索消息', en: 'Search messages' },
  'chat.searchMessagesPlaceholder': { zh: '搜索当前会话消息', en: 'Search messages in this conversation' },
  'chat.searchGo': { zh: '搜索', en: 'Search' },
  'chat.closeSearch': { zh: '关闭搜索', en: 'Close search' },
  'chat.searchNoMessages': { zh: '没有匹配的消息', en: 'No matching messages' },
  'msg.replyUnavailable': { zh: '原消息已不在当前范围', en: 'Original message is out of range' },
  'msg.jumpNotLoaded': { zh: '该消息尚未加载，请加载更早的消息', en: 'That message is not loaded yet — load earlier messages' },
  'msg.retryMedia': { zh: '重新加载图片', en: 'Reload image' },
  'msg.uploadingHint': { zh: '附件上传中…', en: 'Uploading attachments…' },
  'chat.forwardSearchPlaceholder': { zh: '搜索要转发到的会话', en: 'Search conversations to forward to' },
  'chat.searchHitNotLoaded': { zh: '该消息较早，暂未加载到当前窗口', en: 'That message is older than the loaded window' },
  'chat.pinnedMessages': { zh: '置顶消息', en: 'Pinned messages' },
  'chat.pinnedMsgId': { zh: '消息 #{id}', en: 'Message #{id}' },
  'chat.pinMessage': { zh: '置顶消息', en: 'Pin message' },
  'chat.unpinMessage': { zh: '取消置顶', en: 'Unpin message' },
  'chat.messagePinned': { zh: '已置顶消息', en: 'Message pinned' },
  'chat.messageUnpinned': { zh: '已取消置顶', en: 'Message unpinned' },
  'chat.muteMember': { zh: '禁言成员', en: 'Mute member' },
  'chat.unmuteMember': { zh: '解除禁言', en: 'Unmute member' },
  'chat.muteMemberDone': { zh: '已禁言该成员（1 小时）', en: 'Member muted for 1 hour' },
  'chat.unmuteMemberDone': { zh: '已解除禁言', en: 'Member unmuted' },
  'chat.muteMemberFailed': { zh: '禁言失败：需要更高角色', en: 'Could not mute: higher role required' },
  'chat.blockLoadFailed': { zh: '屏蔽状态加载失败', en: 'Could not load block state' },
  'chat.mutedTag': { zh: '禁言中', en: 'Muted' },
  'settings.card.blocked': { zh: '已屏蔽用户', en: 'Blocked users' },
  'settings.blockedEmpty': { zh: '暂无已屏蔽用户', en: 'No blocked users' },
  'settings.blockedLoadFailed': { zh: '已屏蔽用户列表加载失败', en: 'Could not load the blocked users list' },
  'settings.card.about': { zh: '关于', en: 'About' },
  'settings.version': { zh: '前端版本', en: 'Web version' },
  'settings.copyVersion': { zh: '复制版本号', en: 'Copy version' },
  'settings.versionCopied': { zh: '版本号已复制', en: 'Version copied' },
  'settings.blockedHelp': { zh: '被屏蔽的用户无法向你发送消息或新开单聊。', en: 'Blocked users cannot message you or start a new direct chat.' },
  'chat.directSearchHint': { zh: '按显示名搜索；未设显示名的用户，可直接输入数字用户 ID。', en: 'Search by display name, or type a numeric user ID.' },
  'chat.searchUsersPlaceholder': { zh: '搜索用户显示名', en: 'Search users by display name' },
  'chat.searchUsersAria': { zh: '用户搜索结果', en: 'User search results' },
  'chat.searchNoResult': { zh: '没有找到匹配的用户', en: 'No matching users' },
  'chat.searchFailed': { zh: '搜索失败，请稍后重试', en: 'Search failed. Please try again.' },
  'chat.useUserId': { zh: '使用用户 ID {id}', en: 'Use user ID {id}' },
  'chat.pickUser': { zh: '选择用户', en: 'Choose a user' },
  'chat.pickMembers': { zh: '成员', en: 'Members' },
  'chat.changeUser': { zh: '更换用户', en: 'Change user' },
  'chat.removeMember': { zh: '移除成员', en: 'Remove member' },
  'chat.addMember': { zh: '添加成员', en: 'Add member' },
  'chat.addMemberTitle': { zh: '添加群成员', en: 'Add group members' },
  'chat.addMemberDone': { zh: '已添加成员', en: 'Member added' },
  'chat.addMemberFailed': { zh: '添加成员失败：需要群主或管理员权限', en: 'Could not add the member (owner or admin required)' },
  'chat.removeMemberConfirm': { zh: '将「{name}」移出群聊？', en: 'Remove {name} from the group?' },
  'chat.removeMemberDone': { zh: '已移除成员', en: 'Member removed' },
  'chat.removeMemberFailed': { zh: '移除成员失败：需要群主或管理员权限', en: 'Could not remove the member (owner or admin required)' },
  'chat.roleAdmin': { zh: '管理员', en: 'Admin' },
  'chat.memberId': { zh: 'ID {id}', en: 'ID {id}' },
  'chat.promoteAdmin': { zh: '设为管理员', en: 'Make admin' },
  'chat.demoteAdmin': { zh: '取消管理员', en: 'Remove admin' },
  'chat.promoteDone': { zh: '已设为管理员', en: 'Now an admin' },
  'chat.demoteDone': { zh: '已取消管理员', en: 'Admin removed' },
  'chat.roleChangeFailed': { zh: '角色修改失败：需要群主或管理员权限', en: 'Could not change the role (owner or admin required)' },
  'chat.membersLoading': { zh: '正在加载成员…', en: 'Loading members…' },
  'chat.block': { zh: '屏蔽用户', en: 'Block user' },
  'chat.unblock': { zh: '取消屏蔽', en: 'Unblock user' },
  'chat.blockConfirm': { zh: '屏蔽后对方将无法给你发消息。确定屏蔽吗？', en: 'They will not be able to message you. Block this user?' },
  'chat.blocked': { zh: '已屏蔽该用户', en: 'User blocked' },
  'chat.unblocked': { zh: '已取消屏蔽', en: 'User unblocked' },
  'chat.blockFailed': { zh: '屏蔽设置失败，请稍后重试', en: 'Could not update the block. Please try again.' },
  'msg.expand': { zh: '展开', en: 'Show more' },
  'msg.collapse': { zh: '收起', en: 'Show less' },
  'msg.copyCode': { zh: '复制代码', en: 'Copy code' },
  'msg.showEarlier': { zh: '显示更早的消息（还有 {n} 条）', en: 'Show earlier messages ({n} more)' },
  'msg.download': { zh: '下载', en: 'Download' },
  'msg.downloadFailed': { zh: '下载失败，请重试', en: 'Download failed. Please try again.' },
  'composer.emoji': { zh: '表情', en: 'Emoji' },
  'composer.removeAttachment': { zh: '移除附件', en: 'Remove attachment' },
  'chat.membersAdd': { zh: '添加成员', en: 'Add members' },
  'chat.membersEmpty': { zh: '暂无成员信息', en: 'No member details available' },
  'chat.selectedMembers': { zh: '已选成员（{n}）', en: 'Selected members ({n})' },

} as const;

export type MessageKey = keyof typeof MESSAGES;

let currentLang: Lang = 'zh';

export function getLang(): Lang {
  return currentLang;
}

export function initLang(): void {
  try {
    const saved = localStorage.getItem('ufot.lang');
    if (saved === 'zh' || saved === 'en') {
      currentLang = saved;
      syncDocumentLang();
      return;
    }
    const nav = typeof navigator !== 'undefined' ? navigator.language.toLowerCase() : '';
    currentLang = nav.startsWith('zh') ? 'zh' : 'en';
  } catch {
    currentLang = 'zh';
  }
  syncDocumentLang();
}

/** 取用户可见文案，并替换 {key} 占位符。 */
export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  const entry = MESSAGES[key];
  let text: string = entry[currentLang];
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      text = text.replaceAll(`{${k}}`, String(v));
    }
  }
  return text;
}

/** 技术错误码 → 文案 key（永不返回原始 code/reason）。 */
export function userErrorKey(code: string | number): MessageKey {
  const normalized = String(code);
  const map: Record<string, MessageKey> = {
    '401': 'error.401',
    '403': 'error.403',
    '404': 'error.404',
    '429': 'error.429',
    '4290': 'error.4290',
    '500': 'error.500',
    NETWORK_ERROR: 'error.NETWORK_ERROR',
    REQUEST_TIMEOUT: 'error.REQUEST_TIMEOUT',
    UNKNOWN_ERROR: 'error.UNKNOWN_ERROR',
  };
  return map[normalized] ?? 'error.UNKNOWN_ERROR';
}
