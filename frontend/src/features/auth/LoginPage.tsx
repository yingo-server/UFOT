/** 登录页：唯一表单 = email + username + password；无游客/手机 tab。 */

import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { Button, Field, IconButton, TextInput } from '@/ui/primitives/controls';
import { useAuthStore } from '@/core/store/auth';
import { t } from '@/core/i18n/messages';

/** 前端默认邮箱格式校验（提交前）。 */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function LoginPage() {
  const auth = useAuthStore();
  const location = useLocation();
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [localError, setLocalError] = useState<{ field: 'email' | 'username' | 'password'; message: string } | null>(null);

  // methods 探测保留为兼容性（UI 不再展示 tab）。
  useEffect(() => {
    void auth.loadMethods();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (auth.status === 'authenticated') {
    const target = (location.state as { from?: string } | null)?.from ?? '/chats';
    return <Navigate to={target} replace />;
  }

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    const trimmedEmail = email.trim();
    const trimmedUsername = username.trim();
    if (!EMAIL_RE.test(trimmedEmail)) {
      setLocalError({ field: 'email', message: t('auth.emailInvalid') });
      return;
    }
    if (!trimmedUsername) {
      setLocalError({ field: 'username', message: t('auth.usernameRequired') });
      return;
    }
    if (!password) {
      setLocalError({ field: 'password', message: t('auth.passwordRequired') });
      return;
    }
    setLocalError(null);
    await auth.login({ email: trimmedEmail, username: trimmedUsername, password });
  };

  return (
    <div className="uf-login">
      <div className="uf-login__card">
        <div className="uf-login__brand">
          <span className="uf-login__logo">
            UFOT
          </span>
          <span className="uf-login__tagline">
            Unfettered Freedom Of Thought
          </span>
          <span className="uf-login__rule" />
        </div>

        <form className="uf-login__form" onSubmit={(event) => void submit(event)}>
          <Field label={t('auth.emailLabel')} error={localError?.field === 'email' ? localError.message : null}>
            {(id) => (
              <TextInput
                id={id}
                type="email"
                value={email}
                autoComplete="email"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                inputMode="email"
                enterKeyHint="next"
                placeholder={t('auth.emailPlaceholder')}
                invalid={localError?.field === 'email'}
                onChange={(event) => setEmail(event.target.value)}
              />
            )}
          </Field>
          <Field label={t('auth.usernameLabel')} error={localError?.field === 'username' ? localError.message : null}>
            {(id) => (
              <TextInput
                id={id}
                value={username}
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="next"
                placeholder={t('auth.usernamePlaceholder')}
                invalid={localError?.field === 'username'}
                onChange={(event) => setUsername(event.target.value)}
              />
            )}
          </Field>
          <Field label={t('auth.passwordLabel')} hint={t('auth.passwordHint')} error={localError?.field === 'password' ? localError.message : null}>
            {(id) => (
              <div className="uf-affix">
                <TextInput
                  id={id}
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  autoComplete="current-password"
                  enterKeyHint="done"
                  className="uf-affix__input"
                  invalid={localError?.field === 'password'}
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

          {auth.error ? (
            <div className="uf-toast uf-toast--error">{auth.error}</div>
          ) : null}
          {auth.notice ? <div className="uf-toast uf-toast--info">{auth.notice}</div> : null}
          {auth.methodsError ? (
            <div className="uf-toast uf-toast--warn">{auth.methodsError}</div>
          ) : null}

          <Button variant="primary" type="submit" block loading={auth.busy}>
            {t('auth.signIn')}
          </Button>
        </form>
      </div>
    </div>
  );
}
