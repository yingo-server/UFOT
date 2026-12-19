/** 登录 / 注册页：显式两种模式（注册 = email + username + password；登录 = email + password）。
 * 品牌层 = 标记 + 收紧字标 + 副题；信任层 = 加密说明 + 条款/隐私链接。 */

import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { Button, Field, IconButton, Tabs, TextInput } from '@/ui/primitives/controls';
import { Icon } from '@/ui/primitives/Icon';
import { BrandMark } from '@/ui/primitives/BrandMark';
import { useAuthStore } from '@/core/store/auth';
import { t } from '@/core/i18n/messages';

/** 前端默认邮箱格式校验（提交前）。 */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** 与后端 usernameRe 一致：小写字母、数字、. _ -，3–32 位。 */
const USERNAME_RE = /^[a-z0-9_.-]{3,32}$/;
const PASSWORD_MIN = 10;

type Mode = 'login' | 'register';
type FieldName = 'email' | 'username' | 'password';

export function LoginPage() {
  const auth = useAuthStore();
  const location = useLocation();
  const [mode, setMode] = useState<Mode>('login');
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [localError, setLocalError] = useState<{ field: FieldName; message: string } | null>(null);

  if (auth.status === 'authenticated') {
    const target = (location.state as { from?: string } | null)?.from ?? '/chats';
    return <Navigate to={target} replace />;
  }

  const edit = (field: FieldName, value: string) => {
    if (localError?.field === field) setLocalError(null);
    if (auth.error) auth.clearError();
    if (field === 'email') setEmail(value);
    else if (field === 'username') setUsername(value);
    else setPassword(value);
  };

  const switchMode = (next: Mode) => {
    if (next === mode) return;
    setMode(next);
    setLocalError(null);
    auth.clearError();
  };

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    const trimmedEmail = email.trim();
    const trimmedUsername = username.trim().toLowerCase();
    if (!EMAIL_RE.test(trimmedEmail)) {
      setLocalError({ field: 'email', message: t('auth.emailInvalid') });
      return;
    }
    if (mode === 'register') {
      if (!trimmedUsername) {
        setLocalError({ field: 'username', message: t('auth.usernameRequired') });
        return;
      }
      if (!USERNAME_RE.test(trimmedUsername)) {
        setLocalError({ field: 'username', message: t('auth.usernameInvalid') });
        return;
      }
      if ([...password].length < PASSWORD_MIN) {
        setLocalError({ field: 'password', message: t('auth.passwordMin') });
        return;
      }
    } else if (!password) {
      setLocalError({ field: 'password', message: t('auth.passwordRequired') });
      return;
    }
    setLocalError(null);
    if (mode === 'register') {
      await auth.register({ email: trimmedEmail, username: trimmedUsername, password });
    } else {
      await auth.loginWithPassword({ email: trimmedEmail, password });
    }
  };

  const emailTakenInRegister = mode === 'register' && auth.errorCode === 'EMAIL_TAKEN';

  return (
    <div className="uf-login">
      <div className="uf-login__card">
        <div className="uf-login__brand">
          <BrandMark size={44} className="uf-login__mark" />
          <span className="uf-login__logo">UFOT</span>
          <span className="uf-login__tagline">Unfettered Freedom Of Thought</span>
        </div>

        <div className="uf-login__tabs">
          <Tabs<Mode>
            value={mode}
            onChange={switchMode}
            ariaLabel={t('auth.tabLogin')}
            options={[
              { value: 'login', label: t('auth.tabLogin') },
              { value: 'register', label: t('auth.tabRegister') },
            ]}
          />
        </div>

        <form className="uf-login__form" onSubmit={(event) => void submit(event)}>
          <Field label={t('auth.emailLabel')} error={localError?.field === 'email' ? localError.message : null}>
            {(id, describedBy) => (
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
                autoFocus
                placeholder={t('auth.emailPlaceholder')}
                aria-describedby={describedBy}
                invalid={localError?.field === 'email'}
                onChange={(event) => edit('email', event.target.value)}
              />
            )}
          </Field>
          {mode === 'register' ? (
            <Field
              label={t('auth.usernameLabel')}
              hint={t('auth.usernameRule')}
              error={localError?.field === 'username' ? localError.message : null}
            >
              {(id, describedBy) => (
                <TextInput
                  id={id}
                  value={username}
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="next"
                  placeholder={t('auth.usernamePlaceholder')}
                  aria-describedby={describedBy}
                  invalid={localError?.field === 'username'}
                  onChange={(event) => edit('username', event.target.value)}
                />
              )}
            </Field>
          ) : null}
          <Field
            label={t('auth.passwordLabel')}
            hint={mode === 'register' ? t('auth.passwordHint') : undefined}
            error={localError?.field === 'password' ? localError.message : null}
          >
            {(id, describedBy) => (
              <div className="uf-affix">
                <TextInput
                  id={id}
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                  enterKeyHint="done"
                  className="uf-affix__input"
                  aria-describedby={describedBy}
                  invalid={localError?.field === 'password'}
                  onChange={(event) => edit('password', event.target.value)}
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

          {auth.error ? <div className="uf-formalert" role="alert">{auth.error}</div> : null}
          {emailTakenInRegister ? (
            <Button type="button" onClick={() => switchMode('login')}>
              {t('auth.toLogin')}
            </Button>
          ) : null}
          {auth.notice ? <div className="uf-formalert uf-formalert--info">{auth.notice}</div> : null}
          {auth.methodsError ? <div className="uf-formalert uf-formalert--warn">{auth.methodsError}</div> : null}

          <Button variant="primary" type="submit" block loading={auth.busy}>
            {mode === 'register' ? t('auth.signUp') : t('auth.signIn')}
          </Button>
        </form>

        <div className="uf-login__trust">
          <Icon name="shield" size="sm" />
          <span>{t('login.trust')}</span>
        </div>
        <div className="uf-login__legal">
          <span>{t('login.legalPrefix')}</span>{' '}
          <Link to="/terms">{t('login.termsLink')}</Link>
          {' · '}
          <Link to="/privacy">{t('login.privacyLink')}</Link>
        </div>
      </div>
    </div>
  );
}
