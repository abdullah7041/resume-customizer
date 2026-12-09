import { StrictMode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { auth, config, createPayment, readPaymentStatus, refetch, loadExpressCheckout, paymentRequest, loadHostedCheckout } = vi.hoisted(() => ({
  auth: vi.fn(), config: vi.fn(), createPayment: vi.fn(), readPaymentStatus: vi.fn(), refetch: vi.fn(), loadExpressCheckout: vi.fn(), paymentRequest: vi.fn(), loadHostedCheckout: vi.fn(),
}));
vi.mock('@/hooks/useAuth', () => ({ useAuth: auth }));
vi.mock('@/hooks/usePaymentConfig', () => ({ usePaymentConfig: config }));
vi.mock('@/hooks/useUserCredits', () => ({ useUserCredits: () => ({ refetch }) }));
vi.mock('@/services/supabase', () => ({ supabase: {} }));
vi.mock('@/services/payments', async (original) => ({
  ...await original<typeof import('@/services/payments')>(), createPayment, readPaymentStatus, paymentRequest,
}));
vi.mock('@/services/geideaCheckout', () => ({ loadExpressCheckout, loadHostedCheckout }));
vi.mock('react-i18next', async () => {
  const { default: en } = await import('@/locales/en/pricing.json');
  return {
    useTranslation: () => ({
      t: (key: string, values: Record<string, string> = {}) => {
        const part = key.split('.').at(-1) as keyof typeof en.pricing.checkout;
        return (en.pricing.checkout[part] ?? key).replace(/\{\{(\w+)\}\}/g, (_, name) => values[name]);
      },
      i18n: { language: 'en' },
    }),
  };
});
import CheckoutPage from '@/pages/CheckoutPage';
import { getPaymentConfig, PaymentRequestError } from '@/services/payments';

const mountWallet = (selector: string) => document.querySelector(selector)?.append(document.createElement('iframe'));
const paymentId = '00000000-0000-4000-8000-000000000001';
const pending = { paymentId, status: 'pending', environment: 'live', creditsGranted: false, refundedMinor: 0 };
const successMessage = '100 credits have been added to your account.';

afterEach(() => vi.unstubAllGlobals());
beforeEach(() => {
  vi.stubGlobal('ApplePaySession', { canMakePayments: () => true });
  vi.clearAllMocks();
  paymentRequest.mockResolvedValue(true);
  window.history.replaceState({}, '', '/checkout?walletTest=1');
  sessionStorage.clear();
  auth.mockReturnValue({ user: { id: 'user' }, loading: false, signInWithGoogle: vi.fn() });
  config.mockReturnValue({ enabled: true, priceSar: 29, credits: 100, environment: 'live' });
  refetch.mockResolvedValue(undefined);
  readPaymentStatus.mockResolvedValue(pending);
});

describe('customer checkout', () => {
  it('rejects a mistyped card number before opening bank verification or creating a purchase', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    try {
      render(<CheckoutPage />);
      const number = await screen.findByLabelText('pricing.card.number');
      fireEvent.change(number, { target: { value: '4111 1111 1111 1112' } });
      fireEvent.submit(number.closest('form')!);
      expect(screen.getByRole('alert')).toHaveTextContent('pricing.card.invalidNumber');
      expect(open).not.toHaveBeenCalled();
      expect(createPayment).not.toHaveBeenCalled();
    } finally { open.mockRestore(); }
  });

  it.each(['initiate', 'authenticate', 'cancel', 'lost-pay-response'])('reconciles or reports a safe next step at %s', async scenario => {
    const bank = { closed: false, close: vi.fn(), document: document.implementation.createHTMLDocument() };
    const open = vi.spyOn(window, 'open').mockReturnValue(bank as unknown as Window);
    const actions: string[] = [];
    createPayment.mockResolvedValue({ paymentId, sessionId: paymentId, environment: 'sandbox' });
    readPaymentStatus.mockResolvedValue(pending);
    paymentRequest.mockImplementation(async ({ action }: { action: string }) => {
      if (action === 'wallet-access') return false;
      actions.push(action);
      if (action === scenario || action === 'pay') throw new Error('Fixture failure');
      if (scenario === 'cancel') bank.closed = true;
      return action === 'initiate' ? { orderId: paymentId, methodHtml: null } : { challengeHtml: null };
    });
    try {
      render(<CheckoutPage />);
      const number = await screen.findByLabelText('pricing.card.number');
      fireEvent.change(number, { target: { value: '4111 1111 1111 1111' } });
      fireEvent.submit(number.closest('form')!);
      expect(bank.document.body.textContent).toBe('pricing.card.preparing');
      if (scenario === 'lost-pay-response') {
        await waitFor(() => expect(readPaymentStatus).toHaveBeenCalled());
        expect(actions).toEqual(['initiate', 'authenticate', 'pay']);
        expect(screen.queryByLabelText('pricing.card.number')).toBeNull();
      } else {
        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent(scenario === 'cancel' ? 'pricing.card.interrupted' : 'pricing.card.' + scenario + 'Error');
        expect(alert).toHaveTextContent(paymentId);
        expect(actions).not.toContain('pay');
      }
    } finally { open.mockRestore(); }
  });

  it('disables new purchases when the public configuration cannot be loaded', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    await expect(getPaymentConfig()).resolves.toMatchObject({ enabled: false });
  });

  it.each(['/checkout', '/checkout?walletTest=1'])('shows only the Watheq form when Express is unavailable at %s', async path => {
    window.history.replaceState({}, '', path);
    paymentRequest.mockResolvedValue(false);
    render(<CheckoutPage />);
    await waitFor(() => expect(paymentRequest).toHaveBeenCalledWith({ action: 'wallet-access' }, expect.anything()));
    expect(screen.getAllByLabelText('pricing.card.number')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'pricing.card.hosted' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'pricing.card.wallet' })).toBeNull();
    expect(createPayment).not.toHaveBeenCalled();
    expect(loadHostedCheckout).not.toHaveBeenCalled();
  });

  it('opens only the embedded Apple Pay wallet on the standard checkout URL', async () => {
    window.history.replaceState({}, '', '/checkout?pack=extra-100&lang=en');
    createPayment.mockResolvedValue({ paymentId, sessionId: paymentId });
    loadExpressCheckout.mockResolvedValue(class { async create() { return { mount: mountWallet }; } });
    render(<CheckoutPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'pricing.card.wallet' }));
    expect(await screen.findByTitle('Apple Pay')).toBeVisible();
    expect(createPayment).toHaveBeenCalledExactlyOnceWith('en', 'apple-pay');
    expect(loadHostedCheckout).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('pricing.card.number')).toBeNull();
  });

  it.each([undefined, { canMakePayments: () => false }])('keeps card checkout available on unsupported devices', async (wallet) => {
    vi.stubGlobal('ApplePaySession', wallet);
    render(<CheckoutPage />);
    expect(await screen.findByLabelText('pricing.card.number')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'pricing.card.wallet' })).toBeNull();
    expect(createPayment).not.toHaveBeenCalled();
    expect(loadExpressCheckout).not.toHaveBeenCalled();
  });

  it('mounts one embedded session and resumes automatic confirmation after reload', async () => {
    const sessionId = '00000000-0000-4000-8000-000000000002';
    let finish: (response: unknown) => void = () => {};
    const mount = vi.fn((selector: string) => document.querySelector(selector)?.append(document.createElement('iframe')));
    const create = vi.fn(async (options: { sessionId: string; onSuccess: typeof finish }) => {
      finish = options.onSuccess;
      return { mount };
    });
    loadExpressCheckout.mockResolvedValue(class { create = create; });
    createPayment.mockResolvedValue({ paymentId, sessionId, environment: 'live' });

    const view = render(<StrictMode><CheckoutPage /></StrictMode>);
    expect(await screen.findByLabelText('pricing.card.number')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Back to Watheq' })).toHaveAttribute('href', '/');
    expect(createPayment).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'pricing.card.wallet' }));
    expect(createPayment).toHaveBeenCalledExactlyOnceWith('en', 'apple-pay');
    await waitFor(() => expect(screen.getByTitle('Apple Pay')).toBeVisible());
    expect(screen.queryByRole('button', { name: 'pricing.card.useCard' })).toBeNull();
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ sessionId }));
    expect(mount).toHaveBeenCalledWith('#watheq-payment-form');
    expect(createPayment).toHaveBeenCalledExactlyOnceWith('en', 'apple-pay');

    act(() => finish({ responseCode: '000' }));
    expect(await screen.findByText('We’re confirming your payment. This page will update when we have a result.')).toBeInTheDocument();
    expect(screen.queryByText(successMessage)).not.toBeInTheDocument();
    expect(refetch).not.toHaveBeenCalled();

    view.unmount();
    readPaymentStatus.mockResolvedValue({ ...pending, status: 'succeeded', creditsGranted: true });
    render(<CheckoutPage />);
    expect(await screen.findByText(successMessage)).toBeInTheDocument();
    expect(createPayment).toHaveBeenCalledTimes(1);
    expect(location.search).toBe('?pack=extra-100&lang=en&walletTest=1');
  });

  it('reopens the same unpaid session after refresh', async () => {
    const sessionId = '00000000-0000-4000-8000-000000000002';
    window.history.replaceState({ watheqPayment: { ownerId: 'user', paymentId, method: 'apple-pay' } }, '', '/checkout?walletTest=1');
    readPaymentStatus.mockResolvedValue({ ...pending, noOrder: true, expired: false, sessionId });
    const create = vi.fn(async () => ({ mount: mountWallet }));
    loadExpressCheckout.mockResolvedValue(class { create = create; });
    render(<CheckoutPage />);
    await waitFor(() => expect(screen.getByTitle('Apple Pay')).toBeVisible());
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ sessionId }));
    expect(createPayment).not.toHaveBeenCalled();
  });

  it.each(['hosted', undefined])('reconciles without reopening a hosted form (saved method %s)', async method => {
    window.history.replaceState({ watheqPayment: { ownerId: 'user', paymentId, method } }, '', method ? '/checkout?walletTest=1' : '/checkout');
    readPaymentStatus.mockResolvedValue({ ...pending, noOrder: true, sessionId: paymentId });
    await act(async () => { render(<CheckoutPage />); });
    expect(readPaymentStatus).toHaveBeenCalled();
    expect(loadHostedCheckout).not.toHaveBeenCalled();
    expect(document.querySelector('iframe')).toBeNull();
    expect(loadExpressCheckout).not.toHaveBeenCalled();
    expect(createPayment).not.toHaveBeenCalled();
  });

  it('keeps an ambiguous legacy trial session in reconciliation', async () => {
    window.history.replaceState({ watheqPayment: { ownerId: 'user', paymentId } }, '', '/checkout?walletTest=1');
    readPaymentStatus.mockResolvedValue({ ...pending, noOrder: true, sessionId: paymentId });
    render(<CheckoutPage />);
    await waitFor(() => expect(readPaymentStatus).toHaveBeenCalled());
    expect(screen.getByText('We’re confirming your payment. This page will update when we have a result.')).toBeVisible();
    expect(loadHostedCheckout).not.toHaveBeenCalled();
    expect(loadExpressCheckout).not.toHaveBeenCalled();
  });

  it('offers another method only after a wallet error reconciles to no order', async () => {
    let fail!: (payload: unknown) => void;
    let reconcile!: (status: typeof pending & { noOrder: boolean }) => void;
    loadExpressCheckout.mockResolvedValue(class {
      async create(options: { onError: typeof fail }) { fail = options.onError; return { mount: mountWallet }; }
    });
    createPayment.mockResolvedValue({ paymentId, sessionId: paymentId });
    readPaymentStatus.mockImplementation(() => new Promise(resolve => { reconcile = resolve; }));
    render(<CheckoutPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'pricing.card.wallet' }));
    await screen.findByTitle('Apple Pay');
    act(() => fail({}));
    await waitFor(() => expect(readPaymentStatus).toHaveBeenCalled());
    expect(window.history.state.watheqPayment).toMatchObject({ paymentId, method: 'apple-pay', callback: 'error' });
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.queryByLabelText('pricing.card.number')).toBeNull();
    await act(async () => reconcile({ ...pending, noOrder: true }));
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByLabelText('pricing.card.number')).toBeVisible();
    expect(createPayment).toHaveBeenCalledTimes(1);
  });

  it('retries an SDK startup failure with the original unpaid session', async () => {
    const sessionId = '00000000-0000-4000-8000-000000000002';
    createPayment.mockResolvedValue({ paymentId, sessionId, environment: 'live' });
    loadExpressCheckout.mockResolvedValueOnce(class { create() { throw new Error('SDK unavailable'); } })
      .mockResolvedValueOnce(class { async create() { return { mount: mountWallet }; } });
    render(<CheckoutPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'pricing.card.wallet' }));
    expect(await screen.findByRole('button', { name: 'pricing.card.useCard' })).toBeVisible();
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByTitle('Apple Pay')).toBeVisible());
    expect(createPayment).toHaveBeenCalledTimes(1);
    expect(readPaymentStatus).not.toHaveBeenCalled();
  });

  it('shows the missing purchase message for a permanent lookup failure', async () => {
    window.history.replaceState({}, '', `/checkout?payment=${paymentId}`);
    readPaymentStatus.mockRejectedValue(new PaymentRequestError(404, 'payment/not-found', 'Payment not found'));
    render(<CheckoutPage />);
    expect(await screen.findByText(/couldn’t find this payment/i)).toBeVisible();
    expect(createPayment).not.toHaveBeenCalled();
  });

  it('does not trust a success query string', async () => {
    window.history.replaceState({}, '', `/checkout?payment=${paymentId}&responseCode=000`);
    render(<CheckoutPage />);
    await waitFor(() => expect(readPaymentStatus).toHaveBeenCalled());
    expect(screen.queryByText(successMessage)).not.toBeInTheDocument();
    expect(refetch).not.toHaveBeenCalled();
  });

  it.each([true, false])('reconciles an existing payment when purchases are enabled=%s', async enabled => {
    config.mockReturnValue({ enabled, priceSar: 29, credits: 100, environment: 'live' });
    window.history.replaceState({}, '', `/checkout?payment=${paymentId}`);
    readPaymentStatus.mockResolvedValue({ ...pending, status: 'succeeded', creditsGranted: true });
    render(<CheckoutPage />);
    expect(await screen.findByText(successMessage)).toBeInTheDocument();
    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));
  });

  it('does not claim the original grant after a partial refund', async () => {
    window.history.replaceState({}, '', `/checkout?payment=${paymentId}`);
    readPaymentStatus.mockResolvedValue({ ...pending, status: 'succeeded', creditsGranted: true, refundedMinor: 100 });
    render(<CheckoutPage />);
    expect(await screen.findByText('A refund was recorded for this payment. Check your current credit balance.')).toBeInTheDocument();
    expect(screen.queryByText(successMessage)).not.toBeInTheDocument();
  });

  it('confirms a verified sandbox payment without claiming credits were granted', async () => {
    window.history.replaceState({}, '', `/checkout?payment=${paymentId}`);
    readPaymentStatus.mockResolvedValue({ ...pending, status: 'succeeded', environment: 'sandbox' });
    render(<CheckoutPage />);
    expect(await screen.findByText('Test payment verified. No spendable credits were added.')).toBeInTheDocument();
    expect(screen.queryByText(successMessage)).not.toBeInTheDocument();
    expect(refetch).not.toHaveBeenCalled();
  });

  it('limits the saved sign-in intent to the selected offer and locale', () => {
    window.history.replaceState({}, '', '/checkout?lang=en&pack=extra-100&price=1&return=https://example.org');
    auth.mockReturnValue({ user: null, loading: false, signInWithGoogle: vi.fn().mockResolvedValue('oauth') });
    render(<CheckoutPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to buy 100 credits' }));
    expect(sessionStorage.getItem('watheq:checkoutReturn')).toBe('?pack=extra-100&lang=en');
    expect(screen.getByText(/100 extra credits · Total to pay/)).toBeVisible();
    expect(createPayment).not.toHaveBeenCalled();
  });

  it('lets a signed-out customer leave a cancelled OAuth return', () => {
    auth.mockReturnValue({ user: null, loading: false });
    window.history.replaceState({}, '', '/');
    sessionStorage.setItem('watheq:checkoutReturn', '?pack=extra-100&lang=en');
    render(<CheckoutPage />);
    fireEvent.click(screen.getByRole('link', { name: 'Back to Watheq' }));
    expect(sessionStorage.getItem('watheq:checkoutReturn')).toBeNull();
  });

  it('rejects an unknown pack before checkout', () => {
    window.history.replaceState({}, '', '/checkout?pack=wrong');
    render(<CheckoutPage />);
    expect(screen.getByRole('status')).toHaveTextContent('couldn’t find this payment');
    expect(screen.queryByLabelText('pricing.card.number')).toBeNull();
  });

  it.each([['failed', 'The payment was declined.'], ['cancelled', 'Payment cancelled.']])(
    'retains the selected offer on a %s return without granting credits', async (status, message) => {
      window.history.replaceState({}, '', '/checkout?lang=en&pack=extra-100&payment=' + paymentId);
      readPaymentStatus.mockResolvedValue({ ...pending, status });
      render(<CheckoutPage />);
      expect(await screen.findByText(message)).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByLabelText('pricing.card.number')).toBeVisible();
      expect(location.search).toBe('?pack=extra-100&lang=en');
      expect(refetch).not.toHaveBeenCalled();
      expect(createPayment).not.toHaveBeenCalled();
    }
  );

  it('requires sign-in to create a new checkout', () => {
    auth.mockReturnValue({ user: null, loading: false });
    render(<CheckoutPage />);
    expect(screen.getByRole('button', { name: 'Sign in to buy 100 credits' })).toBeInTheDocument();
    expect(createPayment).not.toHaveBeenCalled();
  });

  it('prevents new checkout creation while disabled', async () => {
    config.mockReturnValue({ enabled: false, environment: 'sandbox' });
    render(<CheckoutPage />);
    expect(await screen.findByText('Credit purchases are currently unavailable.')).toBeInTheDocument();
    expect(loadExpressCheckout).not.toHaveBeenCalled();
    expect(createPayment).not.toHaveBeenCalled();
  });
});
