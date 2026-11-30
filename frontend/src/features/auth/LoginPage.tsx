/** 登录页：唯一表单 = email + username + password；无游客/手机 tab。 */

import { useEffect, useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { Button, Field, TextInput } from '@/ui/primitives/controls';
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

  const submit = async () => {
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
    <div className="uf-login min-h-dvh flex items-center justify-center px-5 py-10">
      <div className="uf-login__card w-full max-w-md rounded-2xl border border-white/10 bg-surface px-8 py-10 shadow-[0_24px_80px_-24px_rgba(0,0,0,0.8)]">
        <div className="uf-login__brand text-center mb-10">
          <span className="uf-login__logo block tracking-[0.42em] indent-[0.42em] text-3xl font-semibold text-white">
            UFOT
          </span>
          <span className="mt-3 block text-xs tracking-[0.2em] uppercase text-white/45">
            Unfettered Freedom Of Thought
          </span>
          <span className="mt-6 block h-px w-16 mx-auto bg-white/15" />
        </div>

        <div className="uf-login__form flex flex-col gap-7">
          <Field label={t('auth.emailLabel')} error={localError?.field === 'email' ? localError.message : null}>
            {(id) => (
              <TextInput
                id={id}
                type="email"
                value={email}
                autoComplete="email"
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
                placeholder={t('auth.usernamePlaceholder')}
                invalid={localError?.field === 'username'}
                onChange={(event) => setUsername(event.target.value)}
              />
            )}
          </Field>
          <Field label={t('auth.passwordLabel')} error={localError?.field === 'password' ? localError.message : null}>
            {(id) => (
              <TextInput
                id={id}
                type="password"
                value={password}
                autoComplete="new-password"
                invalid={localError?.field === 'password'}
                onChange={(event) => setPassword(event.target.value)}
              />
            )}
          </Field>

          {auth.error ? (
            <div className="uf-toast uf-toast--error">{auth.error}</div>
          ) : null}
          {auth.notice ? <div className="uf-toast uf-toast--info">{auth.notice}</div> : null}
          {auth.methodsError ? (
            <div className="uf-toast uf-toast--warn">{auth.methodsError}</div>
          ) : null}

          <Button variant="primary" block loading={auth.busy} onClick={() => void submit()}>
            {t('auth.signIn')}
          </Button>
        </div>
      </div>
    </div>
  );
}
