type WalletCallback = (result: unknown) => void;
type ExpressCheckoutConstructor = new () => {
  create(config: { sessionId: string; onSuccess: WalletCallback; onError: WalletCallback; onCancel: WalletCallback }):
    Promise<{ mount(selector: string): void }>;
};

type CheckoutWindow = Window & { GeideaExpressCheckout?: ExpressCheckoutConstructor };

let sdkRequest: Promise<void> | undefined;

function loadSdk() {
  sdkRequest ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://www.ksamerchant.geidea.net/hpp/geideaCheckout.min.js';
    script.async = false;
    const fail = () => {
      window.clearTimeout(timeout);
      script.remove();
      reject(new Error('Geidea Checkout did not load'));
    };
    const timeout = window.setTimeout(fail, 12000);
    script.onerror = fail;
    script.onload = () => {
      if (!(window as CheckoutWindow).GeideaExpressCheckout) return fail();
      window.clearTimeout(timeout);
      resolve();
    };
    document.head.append(script);
  }).catch((error: unknown) => {
    sdkRequest = undefined;
    throw error;
  });
  return sdkRequest;
}

export async function loadExpressCheckout() {
  await loadSdk();
  const Checkout = (window as CheckoutWindow).GeideaExpressCheckout;
  if (!Checkout) throw new Error('Express checkout unavailable');
  return Checkout;
}
