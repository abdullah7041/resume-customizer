import { checkoutUrl, offerValues, PACK_ID } from '@/lib/pricing/offer';
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/hooks/useAuth';
import { usePaymentConfig } from '@/hooks/usePaymentConfig';
import { useUserCredits } from '@/hooks/useUserCredits';
import { getSkylineUrls } from '@/lib/assets';
import { loadExpressCheckout } from '@/services/geideaCheckout';
import { createPayment, geideaGuid, paymentRequest, PaymentRequestError, readPaymentStatus } from '@/services/payments';
import type { PaymentCheckout, PaymentConfig, PaymentStatus } from '@/types/payments';

import { DirectCardForm } from '@/components/Credits/DirectCardForm';

const returnStorageKey = 'watheq:checkoutReturn';
const containerId = 'watheq-payment-form';
const referenceSchema = z.object({
  paymentId: z.uuid(),
  orderId: geideaGuid.optional(),
  cancelled: z.boolean().optional(), // Older history entries store the SDK callback here.
  method: z.enum(['apple-pay', 'hosted']).optional(),
  callback: z.enum(['success', 'error', 'cancel']).optional(),
});
type Reference = z.infer<typeof referenceSchema>;
type CheckoutLanguage = 'ar' | 'en';

function returnedPayment() {
  const pending = sessionStorage.getItem(returnStorageKey);
  return new URLSearchParams(window.location.pathname === '/' && pending ? pending : window.location.search);
}

function readReference(ownerId: string): Reference | null {
  const params = returnedPayment();
  const paymentId = params.get('payment') ?? params.get('paymentId');
  const orderId = geideaGuid.safeParse(params.get('orderId')).data;
  const saved = window.history.state?.watheqPayment;
  const owned = saved?.ownerId === ownerId ? saved : null;
  const value = paymentId
    ? { ...(owned?.paymentId === paymentId ? owned : {}), paymentId, ...(orderId && { orderId }) }
    : owned;
  return referenceSchema.safeParse(value).data ?? null;
}

function saveReference(ownerId: string, reference: Reference | null, language: CheckoutLanguage) {
  const url = checkoutUrl(language) + (returnedPayment().get('walletTest') === '1' ? '&walletTest=1' : '');
  window.history.replaceState({ ...window.history.state, watheqPayment: reference && { ...reference, ownerId } }, '', url);
}

function outcome(payment: PaymentStatus, reference: Reference) {
  if (payment.refundedMinor > 0 || payment.status === 'refunded') return 'refunded';
  if (payment.status === 'succeeded') {
    if (payment.environment === 'sandbox') return 'sandboxSuccess';
    if (payment.creditsGranted) return 'success';
  }
  if (payment.status === 'cancelled' || (payment.noOrder && (reference.cancelled || reference.callback === 'cancel'))) return 'cancelled';
  if (payment.noOrder && reference.callback === 'error') return 'walletError';
  if (payment.status === 'failed') return 'failed';
  if (payment.noOrder && payment.expired) return 'expired';
  return null;
}

const actionClass = 'inline-flex min-h-11 items-center rounded-xl bg-emerald-800 px-5 py-2.5 font-semibold text-white hover:bg-emerald-900 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ink-accent';
const linkClass = 'inline-flex min-h-11 items-center rounded-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink-accent';

function PaymentPanel({ ownerId, language, config }: { ownerId: string; language: CheckoutLanguage; config: PaymentConfig | null }) {
  const { t } = useTranslation();
  const { refetch } = useUserCredits();
  const [reference, setReference] = useState(() => readReference(ownerId));
  const [lookupError, setLookupError] = useState<'invalid' | 'error' | null>(null);
  const [invalidReturn] = useState(() => {
    const params = returnedPayment();
    return (params.has('payment') || params.has('paymentId')) && !reference;
  });
  const [supportsApplePay] = useState(() => {
    const wallet = (window as Window & { ApplePaySession?: { canMakePayments(): boolean } }).ApplePaySession;
    try { return wallet?.canMakePayments() === true; }
    catch { return false; }
  });
  const [showWallet, setShowWallet] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [formReady, setFormReady] = useState(false);
  const [startupError, setStartupError] = useState(false);
  const [result, setResult] = useState<PaymentStatus | null>(null);
  const [checkingLonger, setCheckingLonger] = useState(false);
  const hostRef = useRef<HTMLDivElement>(null);
  const createRequest = useRef<Promise<PaymentCheckout> | null>(null);
  const lastRefreshed = useRef<PaymentStatus | null>(null);
  const enabled = config?.enabled;
  const [express, setExpress] = useState(false);
  useEffect(() => {
    if (!enabled || !supportsApplePay) return;
    const controller = new AbortController();
    void paymentRequest({ action: 'wallet-access' }, controller.signal)
      .then(value => { if (!controller.signal.aborted) setExpress(value === true); })
      .catch(() => { if (!controller.signal.aborted) setExpress(false); });
    return () => controller.abort();
  }, [enabled, supportsApplePay]);


  useEffect(() => {
    if (reference || !createRequest.current) saveReference(ownerId, reference, language);
    sessionStorage.removeItem(returnStorageKey);
  }, [ownerId, reference, language]);

  useEffect(() => {
    const host = hostRef.current;
    if (!showWallet || reference || invalidReturn || !enabled || !host) return;
    let active = true;
    let finished = false;

    async function mountForm(container: HTMLDivElement) {
      const method = 'apple-pay' as const;
      createRequest.current ??= createPayment(language, method).catch((error: unknown) => {
        createRequest.current = null;
        throw error;
      });
      const { paymentId, sessionId } = await createRequest.current;
      if (!active) return;

      saveReference(ownerId, { paymentId, method }, language);
      const finish = (payload: unknown, callback: NonNullable<Reference['callback']>) => {
        if (!active || finished) return;
        finished = true;
        const orderId = z.object({ orderId: geideaGuid }).safeParse(payload).data?.orderId;
        const completed = { paymentId, orderId, method, callback };
        setResult(null);
        saveReference(ownerId, completed, language);
        setReference(completed);
      };

      const success = (payload: unknown) => finish(payload, 'success');
      const error = (payload: unknown) => finish(payload, 'error');
      const cancel = (payload: unknown) => finish(payload, 'cancel');
      try {
        const Checkout = await loadExpressCheckout();
        if (!active) return;
        const checkout = await new Checkout().create({
          sessionId, onSuccess: success, onError: error, onCancel: cancel,
        });
        if (!active) return;
        checkout.mount(`#${containerId}`);
        if (finished) return;
        const iframe = container.querySelector('iframe');
        if (!iframe) {
          setStartupError(true);
          return;
        }
        iframe.title = 'Apple Pay';
        setFormReady(true);
      } catch {
        if (active) setStartupError(true);
      }
    }

    void mountForm(host).catch(() => {
      if (active) setStartupError(true);
    });
    return () => {
      active = false;
      host.replaceChildren();
    };
  }, [attempt, showWallet, enabled, invalidReturn, language, ownerId, reference]);

  useEffect(() => {
    if (!reference) return;
    const controller = new AbortController();
    let nextCheck: number | undefined;
    let delay = 2000;
    let orderId = reference.orderId;
    const slowCheck = window.setTimeout(() => setCheckingLonger(true), 60000);

    async function check(payment: Reference) {
      try {
        const status = await readPaymentStatus(payment.paymentId, orderId, controller.signal);
        if (controller.signal.aborted) return;
        setResult(status);
        if (outcome(status, payment)) {
          window.clearTimeout(slowCheck);
          return;
        }
        // Reconcile legacy payments without reopening a second card form.
        const canResume = payment.method === 'apple-pay' && express && supportsApplePay;
        if (canResume && enabled && status.noOrder && status.sessionId && !payment.callback && payment.cancelled === undefined && !payment.orderId) {
          createRequest.current = Promise.resolve({ paymentId: payment.paymentId, sessionId: status.sessionId, environment: status.environment });
          setCheckingLonger(false);
          setShowWallet(true);
          setReference(null);
          return;
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof PaymentRequestError && error.status >= 400 && error.status < 500
          && ![408, 429].includes(error.status) && !(error.status === 409 && orderId)) {
          window.clearTimeout(slowCheck);
          setLookupError(error.status === 404 ? 'invalid' : 'error');
          return;
        }
        // A browser-supplied order hint may be stale. Fall back to Geidea's merchant reference lookup.
        orderId = undefined;
      }
      if (controller.signal.aborted) return;
      nextCheck = window.setTimeout(() => void check(payment), delay);
      delay = Math.min(delay * 2, 30000);
    }

    void check(reference);
    return () => {
      controller.abort();
      window.clearTimeout(nextCheck);
      window.clearTimeout(slowCheck);
    };
  }, [enabled, express, reference, supportsApplePay]);

  useEffect(() => {
    if (!result?.creditsGranted || result === lastRefreshed.current) return;
    lastRefreshed.current = result;
    void refetch();
  }, [result, refetch]);

  function retry() {
    if (!startupError) {
      createRequest.current = null;
      setShowWallet(false);
    }
    setFormReady(false);
    setStartupError(false);
    setResult(null);
    setCheckingLonger(false);
    setReference(null);
    setAttempt((previous) => previous + 1);
  }

  const finalStatus = reference && result ? outcome(result, reference) : null;
  const canRetry = enabled && ((!reference && startupError) || finalStatus === 'walletError' || finalStatus === 'failed' || finalStatus === 'cancelled' || finalStatus === 'expired');
  const statusMessage = lookupError ?? (invalidReturn ? 'invalid' : reference
    ? finalStatus ?? (checkingLonger ? 'pendingLonger' : 'pending')
    : !config ? 'loading' : !enabled ? 'disabled' : startupError ? 'walletUnavailable' : showWallet && !formReady ? 'loading' : null);
  const isSandbox = (result?.environment ?? config?.environment) === 'sandbox' && Boolean(enabled || result);

  return <>
    {isSandbox && <p className="rounded-lg bg-amber-100 p-3 text-sm text-amber-950 dark:bg-amber-900/40 dark:text-amber-100">{t('pricing.checkout.sandbox')}</p>}
    {enabled && !reference && !invalidReturn && !showWallet && <DirectCardForm language={language}
      onWallet={express && supportsApplePay ? () => setShowWallet(true) : undefined}
      remember={(paymentId, orderId) => saveReference(ownerId, { paymentId, orderId }, language)}
      onSubmitted={(paymentId, orderId) => setReference({ paymentId, orderId })} />}
    <div id={containerId} ref={hostRef} className="min-w-0 [&>iframe]:block [&>iframe]:max-w-full [&>iframe]:border-0" hidden={!formReady || Boolean(reference)} />
    <p role="status" className="empty:sr-only">{statusMessage && t(`pricing.checkout.${statusMessage}`, offerValues(language))}</p>
    {showWallet && startupError && !reference && <button type="button" className={linkClass} onClick={() => {
      setShowWallet(false);
      createRequest.current = null;
      setFormReady(false);
      setStartupError(false);
      saveReference(ownerId, null, language);
    }}>{t('pricing.card.useCard')}</button>}
    {canRetry && <button type="button" className={actionClass} onClick={retry}>{t('pricing.checkout.new')}</button>}
  </>;
}

export default function CheckoutPage() {
  const { t, i18n } = useTranslation();
  const { user, loading, signInWithGoogle } = useAuth();
  const config = usePaymentConfig();
  const [signInError, setSignInError] = useState(false);
  const language = i18n.resolvedLanguage?.startsWith('ar') || i18n.language?.startsWith('ar') ? 'ar' : 'en';
  const values = offerValues(language);
  const skyline = getSkylineUrls();
  const params = returnedPayment();
  const hasReturn = Boolean(params.get('payment') ?? params.get('paymentId'));

  async function signIn() {
    setSignInError(false);
    const intent = new URLSearchParams({ pack: PACK_ID, lang: language });
    for (const key of ['payment', 'paymentId', 'orderId', 'walletTest']) {
      const value = params.get(key);
      if (value) intent.set(key, value);
    }
    sessionStorage.setItem(returnStorageKey, '?' + intent);
    try {
      if (await signInWithGoogle({ intent: 'signin' })) return;
    } catch {
      // The provider can reject or return without a redirect.
    }
    sessionStorage.removeItem(returnStorageKey);
    setSignInError(true);
  }

  return (
    <main lang={language} dir={language === 'ar' ? 'rtl' : 'ltr'} className="relative isolate flex flex-1 items-center justify-center bg-emerald-950 px-3 py-5 text-ink sm:px-8 sm:py-10">
      <picture aria-hidden="true" className="pointer-events-none absolute inset-0 -z-20">
        <source media="(min-width: 768px)" srcSet={skyline.desktop} />
        <img src={skyline.mobile} alt="" className="h-full w-full object-cover" />
      </picture>
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 bg-emerald-950/50 md:bg-emerald-950/65" />
      <div className="grid w-full min-w-0 max-w-lg gap-4 rounded-2xl bg-surface-strong p-4 shadow-xl sm:p-6 md:max-w-6xl md:grid-cols-[minmax(0,1fr)_minmax(0,30rem)] md:items-center md:gap-12 md:bg-transparent md:p-0 md:shadow-none">
        <section className="min-w-0 space-y-1.5 md:space-y-4 md:text-white">
          <a href="/" onClick={() => sessionStorage.removeItem(returnStorageKey)} className={linkClass}>{t('pricing.checkout.back')}</a>
          <p className="text-xl font-bold md:text-4xl">{t('common.appName')}</p>
          <h1 className="sr-only">{t('pricing.title')}</h1>
          <p className="text-lg font-semibold md:text-4xl">{t('pricing.checkout.summary', values)}</p>
          <p className="text-sm text-ink-muted md:text-base md:text-white">{t('pricing.checkout.packNote')}</p>
        </section>
        <section aria-label={t('pricing.checkout.formTitle')} className="min-w-0 space-y-3 md:rounded-2xl md:bg-surface-strong md:p-5 md:shadow-xl">
          {params.has('pack') && params.get('pack') !== PACK_ID && !hasReturn ? <p role="status">{t('pricing.checkout.invalid')}</p>
            : loading ? <p role="status">{t('pricing.checkout.loading')}</p>
            : user ? <PaymentPanel key={user.id} ownerId={user.id} language={language} config={config} />
              : !config ? <p role="status">{t('pricing.checkout.loading')}</p>
                : config.enabled || hasReturn ? <button type="button" className={actionClass} onClick={() => void signIn()}>{t(hasReturn ? 'pricing.checkout.resume' : 'pricing.checkout.signIn', values)}</button>
                  : <p role="status">{t('pricing.checkout.disabled')}</p>}
          {signInError && <p role="alert">{t('pricing.checkout.signInError')}</p>}
          <footer className="flex flex-wrap gap-x-4 border-t border-line pt-1 text-sm text-ink-accent">
            <a className={linkClass} href={'/refund?lang=' + language}>{t('pricing.checkout.refundPolicy')}</a>
            <a className={linkClass} href={'/terms?lang=' + language}>{t('pricing.checkout.terms')}</a>
            <a className={linkClass} href={'/privacy?lang=' + language}>{t('pricing.checkout.privacy')}</a>
            <a className={linkClass} href="mailto:support@watheqai.app">{t('pricing.checkout.support')}</a>
          </footer>
        </section>
      </div>
    </main>
  );
}
