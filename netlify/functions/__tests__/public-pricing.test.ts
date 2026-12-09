import { Window } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { handler } from '../public-pricing.js';
import { FEATURE_COSTS, FREE_TIER_CREDITS, PACK_CREDITS, PACK_PRICE_SAR } from '../../../src/lib/pricing/offer.js';

const site = 'https://watheqai.app';
afterEach(() => vi.unstubAllEnvs());

describe.each(['ar', 'en'])('public pricing in %s', language => {
  const path = '/' + language + '/pricing';
  const invoke = () => handler({ path, httpMethod: 'GET' });

  it('serves the localized comparison, rates, FAQ and links in the initial response', async () => {
    vi.stubEnv('GEIDEA_PAYMENTS_ENABLED', 'true');
    vi.stubEnv('GEIDEA_ENVIRONMENT', 'live');
    const response = await invoke();
    expect(response.statusCode).toBe(200);
    expect(response.headers['Cache-Control']).toBe('no-store');
    const window = new Window({ settings: { disableCSSFileLoading: true, disableJavaScriptFileLoading: true, disableJavaScriptEvaluation: true } });
    const doc = new window.DOMParser().parseFromString(response.body, 'text/html');
    expect(doc.documentElement.lang).toBe(language);
    expect(doc.documentElement.dir).toBe(language === 'ar' ? 'rtl' : 'ltr');
    expect(doc.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(site + path);
    for (const lang of ['ar', 'en']) {
      expect(doc.querySelector('link[hreflang="' + lang + '"]')?.getAttribute('href')).toBe(site + '/' + lang + '/pricing');
      expect(doc.querySelector('a[href="/' + lang + '/pricing"]')).toBeTruthy();
    }
    expect(doc.querySelector('a[href="/checkout?pack=extra-100&lang=' + language + '"]')).toBeTruthy();
    expect(doc.querySelectorAll('a[href="/?start=match&lang=' + language + '"]').length).toBe(2);
    expect(doc.querySelector('a[href="/?lang=' + language + '#mj2-demo"]')).toBeTruthy();
    expect(doc.querySelector('nav a[href="#mj2-faq"]')).toBeTruthy();
    expect(doc.querySelectorAll('#mj2-faq details summary')).toHaveLength(5);
    expect(doc.querySelector('aside .sbc-verify-seal')).toBeTruthy();
    const format = new Intl.NumberFormat(language === 'ar' ? 'ar-SA-u-nu-arab' : 'en');
    const rows = Array.from(doc.querySelectorAll('table tbody tr'));
    const rates = [FEATURE_COSTS.ai_match, FEATURE_COSTS.optimize, FEATURE_COSTS.cover_letter, FEATURE_COSTS.interview_prep, FEATURE_COSTS.vision2030, FEATURE_COSTS.parse_resume, FEATURE_COSTS.export_template];
    expect(rows.slice(0, 7).map(row => row.querySelector('td')?.textContent)).toEqual(rates.map(rate => format.format(rate)));
    const schema = JSON.parse(doc.querySelector('script[type="application/ld+json"]')!.textContent!);
    expect(schema['@type']).toBe('SoftwareApplication');
    expect(schema.offers.map((offer: { price: number }) => offer.price)).toEqual([0, PACK_PRICE_SAR]);
    expect(schema.offers[1].availability).toBe('https://schema.org/InStock');
    const workflow = FEATURE_COSTS.ai_match + FEATURE_COSTS.optimize;
    const extended = workflow + FEATURE_COSTS.cover_letter + FEATURE_COSTS.interview_prep;
    for (const cost of [workflow, extended, extended + FEATURE_COSTS.vision2030]) {
      expect(doc.getElementById('examples')?.textContent).toContain(format.format(cost));
    }
    for (const [id, balance] of [['free', FREE_TIER_CREDITS], ['pack', PACK_CREDITS]] as const) {
      expect(doc.getElementById(id)?.textContent).toContain(format.format(balance));
      const count = Math.floor(balance / workflow);
      expect(doc.getElementById(id)?.textContent).toContain(language === 'ar' && count === 2 ? 'وظيفتين' : format.format(count));
    }
    const home = new window.DOMParser().parseFromString(readFileSync('index.html', 'utf8'), 'text/html');
    const sealId = home.querySelector('.sbc-verify-seal')?.getAttribute('data-token');
    expect(sealId).toBeTruthy();
    expect(doc.querySelector('aside .sbc-verify-seal')?.getAttribute('data-token')).toBe(sealId);
    expect(readFileSync('netlify/lib/pricing-document.tsx', 'utf8')).not.toContain(sealId!);
    expect(doc.querySelector('aside .sbc-verify-seal')?.hasAttribute('data-position')).toBe(false);
    expect(doc.querySelector('script[src="https://eauthenticate.saudibusiness.gov.sa/EAuthSealApi/seal.js"]')).toBeTruthy();
  });

  it.each([undefined, 'false', '1', 'TRUE'])('fails closed for purchase flag %s', async flag => {
    vi.stubEnv('GEIDEA_PAYMENTS_ENABLED', flag);
    vi.stubEnv('GEIDEA_ENVIRONMENT', 'live');
    const { body } = await invoke();
    expect(body).not.toContain('href="/checkout');
    expect(body).toContain('https://schema.org/OutOfStock');
    expect(body).toContain(language === 'ar' ? 'شراء الرصيد غير متاح حاليًا' : 'Credit purchases are currently unavailable');
  });

  it('fails closed for an invalid payment environment', async () => {
    vi.stubEnv('GEIDEA_PAYMENTS_ENABLED', 'true');
    vi.stubEnv('GEIDEA_ENVIRONMENT', 'invalid');
    expect((await invoke()).body).not.toContain('href="/checkout');
  });
});

it('routes public paths before the SPA and lists both localized URLs in the sitemap', () => {
  const toml = readFileSync('netlify.toml', 'utf8');
  expect(toml).toMatch(/\[functions\."public-pricing"\]\s+included_files = \["index\.html"\]/);
  for (const lang of ['ar', 'en']) {
    expect(toml.indexOf('from = "/' + lang + '/pricing"')).toBeGreaterThan(-1);
    expect(toml.indexOf('from = "/' + lang + '/pricing"')).toBeLessThan(toml.indexOf('from = "/*"'));
    expect(readFileSync('public/sitemap.xml', 'utf8')).toContain('<loc>' + site + '/' + lang + '/pricing</loc>');
  }
  expect(toml).toMatch(/from = "\/pricing"\s+to = "\/ar\/pricing"\s+status = 301/);
});


it('keeps checkout and the locked SQL price, grant and reset constraints in sync', () => {
  const migration = readFileSync('supabase/migrations/20261110010000_paid_credit_purchases.sql', 'utf8');
  expect(migration).toContain('check (amount_minor = ' + PACK_PRICE_SAR * 100 + ')');
  expect(migration).toContain('v_grant := ' + PACK_CREDITS + ';');
  expect(migration).toContain('reset_free_credits(p_email varchar, p_amount integer default ' + FREE_TIER_CREDITS + ')');
});
