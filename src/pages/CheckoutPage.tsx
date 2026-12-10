import { checkoutUrl, offerValues, PACK_ID } from '@/lib/pricing/offer';
import { useCallback, useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/hooks/useAuth';
import { usePaymentConfig } from '@/hooks/usePaymentConfig';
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
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState<{ message: string; paymentId?: string } | null>(null);
  const [result, setResult] = useState<PaymentStatus | null>(null);
  const [checkingLonger, setCheckingLonger] = useState(false);
  const createRequest = useRef<Promise<PaymentCheckout> | null>(null);
  const lastRefreshed = useRef<PaymentStatus | null>(null);
  const enabled = config?.enabled;

  useEffect(() => {
    if (invalidReturn) return;
    saveReference(ownerId, reference, language);
    sessionStorage.removeItem(returnStorageKey);
  }, [ownerId, language, reference, invalidReturn]);

  useEffect(() => {
    if (!enabled || reference || invalidReturn) return;
    let active = true;
    // StrictMode and re-renders share the same purchase until an explicit retry.
    createRequest.current ??= createPayment(language);
    void createRequest.current.then(session => {
      if (!active) return;
      const saved = { paymentId: session.paymentId, method: 'redirect' as const };
      saveReference(ownerId, saved, language);
      setReference(saved);
      window.location.assign(session.checkoutUrl);
    }).catch((error: unknown) => {
      if (!active) return;
      const message = error instanceof PaymentRequestError && error.code === 'payment/email-unverified' ? 'verifyEmail' : 'error';
      setFailure({ message, paymentId: error instanceof PaymentRequestError ? error.paymentId : undefined });
    });
    return () => { active = false; };
  }, [attempt, enabled, invalidReturn, language, ownerId, reference]);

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
  }, [reference]);

  useEffect(() => {
    if (!result?.creditsGranted || result === lastRefreshed.current) return;
    lastRefreshed.current = result;
    void refetch();
  }, [result, refetch]);

  function retry() {
    createRequest.current = null;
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
    : !config ? 'loading' : !enabled ? 'disabled' : failure?.message ?? 'redirecting');
  const receipt = finalStatus === 'success';
  const paymentId = reference?.paymentId ?? failure?.paymentId;

  return <>
    <h1 className="text-2xl font-semibold">{t(receipt ? 'pricing.checkout.receipt' : 'pricing.checkout.statusTitle')}</h1>
    <p role="status">{t(`pricing.checkout.${statusMessage}`, offerValues(language))}</p>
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
    <main lang={language} dir={language === 'ar' ? 'rtl' : 'ltr'} className="mx-auto w-full max-w-lg space-y-5 px-4 py-10 text-ink">
      {invalidPack ? <p role="status">{t('pricing.checkout.invalid')}</p>
        : loading ? <p role="status">{t('pricing.checkout.loading')}</p>
        : user ? <PaymentPanel key={user.id} ownerId={user.id} language={language} config={config} />
        : canSignIn && (signInError || returningFromSignIn) ? <button type="button" className={actionClass} onClick={() => void signIn()}>{t(hasReturn ? 'pricing.checkout.resume' : 'pricing.checkout.signIn', values)}</button>
        : <p role="status">{t(!config || canSignIn ? 'pricing.checkout.loading' : 'pricing.checkout.disabled')}</p>}
      {signInError && <p role="alert">{t('pricing.checkout.signInError')}</p>}
      <a href={'/'+language+'/pricing'} onClick={() => sessionStorage.removeItem(returnStorageKey)} className={linkClass}>{t('pricing.title')}</a>
      <footer className="flex flex-wrap gap-x-4 border-t border-line pt-1 text-sm text-ink-accent">
        <a className={linkClass} href={'/refund?lang=' + language}>{t('pricing.checkout.refundPolicy')}</a>
        <a className={linkClass} href={'/terms?lang=' + language}>{t('pricing.checkout.terms')}</a>
        <a className={linkClass} href={'/privacy?lang=' + language}>{t('pricing.checkout.privacy')}</a>
        <a className={linkClass} href="mailto:support@watheqai.app">{t('pricing.checkout.support')}</a>
      </footer>
    </main>
  );
}
