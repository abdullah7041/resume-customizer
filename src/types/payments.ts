import type { PACK_PRICE_SAR, PACK_CREDITS } from '@/lib/pricing/offer';

export interface PaymentConfig {
  enabled: boolean;
  priceSar: typeof PACK_PRICE_SAR;
  credits: typeof PACK_CREDITS;
  environment: 'sandbox' | 'live';
}

export interface PaymentCheckout {
  paymentId: string;
  sessionId: string;
  checkoutUrl: string;
  environment: 'sandbox' | 'live';
}

export interface PaymentStatus {
  paymentId: string;
  status: 'created' | 'pending' | 'succeeded' | 'failed' | 'cancelled' | 'refunded';
  environment: 'sandbox' | 'live';
  creditsGranted: boolean;
  accountBalance?: number;
  refundedMinor: number;
  sessionId?: string;
  noOrder?: boolean;
  expired?: boolean;
}
