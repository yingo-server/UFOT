/**
 * 根首页（宣传页）：夜空雪山 + "They demanded unfettered freedom of thought."
 * 标语整页可点进入 # 分页应用；同时提供可见的「进入 UFOT」按钮与安装提示。
 */

import { Link } from 'react-router-dom';
import { t } from '@/core/i18n/messages';
import { usePwaStore } from '@/core/pwa/install';
import { Button } from '@/ui/primitives/controls';

export function LandingPage() {
  const pwa = usePwaStore();
  return (
    <div className="uf-landing">
      <div className="uf-landing__bg" aria-hidden="true" />
      <div className="uf-landing__vignette" aria-hidden="true" />
      <main className="uf-landing__content" id="main">
        <Link to="/chats" className="uf-landing__hit" aria-label={t('landing.enter')}>
          <span className="uf-landing__en">They demanded unfettered freedom of thought.</span>
          <span className="uf-landing__zh">他们要求不受束缚的思想自由</span>
        </Link>
        <div className="uf-landing__actions">
          <Link to="/chats" className="uf-landing__cta">
            {t('landing.enter')}
          </Link>
          {pwa.canInstall ? (
            <Button type="button" className="uf-landing__install" onClick={() => void pwa.install()}>
              {t('settings.installButton')}
            </Button>
          ) : null}
        </div>
        {pwa.ios && !pwa.installed ? (
          <p className="uf-landing__ioshint">{t('settings.installIosHint')}</p>
        ) : null}
      </main>
    </div>
  );
}
