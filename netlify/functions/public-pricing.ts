import { pricingDocument } from '../lib/pricing-document.js';
import { isPurchaseEnabled } from '../../src/lib/pricing/offer.js';

export async function handler({ path, httpMethod }: { path: string; httpMethod: string }) {
  const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' };
  const match = /^\/(?:\.netlify\/functions\/public-pricing\/(ar|en)|(ar|en)\/pricing)\/?$/.exec(path);
  if (!match) return { statusCode: 404, headers, body: '' };
  if (!['GET', 'HEAD'].includes(httpMethod)) return { statusCode: 405, headers, body: '' };
  const language = (match[1] || match[2]) === 'ar' ? 'ar' : 'en';
  const enabled = isPurchaseEnabled(process.env.GEIDEA_PAYMENTS_ENABLED, process.env.GEIDEA_ENVIRONMENT);
  return { statusCode: 200, headers, body: httpMethod === 'HEAD' ? '' : pricingDocument(language, enabled) };
}
