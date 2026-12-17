/** 条款 / 隐私：静态文案页，内容键在 i18n；事实性表述，随产品实际能力更新。 */

import { t } from '@/core/i18n/messages';

export function LegalPage({ kind }: { kind: 'terms' | 'privacy' }) {
  const items =
    kind === 'terms'
      ? [t('legal.terms1'), t('legal.terms2'), t('legal.terms3')]
      : [t('legal.privacy1'), t('legal.privacy2'), t('legal.privacy3'), t('legal.privacy4')];

  return (
    <div className="uf-page">
      <div className="uf-page__body">
        <article className="uf-card">
          <h1 className="uf-card__title">{kind === 'terms' ? t('legal.termsTitle') : t('legal.privacyTitle')}</h1>
          {items.map((text, i) => (
            <p key={i} className="uf-legal__para">
              {i + 1}. {text}
            </p>
          ))}
        </article>
      </div>
    </div>
  );
}
