/**
 * 根首页（宣传页）：夜空雪山 + "They demanded unfettered freedom of thought."
 * 整页即链接——点击进入 # 分页应用（/chats；未登录由路由守卫转 #/login）。
 * 视觉与文案与仓库根 index.html 保持同一份来源（文案固定，不走 i18n）。
 */

import { Link } from 'react-router-dom';
import { t } from '@/core/i18n/messages';

export function LandingPage() {
  return (
    <Link to="/chats" className="uf-landing" aria-label={t('landing.enter')}>
      <div className="uf-landing__bg" aria-hidden="true" />
      <div className="uf-landing__vignette" aria-hidden="true" />
      <main className="uf-landing__content" id="main">
        <div className="uf-landing__en">They demanded unfettered freedom of thought.</div>
        <div className="uf-landing__zh">他们要求不受束缚的思想自由</div>
      </main>
    </Link>
  );
}
