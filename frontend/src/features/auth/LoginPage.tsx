/** 登录页：唯一表单 = email + username + password；无游客/手机 tab。
 * 品牌层 = 标记 + 收紧字标 + 副题；信任层 = 加密说明 + 条款/隐私链接。 */

import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { Button, Field, IconButton, TextInput } from '@/ui/primitives/controls';
import { Icon } from '@/ui/primitives/Icon';
import { BrandMark } from '@/ui/primitives/BrandMark';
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
          <BrandMark size={44} className="uf-login__mark" />
          <span className="uf-login__logo">UFOT</span>
          <span className="uf-login__tagline">Unfettered Freedom Of Thought</span>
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
                placeholder={t('auth.emailPlaceholder')}
                aria-describedby={describedBy}
                invalid={localError?.field === 'email'}
                onChange={(event) => setEmail(event.target.value)}
              />
            )}
          </Field>
          <Field label={t('auth.usernameLabel')} error={localError?.field === 'username' ? localError.message : null}>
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
                onChange={(event) => setUsername(event.target.value)}
              />
            )}
          </Field>
          <Field label={t('auth.passwordLabel')} hint={t('auth.passwordHint')} error={localError?.field === 'password' ? localError.message : null}>
            {(id, describedBy) => (
              <div className="uf-affix">
                <TextInput
                  id={id}
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  autoComplete="current-password"
                  enterKeyHint="done"
                  className="uf-affix__input"
                  aria-describedby={describedBy}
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

          {auth.error ? <div className="uf-formalert" role="alert">{auth.error}</div> : null}
          {auth.notice ? <div className="uf-formalert uf-formalert--info">{auth.notice}</div> : null}
          {auth.methodsError ? <div className="uf-formalert uf-formalert--warn">{auth.methodsError}</div> : null}

          <Button variant="primary" type="submit" block loading={auth.busy}>
            {t('auth.signIn')}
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
