import type { CheckoutResult, PaymentOrder } from './courseCheckout';

type CheckoutOptions = {
  key: string;
  amount: number;
  currency: string;
  order_id: string;
  handler: (response: Record<string, string>) => void;
  modal: { ondismiss: () => void };
};
type CheckoutInstance = {
  open: () => void;
  on: (event: string, callback: () => void) => void;
};
type RazorpayConstructor = new (options: CheckoutOptions) => CheckoutInstance;

declare global {
  interface Window {
    Razorpay?: RazorpayConstructor;
  }
}

let loading: Promise<void> | undefined;

function loadCheckout(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  if (!loading) {
    loading = new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://checkout.razorpay.com/v1/checkout.js';
      script.onload = () => {
        if (window.Razorpay) resolve();
        else {
          script.remove();
          reject(new Error('Checkout could not be loaded.'));
        }
      };
      script.onerror = () => {
        script.remove();
        reject(new Error('Checkout could not be loaded. Please try again.'));
      };
      document.head.appendChild(script);
    }).catch((error) => {
      loading = undefined;
      throw error;
    });
  }
  return loading;
}

export async function openRazorpayCheckout(order: PaymentOrder): Promise<CheckoutResult> {
  await loadCheckout();
  const Razorpay = window.Razorpay;
  if (!Razorpay) throw new Error('Checkout is unavailable.');
  return new Promise((resolve, reject) => {
    let failed = false;
    let settled = false;
    const finish = (result: CheckoutResult) => {
      if (!settled) {
        settled = true;
        resolve(result);
      }
    };
    try {
      const checkout = new Razorpay({
        key: order.keyId,
        amount: order.amount,
        currency: order.currency,
        order_id: order.orderId,
        handler: (data) => finish({ type: 'success', data }),
        modal: { ondismiss: () => finish({ type: failed ? 'failed' : 'cancelled' }) },
      });
      // Checkout can retry a failed payment while the modal remains open.
      checkout.on('payment.failed', () => {
        failed = true;
      });
      checkout.open();
    } catch (error) {
      reject(error);
    }
  });
}
