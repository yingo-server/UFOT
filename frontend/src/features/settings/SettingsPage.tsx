/** 我的：资料、改密、主题、推送、连接诊断、登出。 */

import { useState } from 'react';
import { Icon } from '@/ui/primitives/Icon';
import { Button, Field, IconButton, TextInput } from '@/ui/primitives/controls';
import { useConfirm } from '@/ui/primitives/confirm';
import { useAuthStore } from '@/core/store/auth';
import { useUiStore } from '@/core/store/ui';
import { useConnStore } from '@/core/store/bridge';
import { env } from '@/core/config/env';
import { request, userMessage } from '@/core/net/http';
import { requestUpdateProfile } from '@/core/store/bridge';
import { getLang, setLang, t, useLang } from '@/core/i18n/messages';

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

  const [displayName, setDisplayName] = useState(auth.session?.profile?.display_name ?? '');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);

  const saveProfile = async () => {
    setBusy(true);
    try {
      await requestUpdateProfile(displayName.trim());
      auth.updateProfile({ display_name: displayName.trim() });
      pushToast(t('settings.nicknameSaved'), 'info');
    } catch (error) {
      pushToast(userMessage(error, 'settings.saveFailed'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const changePassword = async () => {
    if (password.length < 10) {
      pushToast(t('settings.passwordTooShort'), 'warn');
      return;
    }
    setBusy(true);
    try {
      await auth.setPassword(password);
      setPassword('');
    } catch (error) {
      pushToast(userMessage(error, 'settings.updateFailed'), 'error');
    } finally {
      setBusy(false);
    }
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

  const enablePush = async () => {
    if (!env.vapidPublicKey) {
      pushToast(t('settings.pushUnavailable'), 'warn');
      return;
    }
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
      pushToast(t('settings.pushUnsupported'), 'warn');
      return;
    }
    try {
      const registration = await navigator.serviceWorker.register('/sw.js');
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: base64UrlToUint8Array(env.vapidPublicKey) as BufferSource,
      });
      await request('/api/push/subscribe', {
        method: 'POST',
        base: env.apiBase,
        body: { subscription: subscription.toJSON() },
      });
      pushToast(t('settings.pushEnabled'), 'info');
    } catch (error) {
      pushToast(userMessage(error, 'settings.pushFailed'), 'error');
    }
  };

  return (
    <div className="uf-page">
      <header className="uf-topbar">
        <span className="uf-topbar__title">{t('settings.title')}</span>
      </header>

      <div className="uf-page__body">
        <section className="uf-card">
          <h3 className="uf-card__title">{t('settings.card.account')}</h3>
          <div className="uf-row" style={{ marginBottom: 'var(--sp-3)' }}>
            <Icon name="user" />
            <span className="uf-grow truncate">
              {auth.session?.profile?.display_name || t('settings.noNickname')}
            </span>
            <span className="uf-faint">ID {auth.session?.user_id ?? '—'}</span>
          </div>
          <div className="uf-faint">{t('settings.sessionId', { id: auth.session?.session_id ?? '—' })}</div>
          <div className="uf-faint">{auth.session?.guest ? t('auth.guestAccount') : t('auth.registeredAccount')}</div>
        </section>

        <section className="uf-card">
          <h3 className="uf-card__title">{t('settings.card.nickname')}</h3>
          <Field label={t('settings.displayNameLabel')} hint={t('settings.displayNameHint')}>
            {(id) => (
              <TextInput
                id={id}
                value={displayName}
                maxLength={32}
                onChange={(event) => setDisplayName(event.target.value)}
              />
            )}
          </Field>
          <Button onClick={() => void saveProfile()} loading={busy} style={{ marginTop: 'var(--sp-3)' }}>{t("settings.saveNickname")}</Button>
        </section>

        <section className="uf-card">
          <h3 className="uf-card__title">{t('settings.card.security')}</h3>
          <Field label={t('settings.newPasswordLabel')} hint={t('settings.newPasswordHint')}>
            {(id) => (
              <div className="uf-affix">
                <TextInput
                  id={id}
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  autoComplete="new-password"
                  enterKeyHint="done"
                  className="uf-affix__input"
                  onChange={(event) => setPassword(event.target.value)}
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
          <Button onClick={() => void changePassword()} loading={busy} style={{ marginTop: 'var(--sp-3)' }}>{t("settings.changePassword")}</Button>
        </section>

        <section className="uf-card">
          <h3 className="uf-card__title">{t('settings.card.appearance')}</h3>
          <div className="uf-row">
            <Button
              variant={getLang() === 'zh' ? 'primary' : 'default'}
              onClick={() => setLang('zh')}
            >中文</Button>
            <Button
              variant={getLang() === 'en' ? 'primary' : 'default'}
              onClick={() => setLang('en')}
            >
              English
            </Button>
          </div>
          <div className="uf-row">
            <Button
              icon="moon"
              variant={theme === 'dark' ? 'primary' : 'default'}
              onClick={() => setTheme('dark')}
            >{t("settings.theme.dark")}</Button>
            <Button
              icon="sun"
              variant={theme === 'light' ? 'primary' : 'default'}
              onClick={() => setTheme('light')}
            >{t("settings.theme.light")}</Button>
            <Button
              icon="refresh"
              variant={theme === 'system' ? 'primary' : 'default'}
              onClick={() => setTheme('system')}
            >{t("settings.theme.system")}</Button>
          </div>
        </section>

        <section className="uf-card">
          <h3 className="uf-card__title">{t('settings.card.notifications')}</h3>
          <div className="uf-row">
            <Icon name="bell" />
            <span className="uf-grow">{t('settings.pushLabel')}</span>
            <Button onClick={() => void enablePush()} disabled={!env.vapidPublicKey}>{t('common.enable')}</Button>
          </div>
          <div className="uf-faint" style={{ marginTop: 'var(--sp-2)' }}>{t("settings.pushHelp")}</div>
        </section>

        <section className="uf-card">
          <h3 className="uf-card__title">{t('settings.card.connection')}</h3>
          <div className="uf-row">
            <Icon name="online" />
            <span className="uf-grow">{t('conn.statusTitle')}</span>
            <span className="uf-faint">
              {connLabel}
              {conn.state === 'open' && conn.latencyMs ? ` · ${t('conn.latencyMs', { n: conn.latencyMs })}` : ''}
            </span>
          </div>
        </section>

        <section className="uf-card">
          <Button variant="danger" icon="logout" onClick={async () => {
            const ok = await confirm({ message: t('settings.logoutConfirm'), confirmText: t('settings.logout'), danger: true });
            if (ok) void auth.logout();
          }}>{t("settings.logout")}</Button>
        </section>
      </div>
    </div>
  );
}
