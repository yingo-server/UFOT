/** 登录 / 注册 / 邮箱链接 / 游客入口：入口由 /api/auth/methods 驱动。
 *  密码模式：登录（email + password）/ 注册（email + username + password）；
 *  邮箱魔法链接：忘记密码或管理员关闭密码时使用（轮询自动登录）；
 *  游客：站点开放 guest 时显示「以游客身份继续」。 */

import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { Button, Field, IconButton, Tabs, TextInput } from '@/ui/primitives/controls';
import { Icon } from '@/ui/primitives/Icon';
import { BrandMark } from '@/ui/primitives/BrandMark';
import { useAuthStore } from '@/core/store/auth';
import * as authApi from '@/core/domain/auth';
import { usePwaStore } from '@/core/pwa/install';
import { ApiError, userMessage } from '@/core/net/http';
import { t } from '@/core/i18n/messages';

/** 前端默认邮箱格式校验（提交前）。 */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** 与后端 usernameRe 一致：小写字母、数字、. _ -，3–32 位。 */
const USERNAME_RE = /^[a-z0-9_.-]{3,32}$/;
const PASSWORD_MIN = 10;
const EMAIL_DRAFT_KEY = 'ufot.login.email';

type Mode = 'login' | 'register';
type FieldName = 'email' | 'username' | 'password';

function safeFrom(state: unknown): string {
  const from = (state as { from?: unknown } | null)?.from;
  return typeof from === 'string' && from.startsWith('/') && !from.startsWith('//') ? from : '/chats';
}

export function LoginPage() {
  const auth = useAuthStore();
  const location = useLocation();
  const navigate = useNavigate();
  const [mode, setMode] = useState<Mode>('login');
  const [emailLink, setEmailLink] = useState(false);
  const [linkSent, setLinkSent] = useState(false);
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [linkChallenge, setLinkChallenge] = useState<string | null>(null);
  const [email, setEmail] = useState(() => {
    try {
      return sessionStorage.getItem(EMAIL_DRAFT_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [localError, setLocalError] = useState<{ field: FieldName; message: string } | null>(null);
  const pollTimer = useRef<number | null>(null);

  const target = safeFrom(location.state);
  const methods = auth.methods;
  const passwordOn = methods?.password !== false;
  const emailOn = Boolean(methods?.email);
  const guestOn = Boolean(methods?.guest);
  const anyOn = passwordOn || emailOn || guestOn;

  // 邮箱草稿：去条款/隐私页返回、或刷新后不丢。
  useEffect(() => {
    try {
      sessionStorage.setItem(EMAIL_DRAFT_KEY, email);
    } catch {
      /* 隐私模式忽略 */
    }
  }, [email]);

  // 站点关闭密码且开放邮箱链接：直接进入邮箱链接模式（避免看到不可用表单）。
  useEffect(() => {
    if (methods && !passwordOn && emailOn) setEmailLink(true);
  }, [methods, passwordOn, emailOn]);

  // 邮箱链接轮询：点击邮件后自动登录。
  useEffect(() => {
    if (!emailLink || !linkSent) return;
    const address = email.trim();
    if (!EMAIL_RE.test(address)) return;
    let alive = true;
    const tick = async () => {
      try {
        const session = await authApi.pollEmailLink(address, linkChallenge ?? undefined);
        if (!alive) return;
        if (session) {
          setLinkSent(false);
          auth.acceptSession(session);
          return;
        }
      } catch (error) {
        if (alive && error instanceof ApiError && error.isAuthError) {
          setLinkError(userMessage(error, 'auth.emailLinkFailed'));
          setLinkSent(false);
          return;
        }
      }
      if (alive) pollTimer.current = window.setTimeout(() => void tick(), 3000);
    };
    pollTimer.current = window.setTimeout(() => void tick(), 2500);
    return () => {
      alive = false;
      if (pollTimer.current) window.clearTimeout(pollTimer.current);
      pollTimer.current = null;
    };
  }, [emailLink, linkSent, email, linkChallenge, auth]);

  const pwa = usePwaStore();

  if (auth.status === 'authenticated') {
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

  const sendEmailLink = async () => {
    const trimmedEmail = email.trim();
    if (!EMAIL_RE.test(trimmedEmail)) {
      setLocalError({ field: 'email', message: t('auth.emailInvalid') });
      return;
    }
    setLocalError(null);
    setLinkError(null);
    setLinkBusy(true);
    try {
      const res = await authApi.requestEmailLink(trimmedEmail);
      setLinkChallenge(res.challenge_id ?? null);
      setLinkSent(true);
    } catch (error) {
      setLinkError(userMessage(error, 'auth.emailLinkFailed'));
    } finally {
      setLinkBusy(false);
    }
  };

  const useGuest = async () => {
    const ok = await auth.loginGuest();
    if (ok) navigate(target, { replace: true });
    else {
      const msg = useAuthStore.getState().error ?? t('auth.guestFailed');
      // 游客按钮在密码表单分支之外：失败必须走到页面级提示，否则点击无反馈。
      setLinkError(msg);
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

        {auth.methodsError ? (
          <div className="uf-formalert uf-formalert--warn" role="alert">
            <span>{auth.methodsError}</span>
            <Button
              type="button"
              small
              onClick={() => void auth.loadMethods()}
              style={{ marginLeft: 'var(--sp-2)' }}
            >
              {t('common.retry')}
            </Button>
          </div>
        ) : null}
        {!anyOn && methods ? (
          <div className="uf-formalert uf-formalert--warn" role="alert">
            {t('auth.noMethodAvailable')}
          </div>
        ) : null}

        {emailLink ? (
          <div className="uf-login__form" role="region" aria-label={t('auth.emailLinkButton')}>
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
                  enterKeyHint="send"
                  autoFocus
                  placeholder={t('auth.emailPlaceholder')}
                  aria-describedby={describedBy}
                  invalid={localError?.field === 'email'}
                  onChange={(event) => edit('email', event.target.value)}
                />
              )}
            </Field>
            {linkSent ? (
              <>
                <div className="uf-formalert uf-formalert--info" role="status">
                  {t('auth.emailLinkSent', { email: email.trim() })}
                </div>
                <div className="uf-faint">{t('auth.emailLinkWaiting')}</div>
                <Button variant="primary" block loading={linkBusy} onClick={() => void sendEmailLink()}>
                  {t('auth.emailLinkResend')}
                </Button>
              </>
            ) : (
              <Button variant="primary" block loading={linkBusy} onClick={() => void sendEmailLink()}>
                {t('auth.emailLinkButton')}
              </Button>
            )}
            {linkError ? (
              <div className="uf-formalert" role="alert">
                {linkError}
              </div>
            ) : null}
            {auth.error ? (
              <div className="uf-formalert" role="alert">
                {auth.error}
              </div>
            ) : null}
            {passwordOn ? (
              <Button
                type="button"
                variant="ghost"
                block
                onClick={() => {
                  setEmailLink(false);
                  setLinkSent(false);
                  setLinkError(null);
                }}
              >
                {t('auth.backToPassword')}
              </Button>
            ) : null}
          </div>
        ) : passwordOn ? (
          <>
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

              {emailOn ? (
                <button
                  type="button"
                  className="uf-linkbtn"
                  onClick={() => {
                    setEmailLink(true);
                    setLocalError(null);
                    auth.clearError();
                  }}
                >
                  {t('auth.forgotEmail')}
                </button>
              ) : null}
            </form>
          </>
        ) : null}

        {guestOn ? (
          <div className="uf-login__alt">
            {auth.error && !emailLink && !passwordOn ? (
              <div className="uf-formalert" role="alert">
                {auth.error}
              </div>
            ) : null}
            <Button type="button" variant="ghost" block loading={auth.busy} onClick={() => void useGuest()}>
              {t('auth.guestSignIn')}
            </Button>
          </div>
        ) : null}

        <div className="uf-login__trust">
          <Icon name="shield" size="sm" />
          <span>{t('login.trust')}</span>
        </div>
        {!pwa.installed ? (
          <div className="uf-login__install">
            {pwa.canInstall ? (
              <Button type="button" small icon="download" onClick={() => void pwa.install()}>
                {t('settings.installButton')}
              </Button>
            ) : (
              <span className="uf-faint">{pwa.ios ? t('settings.installIosHint') : t('settings.installManualHint')}</span>
            )}
          </div>
        ) : null}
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
