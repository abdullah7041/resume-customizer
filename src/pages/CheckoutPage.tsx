import { checkoutUrl, offerValues, PACK_ID } from '@/lib/pricing/offer';
import { useCallback, useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/hooks/useAuth';
import { usePaymentConfig } from '@/hooks/usePaymentConfig';
import { getSkylineUrls } from '@/lib/assets';
import { loadGeideaCheckout } from '@/services/geideaCheckout';
import { useUserCredits } from '@/hooks/useUserCredits';
import { createPayment, geideaGuid, hostedCheckoutUrl, PaymentRequestError, readPaymentStatus } from '@/services/payments';
import type { PaymentCheckout, PaymentConfig, PaymentStatus } from '@/types/payments';


const returnStorageKey = 'watheq:checkoutReturn';
const referenceSchema = z.object({
  paymentId: z.uuid(),
  orderId: geideaGuid.optional(),
  cancelled: z.boolean().optional(), // Older history entries store the SDK callback here.
  method: z.enum(['apple-pay', 'hosted', 'redirect']).optional(),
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
  const orderId = geideaGuid.safeParse(params.get('orderId') ?? params.get('?orderId')).data;
  const saved = window.history.state?.watheqPayment;
  const owned = saved?.ownerId === ownerId ? saved : null;
  const value = paymentId
    ? { ...(owned?.paymentId === paymentId ? owned : {}), paymentId, ...(orderId && { orderId }) }
    : owned;
  return referenceSchema.safeParse(value).data ?? null;
}

function saveReference(ownerId: string, reference: Reference | null, language: CheckoutLanguage) {
  const url = checkoutUrl(language) + (reference ? '&payment=' + reference.paymentId : '');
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
  const hostRef = useRef<HTMLDivElement>(null);
  const [formReady, setFormReady] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState<{ message: string; paymentId?: string } | null>(null);
  const [result, setResult] = useState<PaymentStatus | null>(null);
  const [checkingLonger, setCheckingLonger] = useState(false);
  const createRequest = useRef<Promise<PaymentCheckout> | null>(null);
  const lastRefreshed = useRef<PaymentStatus | null>(null);
  const enabled = config?.enabled;
  const formTitle = t('pricing.checkout.formTitle');

  useEffect(() => {
    if (invalidReturn) return;
    if (reference || !createRequest.current) saveReference(ownerId, reference, language);
    sessionStorage.removeItem(returnStorageKey);
  }, [ownerId, language, reference, invalidReturn]);

  useEffect(() => {
    const host = hostRef.current;
    if (!enabled || reference || invalidReturn || !host) return;
    let active = true;
    let finished = false;
    let paymentId: string | undefined;
    let observer: MutationObserver | undefined;
    let frameTimeout: number | undefined;
    async function mount(container: HTMLDivElement) {
      createRequest.current ??= createPayment(language).catch((error: unknown) => {
        createRequest.current = null;
        throw error;
      });
      const session = await createRequest.current;
      if (!active) return;
      paymentId = session.paymentId;
      const saved = { paymentId: session.paymentId, method: 'hosted' as const };
      saveReference(ownerId, saved, language);
      const Checkout = await loadGeideaCheckout();
      if (!active) return;
      const finish = (callback: NonNullable<Reference['callback']>, payload: unknown) => {
        if (!active || finished) return;
        finished = true;
        const orderId = z.object({ orderId: geideaGuid }).safeParse(payload).data?.orderId;
        const completed = { ...saved, callback, orderId };
        saveReference(ownerId, completed, language);
        setReference(completed);
      };
      const checkout = new Checkout(data => finish('success', data), data => finish('error', data), data => finish('cancel', data));
      function onFrameInserted() {
        const frame = container.querySelector('iframe');
        if (!frame || !active || finished) return;
        frame.title = formTitle;
        observer?.disconnect();
        window.clearTimeout(frameTimeout);
        setFormReady(true);
      }
      observer = new MutationObserver(onFrameInserted);
      observer.observe(container, { childList: true, subtree: true });
      frameTimeout = window.setTimeout(() => {
        observer?.disconnect();
        if (active && !finished) setFailure({ message: 'formUnavailable', paymentId });
      }, 12000);
      checkout.startPayment(session.sessionId, null, container.id);
      onFrameInserted();
    }
    void mount(host).catch((error: unknown) => {
      if (!active) return;
      observer?.disconnect();
      window.clearTimeout(frameTimeout);
      const message = error instanceof PaymentRequestError && error.code === 'payment/email-unverified'
        ? 'verifyEmail' : paymentId ? 'formUnavailable' : 'sessionUnavailable';
      setFailure({ message, paymentId: paymentId ?? (error instanceof PaymentRequestError ? error.paymentId : undefined) });
    });
    return () => {
      active = false;
      observer?.disconnect();
      window.clearTimeout(frameTimeout);
      host.replaceChildren();
    };
  }, [attempt, enabled, invalidReturn, language, ownerId, reference, formTitle]);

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
        if (enabled && payment.method === 'hosted' && !payment.callback && !payment.orderId && status.noOrder && status.sessionId) {
          createRequest.current = Promise.resolve({ paymentId: payment.paymentId, sessionId: status.sessionId,
            checkoutUrl: hostedCheckoutUrl(status.sessionId), environment: status.environment });
          setFormReady(false);
          setResult(null);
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
  }, [reference, enabled]);

  useEffect(() => {
    if (!result?.creditsGranted || result === lastRefreshed.current) return;
    lastRefreshed.current = result;
    void refetch();
  }, [result, refetch]);

  function retry() {
    if (!failure) createRequest.current = null;
    setFormReady(false);
    setFailure(null);
    setLookupError(null);
    setResult(null);
    setCheckingLonger(false);
    setReference(null);
    setAttempt((previous) => previous + 1);
  }

  const finalStatus = reference && result ? outcome(result, reference) : null;
  const canRetry = enabled && (failure || ['failed', 'cancelled', 'expired', 'walletError'].includes(finalStatus ?? ''));
  const statusMessage = lookupError ?? (invalidReturn ? 'invalid' : reference
    ? finalStatus ?? (checkingLonger ? 'pendingLonger' : 'pending')
    : !config ? 'loading' : !enabled ? 'disabled' : failure?.message ?? (formReady ? null : 'loading'));
  const receipt = finalStatus === 'success';
  const paymentId = reference?.paymentId ?? failure?.paymentId;

  return <>
    <h2 className="text-xl font-semibold">{t(receipt ? 'pricing.checkout.receipt' : reference || failure ? 'pricing.checkout.statusTitle' : 'pricing.checkout.formTitle')}</h2>
    <div ref={hostRef} id="watheq-payment-form" hidden={Boolean(reference) || Boolean(failure)}
      className="min-w-0 [&>iframe]:block [&>iframe]:max-w-full [&>iframe]:border-0" />
    {statusMessage && <p role="status">{t(`pricing.checkout.${statusMessage}`, offerValues(language))}</p>}
    {receipt && <p>{t('pricing.checkout.paid', offerValues(language))}</p>}
    {(receipt || finalStatus === 'refunded') && result?.accountBalance !== undefined &&
      <p>{t('pricing.checkout.balance', { balance: new Intl.NumberFormat(language === 'ar' ? 'ar-SA-u-nu-arab' : 'en').format(result.accountBalance) })}</p>}
    {paymentId && <p>{t('pricing.checkout.reference')} <bdi dir="ltr" className="break-all">{paymentId}</bdi></p>}
    {enabled && !finalStatus && reference?.method === 'redirect' && result?.noOrder && result.sessionId &&
      <a className={actionClass} href={hostedCheckoutUrl(result.sessionId)}>{t('pricing.checkout.resumeHosted')}</a>}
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
  const authStarted = useRef(false);
  const params = returnedPayment();
  const hasReturn = Boolean(params.get('payment') ?? params.get('paymentId'));

  const signIn = useCallback(async () => {
    authStarted.current = true;
    const intentParams = returnedPayment();
    setSignInError(false);
    const intent = new URLSearchParams({ pack: PACK_ID, lang: language });
    for (const key of ['payment', 'paymentId', 'orderId']) {
      const value = intentParams.get(key);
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
  }, [language, signInWithGoogle]);

  const invalidPack = params.has('pack') && params.get('pack') !== PACK_ID && !hasReturn;
  const [returningFromSignIn] = useState(() => Boolean(sessionStorage.getItem(returnStorageKey)));
  const canSignIn = !invalidPack && (hasReturn || config?.enabled);
  // A cancelled OAuth return offers a manual retry instead of restarting OAuth.
  useEffect(() => {
    if (loading || user || !canSignIn || authStarted.current || sessionStorage.getItem(returnStorageKey)) return;
    authStarted.current = true;
    void signIn();
  }, [loading, user, canSignIn, signIn]);

  return (
    <main lang={language} dir={language === 'ar' ? 'rtl' : 'ltr'} className="relative isolate flex flex-1 items-center justify-center bg-emerald-950 px-3 min-h-screen py-5 text-ink sm:px-8 sm:py-10">
      <picture aria-hidden="true" className="pointer-events-none absolute inset-0 -z-20">
        <source media="(min-width: 768px)" srcSet={skyline.desktop} />
        <img src={skyline.mobile} alt="" className="h-full w-full object-cover" />
      </picture>
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 bg-emerald-950/50 md:bg-emerald-950/65" />
      <div className="grid w-full min-w-0 max-w-lg gap-4 rounded-2xl p-1 sm:p-3 md:max-w-6xl md:grid-cols-[minmax(0,1fr)_minmax(0,30rem)] md:items-center md:gap-12 md:bg-transparent md:p-0 md:shadow-none">
        <section className="min-w-0 space-y-2 px-2 text-white md:space-y-4">
          <p className="text-xl font-bold md:text-3xl">{t('common.appName')}</p>
          <h1 className="text-2xl font-bold text-white md:text-4xl">{t('pricing.checkout.summary', values)}</h1>
          <p>{t('pricing.checkout.packNote')}</p>
        </section>
        <section className="min-w-0 space-y-4 rounded-2xl bg-surface-strong p-4 shadow-xl sm:p-6">
          {invalidPack ? <p role="status">{t('pricing.checkout.invalid')}</p>
            : loading ? <p role="status">{t('pricing.checkout.loading')}</p>
            : user ? <PaymentPanel key={user.id} ownerId={user.id} language={language} config={config} />
            : canSignIn && (signInError || returningFromSignIn) ? <button type="button" className={actionClass} onClick={() => void signIn()}>{t(hasReturn ? 'pricing.checkout.resume' : 'pricing.checkout.signIn', values)}</button>
            : <p role="status">{t(!config || canSignIn ? 'pricing.checkout.loading' : 'pricing.checkout.disabled')}</p>}
          {signInError && <p role="alert">{t('pricing.checkout.signInError')}</p>}
          <div><a href={'/'+language+'/pricing'} onClick={() => sessionStorage.removeItem(returnStorageKey)} className={linkClass}>{t('pricing.title')}</a></div>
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
