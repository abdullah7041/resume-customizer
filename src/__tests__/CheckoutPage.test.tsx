import { StrictMode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { sdk, auth, config, createPayment, readPaymentStatus, refetch } = vi.hoisted(() => ({
  sdk: vi.fn(), auth: vi.fn(), config: vi.fn(), createPayment: vi.fn(), readPaymentStatus: vi.fn(), refetch: vi.fn(),
}));
vi.mock('@/services/geideaCheckout', () => ({ loadGeideaCheckout: sdk }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: auth }));
vi.mock('@/hooks/usePaymentConfig', () => ({ usePaymentConfig: config }));
vi.mock('@/hooks/useUserCredits', () => ({ useUserCredits: () => ({ refetch }) }));
vi.mock('@/services/supabase', () => ({ supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 'fixture' } } }) } } }));
vi.mock('@/services/payments', async (original) => ({
  ...await original<typeof import('@/services/payments')>(), createPayment, readPaymentStatus,
}));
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

const paymentId = '00000000-0000-4000-8000-000000000001';
const pending = { paymentId, status: 'pending', environment: 'live', creditsGranted: false, refundedMinor: 0 };
const successMessage = '100 credits have been added to your account.';

afterEach(() => vi.unstubAllGlobals());
beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState({}, '', '/checkout?pack=extra-100&lang=en');
  sessionStorage.clear();
  auth.mockReturnValue({ user: { id: 'user' }, loading: false, signInWithGoogle: vi.fn() });
  config.mockReturnValue({ enabled: true, priceSar: 29, credits: 100, environment: 'live' });
  createPayment.mockImplementation(() => new Promise(() => {}));
  refetch.mockResolvedValue(undefined);
  readPaymentStatus.mockResolvedValue(pending);
});

describe('customer checkout', () => {
  it.each(['https://example.invalid/payment', 'https://www.ksamerchant.geidea.net/hpp/checkout/?00000000-0000-4000-8000-000000000099'])('rejects a mismatched hosted destination', async checkoutUrl => {
    const service = await vi.importActual<typeof import('@/services/payments')>('@/services/payments');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ paymentId, sessionId: paymentId, environment: 'sandbox', checkoutUrl })));
    await expect(service.createPayment('ar')).rejects.toThrow();
  });

  it.each(['success', 'cancel', 'error'] as const)('embeds one hosted form and verifies the %s callback', async outcome => {
    const session = { paymentId, sessionId: paymentId, environment: 'sandbox', checkoutUrl: 'https://www.ksamerchant.geidea.net/hpp/checkout/?' + paymentId };
    createPayment.mockResolvedValue(session);
    let finish!: (data: unknown) => void;
    sdk.mockResolvedValue(class {
      constructor(success: typeof finish, error: typeof finish, cancel: typeof finish) { finish = { success, error, cancel }[outcome]; }
      startPayment(id: string, options: null, container: string) {
        expect(id).toBe(paymentId);
        // Insert after startPayment returns, before happy-dom can collect its weak observer callback.
        queueMicrotask(() => document.getElementById(container)?.append(document.createElement('iframe')));
      }
    });
    readPaymentStatus.mockResolvedValue({ ...pending, noOrder: true });
    render(<StrictMode><CheckoutPage /></StrictMode>);
    expect(await screen.findByTitle('Secure payment with Watheq')).toBeVisible();
    expect(document.querySelectorAll('iframe')).toHaveLength(1);
    expect(document.querySelector('main input')).toBeNull();
    expect(document.querySelector('picture source')).toBeTruthy();
    expect(location.search).toContain('payment=' + paymentId);
    expect(createPayment).toHaveBeenCalledTimes(1);
    act(() => finish({ orderId: paymentId }));
    await waitFor(() => expect(readPaymentStatus).toHaveBeenCalledWith(paymentId, paymentId, expect.any(AbortSignal)));
    expect(document.querySelector('iframe')).toBeNull();
    expect(screen.queryByText(successMessage)).toBeNull();
    expect(createPayment).toHaveBeenCalledTimes(1);
  });

  it('reopens an unpaid hosted session after refresh without creating a purchase', async () => {
    window.history.replaceState({ watheqPayment: { ownerId: 'user', paymentId, method: 'hosted' } }, '', '/checkout?payment=' + paymentId);
    readPaymentStatus.mockResolvedValue({ ...pending, noOrder: true, sessionId: paymentId });
    sdk.mockResolvedValue(class {
      startPayment(id: string, _options: null, container: string) {
        expect(id).toBe(paymentId);
        document.getElementById(container)!.append(document.createElement('iframe'));
      }
    });
    render(<CheckoutPage />);
    expect(await screen.findByTitle('Secure payment with Watheq')).toBeVisible();
    expect(createPayment).not.toHaveBeenCalled();
  });

  it('shows the purchase reference on session creation failure without opening a form', async () => {
    createPayment.mockRejectedValue(new PaymentRequestError(502, 'payment/provider-unavailable', 'fixture failure', paymentId));
    render(<CheckoutPage />);
    expect(await screen.findByText(/Geidea checkout could not start/)).toBeVisible();
    expect(screen.getByText(paymentId)).toBeVisible();
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('reconciles a legacy wallet payment after reload without starting a purchase', async () => {
    window.history.replaceState({ watheqPayment: { ownerId: 'user', paymentId, method: 'apple-pay' } }, '', '/checkout');
    readPaymentStatus.mockResolvedValue({ ...pending, noOrder: true, sessionId: paymentId });
    render(<CheckoutPage />);
    await waitFor(() => expect(readPaymentStatus).toHaveBeenCalled());
    expect(createPayment).not.toHaveBeenCalled();
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('keeps new purchases disabled after a failed configuration request', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    await expect(getPaymentConfig()).resolves.toMatchObject({ enabled: false });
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
    readPaymentStatus.mockResolvedValue({ ...pending, status: 'succeeded', creditsGranted: true, accountBalance: 117 });
    render(<CheckoutPage />);
    expect(await screen.findByText(successMessage)).toBeInTheDocument();
    expect(screen.getByText('Current balance: 117 credits')).toBeVisible();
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
    expect(auth().signInWithGoogle).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem('watheq:checkoutReturn')).toBe('?pack=extra-100&lang=en');
    expect(screen.getByText(/Total to pay/)).toBeVisible();
    expect(createPayment).not.toHaveBeenCalled();
  });

  it('lets a signed-out customer leave a cancelled OAuth return', () => {
    auth.mockReturnValue({ user: null, loading: false });
    window.history.replaceState({}, '', '/');
    sessionStorage.setItem('watheq:checkoutReturn', '?pack=extra-100&lang=en');
    render(<CheckoutPage />);
    fireEvent.click(screen.getByRole('link', { name: 'Credit options' }));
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
      await waitFor(() => expect(createPayment).toHaveBeenCalledTimes(1));
      expect(location.search).toBe('?pack=extra-100&lang=en');
      expect(refetch).not.toHaveBeenCalled();
    }
  );

  it('requires sign-in to create a new checkout', () => {
    const signInWithGoogle = vi.fn().mockResolvedValue('oauth');
    auth.mockReturnValue({ user: null, loading: false, signInWithGoogle });
    render(<CheckoutPage />);
    expect(signInWithGoogle).toHaveBeenCalledTimes(1);
    expect(createPayment).not.toHaveBeenCalled();
  });

  it('prevents new checkout creation while disabled', async () => {
    config.mockReturnValue({ enabled: false, environment: 'sandbox' });
    render(<CheckoutPage />);
    expect(await screen.findByText('Credit purchases are currently unavailable.')).toBeInTheDocument();
    expect(createPayment).not.toHaveBeenCalled();
  });
});
