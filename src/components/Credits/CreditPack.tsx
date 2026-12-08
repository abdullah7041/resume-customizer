import { checkoutUrl, offerValues } from '@/lib/pricing/offer';
import { useTranslation } from 'react-i18next';
import { usePaymentConfig } from '@/hooks/usePaymentConfig';

/** The same purchase terms at every pricing entry point. */
export function CreditPack({ showCheckoutLink = true }: { showCheckoutLink?: boolean }) {
  const { t, i18n } = useTranslation();
  const values = offerValues(i18n.language);
  const paymentConfig = usePaymentConfig(showCheckoutLink);
  return (
    <div className="space-y-4 text-ink">
      <h3 className="text-xl font-semibold">{t('pricing.pack.title', values)}</h3>
      <p className="text-3xl font-bold">{t('pricing.pack.price', values)}</p>
      <p className="text-sm text-ink-muted">{t('pricing.pack.description', values)}</p>
      <p className="text-sm text-ink-muted">{t('pricing.pack.free', values)}</p>
      <p className="text-sm text-ink-muted">{t('pricing.pack.costs', values)}</p>
      {showCheckoutLink && paymentConfig?.enabled && (
        <a href={checkoutUrl(i18n.language)} className="inline-flex min-h-11 items-center justify-center rounded-xl bg-emerald-700 px-5 py-3 font-semibold text-white hover:bg-emerald-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600">
          {t('pricing.pack.cta', values)}
        </a>
      )}
      <a className="block underline" href={i18n.language.startsWith('ar') ? '/ar/pricing' : '/en/pricing'}>{t('pricing.page.allRates')}</a>
      {showCheckoutLink && paymentConfig?.enabled === false && (
        <p role="status" className="text-sm text-ink-muted">{t('pricing.checkout.disabled')}</p>
      )}
    </div>
  );
}
