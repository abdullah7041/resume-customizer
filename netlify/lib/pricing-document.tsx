/** @jsxRuntime automatic */
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { createInstance } from 'i18next';
import en from '../../src/locales/en/pricing.json';
import ar from '../../src/locales/ar/pricing.json';
import { Comparison, Policies } from '../../src/lib/pricing/Comparison.js';
import { offerValues, PACK_PRICE_SAR } from '../../src/lib/pricing/offer.js';

// The official widget uses the public identifier already embedded in the homepage.
const sealId = readFileSync('index.html', 'utf8').match(/<div class="sbc-verify-seal"[^>]*\bdata-token="([^"]+)"/)?.[1];

const site = 'https://watheqai.app';
const copy = createInstance();
void copy.init({ resources: { ar: { translation: ar }, en: { translation: en } },
  fallbackLng: 'en', initAsync: false, interpolation: { escapeValue: false } });

export function pricingDocument(language: 'ar' | 'en', enabled: boolean) {
  const t = copy.getFixedT(language);
  const url = site + '/' + language + '/pricing';
  const values = offerValues(language);
  const heading = t('pricing.page.heading');
  const intro = t(enabled ? 'pricing.page.intro' : 'pricing.page.introOff', values);
  const schema = {
    '@context': 'https://schema.org', '@type': 'SoftwareApplication', '@id': site + '/#watheq',
    name: 'Watheq', applicationCategory: 'BusinessApplication', operatingSystem: 'Web',
    url, inLanguage: language, description: intro,
    offers: ['free', 'pack'].map((id, index) => ({
      '@type': 'Offer', '@id': site + '/#' + id, url: url + '#' + id,
      name: index ? t('pricing.pack.title', values) : t('pricing.page.freeTitle'),
      description: index ? t('pricing.pack.price', values) + '. ' + t('pricing.pack.description', values) : t('pricing.pack.free', values),
      priceCurrency: 'SAR', price: index ? PACK_PRICE_SAR : 0,
      availability: index && !enabled ? 'https://schema.org/OutOfStock' : 'https://schema.org/InStock',
    })),
  };
  return '<!doctype html>' + renderToStaticMarkup(<html lang={language} dir={language === 'ar' ? 'rtl' : 'ltr'}>
    <head>
      <meta charSet="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>{heading + ' | ' + t('pricing.title') + ' · Watheq'}</title>
      <meta name="description" content={intro} />
      <link rel="canonical" href={url} />
      {['ar', 'en', 'x-default'].map(lang =>
        <link key={lang} rel="alternate" hrefLang={lang} href={site + (lang === 'en' ? '/en/pricing' : '/ar/pricing')} />)}
      <script dangerouslySetInnerHTML={{ __html: `try {
        const theme = localStorage.getItem('theme') || localStorage.getItem('watheq:theme');
        if (theme === 'dark' || theme === 'light') document.documentElement.style.colorScheme = theme;
      } catch {}` }} />
      <link rel="stylesheet" href="/pricing.css" />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(schema).replace(/</g, '\\u003c') }} />
    </head>
    <body className="pricing-page">
      <nav>
        <a className="brand" href={'/?lang=' + language}>واثق · Watheq</a>
        <div><a href="#mj2-faq">{t('pricing.page.questionsLink')}</a>{['en', 'ar'].map(lang => <a key={lang} lang={lang} href={'/' + lang + '/pricing'}
          aria-current={language === lang ? 'page' : undefined}>{lang === 'en' ? 'English' : 'العربية'}</a>)}</div>
      </nav>
      <main className="pricing-sheet">
        <Comparison t={t} language={language} enabled={enabled} standalone />
        <section className="proof">
          <h2>{t('pricing.page.proof')}</h2>
          <p>{t('pricing.page.proofBody')}</p>
          <a href={'/?lang=' + language + '#mj2-demo'}>{t('pricing.page.demo')}</a>
          <Policies language={language} t={t} />
        </section>
        <section id="mj2-faq" tabIndex={-1} aria-labelledby="faq-title">
          <h2 id="faq-title">{t('pricing.page.faq')}</h2>
          {en.pricing.page.questions.map((_, i) => <details key={i}>
            <summary>{t('pricing.page.questions.' + i)}</summary>
            <p>{t(!enabled && i === 2 ? 'pricing.page.outOff' : 'pricing.page.answers.' + i)}</p>
          </details>)}
          <a className="action" href={'/?start=match&lang=' + language}>{t('pricing.page.start')}</a>
        </section>
      </main>
      <aside className="verification-aside"><div className="sbc-verify-seal" data-token={sealId} /></aside>
      <script src="https://eauthenticate.saudibusiness.gov.sa/EAuthSealApi/seal.js" async />
    </body>
  </html>);
}
