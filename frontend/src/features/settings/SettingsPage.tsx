/** 我的：资料、改密、外观（语言/主题分段控件）、通知、连接状态、登出。 */

import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '@/ui/primitives/Icon';
import { Button, Field, IconButton, Spinner, Tabs, TextInput } from '@/ui/primitives/controls';
import { useConfirm } from '@/ui/primitives/confirm';
import { useAuthStore } from '@/core/store/auth';
import { useUiStore } from '@/core/store/ui';
import { useProfileStore } from '@/core/store/profiles';
import { useConnStore, requestListBlocks, requestBlock } from '@/core/store/bridge';
import { userLabel } from '@/features/chat/titleUtil';
import { env } from '@/core/config/env';
import { request, userMessage } from '@/core/net/http';
import { requestUpdateProfile } from '@/core/store/bridge';
import { copyText } from '@/features/chat/clipboard';
import { getLang, setLang, t, useLang } from '@/core/i18n/messages';
import type { ThemeMode } from '@/core/store/ui';
import { usePwaStore } from '@/core/pwa/install';

function base64UrlToUint8Array(base64: string): Uint8Array {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const normalized = (base64 + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(normalized);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
  return output;
}

export function SettingsPage() {
  useLang(); // 语言切换时重渲染本页，无需 location.reload
  const auth = useAuthStore();
  const theme = useUiStore((s) => s.theme);
  const setTheme = useUiStore((s) => s.setTheme);
  const pushToast = useUiStore((s) => s.pushToast);
  const confirm = useConfirm();
  const conn = useConnStore();
  const { canInstall, installed, ios, install } = usePwaStore();

  const [displayName, setDisplayName] = useState(auth.session?.profile?.display_name ?? '');
  const [currentPassword, setCurrentPassword] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [profileBusy, setProfileBusy] = useState(false);
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [blockedIds, setBlockedIds] = useState<number[]>([]);
  const [blockedLoading, setBlockedLoading] = useState(false);
  const [blockedError, setBlockedError] = useState(false);
  const [blockedTry, setBlockedTry] = useState(0);
  const [unblockBusy, setUnblockBusy] = useState(0);
  const [notifyPerm, setNotifyPerm] = useState<NotificationPermission | 'unsupported'>(() =>
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported',
  );
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);

  // 451/452：连接就绪后读取黑名单（940 op6），区分加载/失败/空态。
  useEffect(() => {
    if (conn.state !== 'open') return;
    let alive = true;
    setBlockedLoading(true);
    setBlockedError(false);
    requestListBlocks()
      .then((ids) => {
        if (!alive) return;
        setBlockedIds(ids);
        setBlockedLoading(false);
        if (ids.length) useProfileStore.getState().ensure(ids);
      })
      .catch(() => {
        if (!alive) return;
        setBlockedLoading(false);
        setBlockedError(true);
      });
    return () => {
      alive = false;
    };
  }, [conn.state, blockedTry]);

  // 读取已有推送订阅（刷新/重开页面后按钮状态正确，避免重复订阅）。
  const refreshPushState = async () => {
    try {
      if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      setPushSubscribed(Boolean(sub));
    } catch {
      /* 忽略 */
    }
  };

  useEffect(() => {
    void refreshPushState();
  }, []);

  // 从系统/浏览器设置返回后刷新通知权限（不刷新会永远显示旧的 denied/granted）。
  useEffect(() => {
    if (typeof Notification === 'undefined') return;
    const sync = () => {
      setNotifyPerm(Notification.permission);
      void refreshPushState();
    };
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('focus', sync);
    return () => {
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('focus', sync);
    };
  }, []);

  const unblock = async (userId: number) => {
    setUnblockBusy(userId);
    try {
      await requestBlock(userId, false);
      setBlockedIds((prev) => prev.filter((id) => id !== userId));
      pushToast(t('chat.unblocked'), 'info');
    } catch {
      pushToast(t('chat.blockFailed'), 'error');
    } finally {
      setUnblockBusy(0);
    }
  };

  const saveProfile = async () => {
    setProfileBusy(true);
    try {
      const name = displayName.trim();
      await requestUpdateProfile(name);
      auth.updateProfile({ display_name: name });
      const uid = auth.session?.user_id ?? 0;
      if (uid) useProfileStore.getState().remember(uid, name);
      pushToast(t('settings.nicknameSaved'), 'info');
    } catch (error) {
      pushToast(userMessage(error, 'settings.saveFailed'), 'error');
    } finally {
      setProfileBusy(false);
    }
  };

  const changePassword = async () => {
    if (password.length < 10) {
      pushToast(t('settings.passwordTooShort'), 'warn');
      return;
    }
    setPasswordBusy(true);
    try {
      await auth.setPassword(password, currentPassword);
      setCurrentPassword('');
      setPassword('');
      pushToast(t('auth.passwordUpdated'), 'info');
    } catch (error) {
      pushToast(userMessage(error, 'settings.updateFailed'), 'error');
    } finally {
      setPasswordBusy(false);
    }
  };

  const copyUserId = async () => {
    const uid = String(auth.session?.user_id ?? '');
    if (!uid) return;
    const ok = await copyText(uid);
    pushToast(ok ? t('settings.userIdCopied') : t('msg.copyFailed'), ok ? 'info' : 'error');
  };

  const connLabel =
    conn.state === 'open'
      ? t('conn.connected')
      : conn.state === 'connecting'
        ? t('conn.connecting')
        : conn.state === 'reconnecting'
          ? t('conn.reconnecting')
          : conn.state === 'failed'
            ? t('conn.failed')
            : t('conn.disconnected');

  const togglePush = async () => {
    if (pushBusy) return;
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
      pushToast(t('settings.pushUnsupported'), 'warn');
      return;
    }
    setPushBusy(true);
    try {
      await navigator.serviceWorker.register('/sw.js').catch(() => undefined);
      const registration = await navigator.serviceWorker.ready;
      if (pushSubscribed) {
        const sub = await registration.pushManager.getSubscription();
        if (sub) {
          await request('/api/push/unsubscribe', {
            method: 'POST',
            base: env.apiBase,
            body: { subscription: sub.toJSON() },
            timeoutMs: 5000,
          }).catch(() => undefined);
          await sub.unsubscribe();
        }
        setPushSubscribed(false);
        pushToast(t('settings.pushDisabled'), 'info');
        return;
      }
      if (!env.vapidPublicKey) {
        pushToast(t('settings.pushUnavailable'), 'warn');
        return;
      }
      // 推送订阅必须在通知权限 granted 之后；default/denied 时 subscribe 会直接
      // 抛 NotAllowedError（不会自动弹授权框），先走统一授权/指引。
      if (typeof Notification === 'undefined') {
        pushToast(t('settings.browserNotifyUnsupported'), 'warn');
        return;
      }
      if (Notification.permission === 'denied') {
        pushToast(t('settings.browserNotifyBlockedHint'), 'warn');
        return;
      }
      if (Notification.permission !== 'granted') {
        const perm = await Notification.requestPermission();
        setNotifyPerm(perm);
        if (perm !== 'granted') {
          pushToast(t('settings.browserNotifyDenied'), 'warn');
          return;
        }
      }
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: base64UrlToUint8Array(env.vapidPublicKey) as BufferSource,
      });
      await request('/api/push/subscribe', {
        method: 'POST',
        base: env.apiBase,
        body: { subscription: subscription.toJSON() },
      });
      setPushSubscribed(true);
      pushToast(t('settings.pushEnabled'), 'info');
    } catch (error) {
      await refreshPushState();
      pushToast(userMessage(error, 'settings.pushFailed'), 'error');
    } finally {
      setPushBusy(false);
    }
  };

  const requestNotify = async () => {
    if (typeof Notification === 'undefined') {
      pushToast(t('settings.browserNotifyUnsupported'), 'warn');
      return;
    }
    if (Notification.permission === 'denied') {
      // 被拒绝后 requestPermission 不会再弹窗，只给分步指引。
      pushToast(t('settings.browserNotifyBlockedHint'), 'warn');
      return;
    }
    try {
      const result = await Notification.requestPermission();
      setNotifyPerm(result);
      pushToast(
        result === 'granted' ? t('settings.browserNotifyEnabled') : t('settings.browserNotifyDenied'),
        result === 'granted' ? 'info' : 'warn',
      );
    } catch {
      pushToast(t('settings.browserNotifyUnsupported'), 'warn');
    }
  };

  const notifyPermLabel =
    notifyPerm === 'granted'
      ? t('settings.notifyGranted')
      : notifyPerm === 'denied'
        ? t('settings.notifyDenied')
        : notifyPerm === 'unsupported'
          ? t('settings.browserNotifyUnsupported')
          : t('settings.notifyDefault');

  const currentName = auth.session?.profile?.display_name ?? '';

  return (
    <div className="uf-page">
      <header className="uf-topbar">
        <IconButton
          icon="menu"
          label={t('chat.openSidebar')}
          className="uf-only-mobile"
          onClick={() => useUiStore.getState().setSidebarOpen(true)}
        />
        <span className="uf-topbar__title">{t('settings.title')}</span>
      </header>

      <div className="uf-page__body">
        <section className="uf-card uf-profilecard">
          <span className="uf-profilecard__avatar" aria-hidden="true">
            {(currentName || '?').trim().slice(0, 1).toUpperCase()}
          </span>
          <div className="uf-col uf-grow" style={{ minWidth: 0 }}>
            <strong className="uf-profilecard__name truncate">
              {currentName || t('settings.noNickname')}
            </strong>
            <span className="uf-faint">
              {auth.session?.guest ? t('auth.guestAccount') : t('auth.registeredAccount')}
            </span>
          </div>
          {auth.session?.user_id ? (
            <Button small icon="copy" onClick={() => void copyUserId()} aria-label={t('settings.copyUserId')}>
              {t('settings.userIdLabel')} {auth.session.user_id}
            </Button>
          ) : null}
        </section>

        <section className="uf-card">
          <h3 className="uf-card__title">{t('settings.card.account')}</h3>
          <div className="uf-row uf-statrow">
            <Icon name="user" />
            <span className="uf-grow">{t('settings.userIdLabel')}</span>
            <span className="uf-faint">{auth.session?.user_id ?? '—'}</span>
          </div>
          <div className="uf-row uf-statrow">
            <Icon name="lock" />
            <span className="uf-grow">{t('settings.sessionIdLabel')}</span>
            <span className="uf-faint" style={{ userSelect: 'none' }}>
              {auth.session?.session_id ? `…${auth.session.session_id.slice(-8)}` : '—'}
            </span>
          </div>
        </section>

        <section className="uf-card">
          <h3 className="uf-card__title">{t('settings.card.nickname')}</h3>
          <Field label={t('settings.displayNameLabel')} hint={t('settings.displayNameHint')}>
            {(id, describedBy) => (
              <TextInput
                id={id}
                value={displayName}
                maxLength={32}
                aria-describedby={describedBy}
                enterKeyHint="done"
                onChange={(event) => setDisplayName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void saveProfile();
                  }
                }}
              />
            )}
          </Field>
          <Button
            onClick={() => void saveProfile()}
            loading={profileBusy}
            disabled={displayName.trim() === currentName}
            style={{ marginTop: 'var(--sp-3)' }}
          >
            {t('settings.saveNickname')}
          </Button>
        </section>

        <section className="uf-card">
          <h3 className="uf-card__title">{t('settings.card.security')}</h3>
          <Field label={t('settings.currentPasswordLabel')} hint={t('settings.currentPasswordHint')}>
            {(id, describedBy) => (
              <TextInput
                id={id}
                type="password"
                value={currentPassword}
                autoComplete="current-password"
                enterKeyHint="next"
                aria-describedby={describedBy}
                onChange={(event) => setCurrentPassword(event.target.value)}
              />
            )}
          </Field>
          <Field label={t('settings.newPasswordLabel')} hint={t('settings.newPasswordHint')}>
            {(id, describedBy) => (
              <div className="uf-affix">
                <TextInput
                  id={id}
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  autoComplete="new-password"
                  enterKeyHint="done"
                  className="uf-affix__input"
                  aria-describedby={describedBy}
                  onChange={(event) => setPassword(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      void changePassword();
                    }
                  }}
                />
                <IconButton
                  icon={showPassword ? 'eyeOff' : 'eye'}
                  label={showPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                  size="sm"
                  className="uf-affix__btn"
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword((v) => !v)}
                />
              </div>
            )}
          </Field>
          <Button
            onClick={() => void changePassword()}
            loading={passwordBusy}
            style={{ marginTop: 'var(--sp-3)' }}
          >
            {t('settings.changePassword')}
          </Button>
        </section>

        <section className="uf-card">
          <h3 className="uf-card__title">{t('settings.card.appearance')}</h3>
          <div className="uf-settingrow">
            <span className="uf-settingrow__label">{t('settings.langLabel')}</span>
            <Tabs<string>
              value={getLang()}
              onChange={(value) => setLang(value as 'zh' | 'en')}
              ariaLabel={t('settings.langLabel')}
              options={[
                { value: 'zh', label: '中文' },
                { value: 'en', label: 'English' },
              ]}
            />
          </div>
          <div className="uf-settingrow">
            <span className="uf-settingrow__label">{t('settings.themeLabel')}</span>
            <Tabs<ThemeMode>
              value={theme}
              onChange={(value) => setTheme(value)}
              ariaLabel={t('settings.themeLabel')}
              options={[
                { value: 'light', label: t('settings.theme.light') },
                { value: 'dark', label: t('settings.theme.dark') },
                { value: 'system', label: t('settings.theme.system') },
              ]}
            />
          </div>
        </section>

        <section className="uf-card">
          <h3 className="uf-card__title">{t('settings.card.notifications')}</h3>
          <div className="uf-row">
            <Icon name="bell" />
            <span className="uf-grow">{t('settings.browserNotify')}</span>
            <span className="uf-faint">{notifyPermLabel}</span>
            <Button
              small
              onClick={() => void requestNotify()}
              disabled={notifyPerm === 'granted' || notifyPerm === 'unsupported' || notifyPerm === 'denied'}
            >
              {t('settings.enableBrowserNotify')}
            </Button>
          </div>
          {notifyPerm === 'denied' ? (
            <div className="uf-faint" style={{ marginTop: 'var(--sp-2)' }}>
              {t('settings.browserNotifyBlockedHint')}
            </div>
          ) : null}
          <hr className="uf-divider" />
          <div className="uf-row">
            <Icon name="bell" />
            <span className="uf-grow">{t('settings.pushLabel')}</span>
            <Button small loading={pushBusy} onClick={() => void togglePush()}>
              {pushSubscribed ? t('settings.pushDisable') : t('common.enable')}
            </Button>
          </div>
          <div className="uf-faint" style={{ marginTop: 'var(--sp-2)' }}>{t('settings.pushHelp')}</div>
        </section>

        <section className="uf-card">
          <h3 className="uf-card__title">{t('settings.card.install')}</h3>
          {installed ? (
            <div className="uf-row">
              <Icon name="check" />
              <span className="uf-grow">{t('settings.installed')}</span>
            </div>
          ) : (
            <>
              <p className="uf-faint" style={{ margin: '0 0 var(--sp-2)' }}>{t('settings.installHint')}</p>
              {canInstall ? (
                <Button icon="download" onClick={() => void install()}>
                  {t('settings.installButton')}
                </Button>
              ) : (
                <div className="uf-faint">{ios ? t('settings.installIosHint') : t('settings.installManualHint')}</div>
              )}
            </>
          )}
        </section>

        <section className="uf-card">
          <h3 className="uf-card__title">{t('settings.card.connection')}</h3>
          <div className="uf-row">
            <Icon name={conn.state === 'open' ? 'online' : 'wifiOff'} />
            <span className="uf-grow">{t('conn.statusTitle')}</span>
            <span className="uf-faint">
              {connLabel}
              {conn.state === 'open' && conn.latencyMs ? ` · ${t('conn.latencyMs', { n: conn.latencyMs })}` : ''}
            </span>
          </div>
        </section>

        {conn.state === 'open' || blockedIds.length > 0 ? (
          <section className="uf-card">
            <h3 className="uf-card__title">{t('settings.card.blocked')}</h3>
            <p className="uf-faint" style={{ margin: '0 0 var(--sp-2)' }}>{t('settings.blockedHelp')}</p>
            {blockedLoading ? (
              <div className="uf-row">
                <Spinner />
                <span className="uf-faint">{t('msg.syncing')}</span>
              </div>
            ) : blockedError ? (
              <div className="uf-row">
                <span className="uf-grow uf-faint">{t('settings.blockedLoadFailed')}</span>
                <Button small onClick={() => setBlockedTry((v) => v + 1)}>
                  {t('common.retry')}
                </Button>
              </div>
            ) : blockedIds.length === 0 ? (
              <div className="uf-faint">{t('settings.blockedEmpty')}</div>
            ) : (
              blockedIds.map((uid) => (
                <div key={uid} className="uf-row uf-statrow">
                  <Icon name="ban" />
                  <span className="uf-grow truncate">{userLabel(uid)}</span>
                  <Button small loading={unblockBusy === uid} onClick={() => void unblock(uid)}>
                    {t('chat.unblock')}
                  </Button>
                </div>
              ))
            )}
          </section>
        ) : null}

        <section className="uf-card">
          <h3 className="uf-card__title">{t('settings.card.about')}</h3>
          <div className="uf-row">
            <span className="uf-grow">{t('settings.version')}</span>
            <button
              type="button"
              className="uf-linkbtn"
              title={t('settings.copyVersion')}
              onClick={async () => {
                const ok = await copyText(`UFOT Web ${typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : ''}`.trim());
                pushToast(ok ? t('settings.versionCopied') : t('msg.copyFailed'), ok ? 'info' : 'error');
              }}
            >
              {typeof __APP_VERSION__ !== 'undefined' ? `v${__APP_VERSION__}` : '—'}
            </button>
          </div>
          <hr className="uf-divider" />
          <div className="uf-row" style={{ gap: 'var(--sp-4)' }}>
            <Link to="/terms">{t('login.termsLink')}</Link>
            <Link to="/privacy">{t('login.privacyLink')}</Link>
          </div>
        </section>

        <section className="uf-card uf-card--plain">
          <Button
            variant="danger"
            icon="logout"
            onClick={async () => {
              const ok = await confirm({
                message: t('settings.logoutConfirm'),
                confirmText: t('settings.logout'),
                danger: true,
              });
              if (ok) void auth.logout();
            }}
          >
            {t('settings.logout')}
          </Button>
        </section>
      </div>
    </div>
  );
}
