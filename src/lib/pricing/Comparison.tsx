/** @jsxRuntime automatic */
import { checkoutUrl, offerValues } from './offer.js';
import type { TFunction } from 'i18next';

export function Policies({ language, t }: { language: string; t: TFunction }) {
  return <div className="policies">
    {['refund', 'privacy', 'terms'].map(path => <a key={path} href={'/' + path + '?lang=' + language}>
      {t('pricing.checkout.' + (path === 'refund' ? 'refundPolicy' : path))}
    </a>)}
    <a href="mailto:support@watheqai.app">{t('pricing.checkout.support')}</a>
  </div>;
}

interface Props {
  language: string;
  enabled: boolean;
  t: TFunction;
  standalone?: boolean;
}

export function Comparison({ language, enabled, t, standalone }: Props) {
  const values: Record<string, string> = offerValues(language);
  const Title = standalone ? 'h1' : 'h2';
  const OfferHeading = standalone ? 'h2' : 'h3';
  const start = '/?start=match&lang=' + language;
  return <>
    <header>
      <Title id="majlis-pricing-title">{t('pricing.page.heading')}</Title>
      <p>{t(enabled ? 'pricing.page.intro' : 'pricing.page.introOff', values)}</p>
      <p>{t('pricing.page.explain')}</p>
    </header>
    <div className="offers">
      <article id="free">
        <OfferHeading>{t('pricing.page.freeTitle')}</OfferHeading>
        <p className="price">{t('pricing.pack.free', values)}</p>
        <p className="capacity">{t('pricing.page.freeOutcome', values)}</p>
        <p>{t('pricing.page.freeNote')}</p>
        <div className="decision">
          <a className="action" href={start}>{t('pricing.page.start')}</a>
          <small>{t('pricing.page.upload')} {t('pricing.page.guest')}</small>
        </div>
      </article>
      <article id="pack">
        <OfferHeading>{t('pricing.pack.title', values)}</OfferHeading>
        <p className="price">{t('pricing.pack.price', values)}</p>
        <p className="capacity">{t('pricing.page.packOutcome', values)}</p>
        <p>{t('pricing.pack.description', values)}</p>
        <div className="decision">
          {enabled ? <>
            <a className="action" href={checkoutUrl(language)}>{t('pricing.page.continueLabel')}</a>
            <small>{t('pricing.page.signInNote')}</small>
          </> : <p role="status">{t('pricing.checkout.disabled')}</p>}
          <Policies language={language} t={t} />
        </div>
      </article>
    </div>
    <section>
      <h2>{t('pricing.page.rates')}</h2>
      <table>
        <thead><tr><th scope="col">{t('pricing.page.action')}</th><th scope="col">{t('pricing.page.cost')}</th></tr></thead>
        <tbody>
          {['ai_match', 'optimize', 'cover_letter', 'interview_prep', 'vision2030', 'parse_resume',
            'export_template', 'ai_match', 'unmetered', 'export_template'].map((key, index) =>
            <tr key={index}><th scope="row">{t('pricing.page.actions.' + index)}</th><td>{values[key]}</td></tr>)}
        </tbody>
      </table>
      <p id="examples">{t('pricing.page.example', values)} {t('pricing.page.vision', values)}</p>
      <p>{t('pricing.page.usage')}</p>
      <p>{t('pricing.page.reset')}</p>
      {!standalone && <a className="details-link" href={'/' + language + '/pricing'}>{t('pricing.page.allRates')}</a>}
    </section>
  </>;
}
