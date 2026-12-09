import { isPurchaseEnabled } from '../../src/lib/pricing/offer.js';
import { createHash, randomUUID } from 'node:crypto';
import type { Handler } from '@netlify/functions';
import { z } from 'zod';
import { createCheckoutSession, GEIDEA_CHECKOUT_ORIGIN, GEIDEA_PACK_CREDITS, GEIDEA_PACK_PRICE_SAR, GeideaError, geideaGuid, getGeideaConfig, getPaymentEnvironment, recoverCreditOrder, verifyCreditOrder } from '../lib/geidea.js';
import { getSupabaseClient } from '../lib/supabase-client.js';
import { getUserCredits, isEmailVerified } from '../lib/credit-manager.js';
import { getClientIP } from '../lib/ip-utils.js';
import { withRateLimit } from '../lib/rate-limiter.js';

import { directActions, directPayment } from '../lib/geidea-direct.js';

const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
const fields = 'id,status,order_id,session_id,environment,remaining_credits,granted_at,refunded_minor,updated_at';
const schema = z.discriminatedUnion('action', [
  ...directActions,
  z.object({ action: z.literal('wallet-access') }).strict(),
  z.object({ action: z.literal('history') }).strict(),
  z.object({ action: z.literal('create'), language: z.enum(['en', 'ar']).default('en'), wallet: z.literal('apple-pay').optional(), embedded: z.boolean().optional(), direct: z.literal(true).optional() }).strict(),
  z.object({ action: z.literal('status'), paymentId: z.string().uuid(), orderId: geideaGuid.optional(), recover: z.boolean().optional() }).strict(),
]);

const baseHandler: Handler = async (event) => {
  let trace: { stage: string; paymentId?: string } | undefined;
  try {
    if (event.httpMethod === 'GET') return { statusCode: 200, headers, body: JSON.stringify({
      enabled: isPurchaseEnabled(process.env.GEIDEA_PAYMENTS_ENABLED, process.env.GEIDEA_ENVIRONMENT), priceSar: GEIDEA_PACK_PRICE_SAR,
      credits: GEIDEA_PACK_CREDITS, environment: getPaymentEnvironment(),
    }) };
    if (event.httpMethod !== 'POST') throw new GeideaError(405, 'payment/method-not-allowed', 'Method not allowed');
    const auth = event.headers.authorization ?? event.headers.Authorization;
    if (!auth?.match(/^Bearer\s+\S+$/i)) throw new GeideaError(401, 'payment/unauthenticated', 'Sign in to continue');
    const client = getSupabaseClient();
    if (!client) throw new GeideaError(503, 'payment/unavailable', 'Payment service unavailable');
    const { data: { user }, error: authError } = await client.auth.getUser(auth.replace(/^Bearer\s+/i, ''));
    if (authError || !user) throw new GeideaError(401, 'payment/unauthenticated', 'Sign in to continue');
    if (!user.email || !isEmailVerified(user)) throw new GeideaError(403, 'payment/email-unverified', 'Verify your email before purchasing credits');
    let body: unknown;
    try {
      if (!event.body || event.body.length > 2048 || event.isBase64Encoded) throw new Error();
      body = JSON.parse(event.body);
    } catch {
      throw new GeideaError(400, 'payment/invalid-request', 'Invalid payment request');
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new GeideaError(400, 'payment/invalid-request', 'Invalid payment request');
    const testerHash = process.env.GEIDEA_WALLET_TEST_USER_HASH ?? '89880323485f93f45c529bfc82f2d71f75000a1dc6a010c81f2f7b8cbc53d7cd';
    const walletTester = createHash('sha256').update(user.id).digest('hex') === testerHash;
    if (parsed.data.action === 'wallet-access') {
      return { statusCode: 200, headers, body: JSON.stringify(walletTester) };
    }
    if (parsed.data.action === 'create' && parsed.data.wallet && !walletTester) {
      throw new GeideaError(403, 'payment/wallet-restricted', 'Wallet test is restricted');
    }
    if (parsed.data.action === 'initiate' || parsed.data.action === 'authenticate' || parsed.data.action === 'pay') {
      trace = { stage: parsed.data.action, paymentId: parsed.data.paymentId };
      return { statusCode: 200, headers, body: JSON.stringify(await directPayment(client, user.id, parsed.data)) };
    }
    if (parsed.data.action === 'history') {
      const { data, error } = await client.from('credit_purchases').select('id,granted_at')
        .eq('user_id', user.id).eq('environment', 'live').not('granted_at', 'is', null)
        .order('granted_at', { ascending: false }).limit(20);
      if (error) throw new GeideaError(503, 'payment/history-unavailable', 'Unable to read purchase history');
      return { statusCode: 200, headers, body: JSON.stringify(data.map(purchase => ({
        id: purchase.id, createdAt: purchase.granted_at, amount: GEIDEA_PACK_CREDITS,
      }))) };
    }
    if (parsed.data.action === 'status') {
      const { paymentId, orderId, recover } = parsed.data;
      const lookup = () => client.from('credit_purchases').select(fields).eq('id', paymentId).eq('user_id', user.id).maybeSingle();
      let { data: payment, error } = await lookup();
      if (error) throw new GeideaError(503, 'payment/persistence-unavailable', 'Unable to read payment status');
      if (!payment) throw new GeideaError(404, 'payment/not-found', 'Payment not found');
      const recordedOutcome = recover && (
        payment.status === 'refunded' || payment.status === 'failed' || payment.status === 'cancelled'
      );
      const reconcileId = orderId ?? payment.order_id;
      let verified;
      let noOrder = false;
      if (!recordedOutcome && reconcileId) {
        if (!payment.session_id) throw new GeideaError(503, 'payment/persistence-unavailable', 'Payment is not ready; retry status check');
        if (payment.order_id && payment.order_id.toLowerCase() !== reconcileId.toLowerCase()) throw new GeideaError(409, 'payment/order-mismatch', 'Payment order does not match');
        verified = await verifyCreditOrder(getGeideaConfig(), reconcileId, payment.id, z.enum(['sandbox', 'live']).parse(payment.environment));
      } else if (recover && payment.status === 'pending' && payment.session_id) {
        verified = await recoverCreditOrder(getGeideaConfig(), payment.id, z.enum(['sandbox', 'live']).parse(payment.environment));
        noOrder = verified === null;
      }
      if (verified) {
        const { error: recordError } = await client.rpc('record_credit_purchase', {
          p_purchase_id: payment.id, p_order_id: verified.orderId, p_status: verified.status, p_refunded_minor: verified.refundedMinor,
        });
        if (recordError) throw new GeideaError(503, 'payment/persistence-unavailable', 'Unable to save payment status');
        ({ data: payment, error } = await lookup());
        if (error || !payment) throw new GeideaError(503, 'payment/persistence-unavailable', 'Unable to read payment status');
      }
      return { statusCode: 200, headers, body: JSON.stringify({ paymentId: payment.id, status: payment.status, orderId: payment.order_id,
        environment: payment.environment, creditsGranted: payment.environment === 'live' && Boolean(payment.granted_at),
        remainingCredits: payment.remaining_credits, refundedMinor: payment.refunded_minor,
        ...(noOrder ? { noOrder, sessionId: payment.session_id, expired: Date.now() - Date.parse(payment.updated_at) >= 16 * 60 * 1000 } : {}) }) };
    }
    if (!isPurchaseEnabled(process.env.GEIDEA_PAYMENTS_ENABLED, process.env.GEIDEA_ENVIRONMENT)) throw new GeideaError(503, 'payment/disabled', 'Checkout is currently unavailable');
    const environment = getPaymentEnvironment();
    const config = getGeideaConfig();
    await getUserCredits(user.email, { emailVerified: true, ipAddress: getClientIP(event) });
    const paymentId = randomUUID();
    trace = { stage: 'create', paymentId };
    const { error: insertError } = await client.from('credit_purchases').insert({
      id: paymentId, user_id: user.id, email: user.email, amount_minor: GEIDEA_PACK_PRICE_SAR * 100, currency: 'SAR', environment, status: 'created',
    });
    if (insertError) throw new GeideaError(503, 'payment/persistence-unavailable', 'Unable to save payment');
    const sessionId = await createCheckoutSession(config, paymentId, parsed.data.language, { email: user.email, wallet: parsed.data.wallet, embedded: parsed.data.embedded, direct: parsed.data.direct });
    const { data, error: updateError } = await client.from('credit_purchases')
      .update({ session_id: sessionId, status: 'pending', updated_at: new Date().toISOString() }).eq('id', paymentId).eq('status', 'created').select('id').single();
    if (updateError || !data) throw new GeideaError(503, 'payment/persistence-unavailable', 'Unable to save checkout session');
    return { statusCode: 200, headers, body: JSON.stringify({ paymentId, sessionId, checkoutUrl: `${GEIDEA_CHECKOUT_ORIGIN}/hpp/checkout/?${sessionId}`, environment }) };
  } catch (error) {
    const failure = error instanceof GeideaError ? error : new GeideaError(500, 'payment/internal-error', 'Unable to process payment request');
    console.warn('[PaymentCheckout]', { ...trace, status: failure.status, code: failure.code, ...failure.provider });
    return { statusCode: failure.status, headers, body: JSON.stringify({ error: { status: failure.status, code: failure.code, message: failure.message, ...(trace?.paymentId && { paymentId: trace.paymentId }) } }) };
  }
};

export const handler = withRateLimit('payment-checkout', baseHandler);
