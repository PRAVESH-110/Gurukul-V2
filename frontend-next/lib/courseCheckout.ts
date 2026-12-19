export type PaymentOrder = {
  orderId: string;
  amount: number;
  currency: string;
  keyId: string;
};

export type CheckoutResult =
  { type: 'success'; data: Record<string, string> } | { type: 'cancelled' | 'failed' };

export type ApiResponse = {
  status: number;
  data: {
    success?: boolean;
    pending?: boolean;
    message?: string;
    error?: string | { code?: string; message?: string };
    course?: { isEnrolled?: boolean };
    orderId?: string;
    amount?: number;
    currency?: string;
    keyId?: string;
  };
};
type EnrollmentApi = {
  enrollInCourse: (id: string) => Promise<ApiResponse>;
  createCoursePaymentOrder: (id: string) => Promise<ApiResponse>;
  verifyCoursePayment: (id: string, data: Record<string, string>) => Promise<ApiResponse>;
  getCourse: (id: string) => Promise<ApiResponse>;
};

export const succeeded = (r: ApiResponse) =>
  r.status >= 200 && r.status < 300 && r.data?.success === true;

export function responseMessage(r: ApiResponse, fallback: string) {
  const error = r.data?.error;
  return (typeof error === 'object' && error?.message) || r.data?.message || fallback;
}

// Only a fresh authenticated course response can establish enrollment.
export async function checkEnrollment(api: EnrollmentApi, id: string) {
  const response = await api.getCourse(id);
  return {
    enrolled: succeeded(response) && response.data?.course?.isEnrolled === true,
    response,
  };
}

export async function enrollInCourseFlow(options: {
  api: EnrollmentApi;
  id: string;
  paid: boolean;
  openCheckout: (order: PaymentOrder) => Promise<CheckoutResult>;
  onConfirming: () => void;
  onEnrollment: (response: ApiResponse) => void;
  onVerificationError?: (message: string) => void;
}) {
  const { api, id, paid, openCheckout, onConfirming, onEnrollment, onVerificationError } = options;
  const refresh = async () => {
    const result = await checkEnrollment(api, id);
    if (result.enrolled) onEnrollment(result.response);
    return result.enrolled;
  };
  if (!paid) {
    const response = await api.enrollInCourse(id);
    if (!succeeded(response) && response.status !== 409) {
      throw new Error(responseMessage(response, 'Unable to enroll.'));
    }
    return (await refresh()) ? 'enrolled' : 'unconfirmed';
  }

  const response = await api.createCoursePaymentOrder(id);
  if (
    response.status === 409 &&
    typeof response.data.error === 'object' &&
    response.data.error?.code === 'ALREADY_ENROLLED'
  ) {
    return (await refresh()) ? 'enrolled' : 'already-enrolled';
  }
  if (!succeeded(response)) {
    throw new Error(responseMessage(response, 'Unable to start payment.'));
  }
  const { orderId, amount, currency, keyId } = response.data;
  if (
    !orderId ||
    !keyId ||
    !currency ||
    typeof amount !== 'number' ||
    !Number.isSafeInteger(amount) ||
    amount <= 0
  ) {
    throw new Error('The server returned an invalid payment order.');
  }
  const result = await openCheckout({ orderId, amount, currency, keyId });
  if (result.type !== 'success') return result.type;

  // Persist the confirmation state before making any network request.
  onConfirming();
  try {
    const verification = await api.verifyCoursePayment(id, result.data);
    if (!succeeded(verification) && !verification.data?.pending) {
      onVerificationError?.(
        responseMessage(verification, 'Payment verification could not be completed.'),
      );
    }
  } catch {
    // A webhook may still complete enrollment; never start another payment here.
  }
  try {
    return (await refresh()) ? 'enrolled' : 'confirming';
  } catch {
    return 'confirming';
  }
}
