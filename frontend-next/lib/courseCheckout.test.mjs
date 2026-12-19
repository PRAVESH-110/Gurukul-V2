import test from 'node:test';
import assert from 'node:assert/strict';
import { checkEnrollment, enrollInCourseFlow } from './courseCheckout.ts';

const ok = (data = {}) => ({ status: 200, data: { success: true, ...data } });
const order = { orderId: 'order_1', amount: 5000, currency: 'INR', keyId: 'test_key' };
const callback = {
  razorpay_order_id: 'order_1',
  razorpay_payment_id: 'pay_1',
  razorpay_signature: 'signature',
};

function setup(overrides = {}) {
  const calls = [];
  const api = {
    enrollInCourse: async () => {
      calls.push('free');
      return ok();
    },
    createCoursePaymentOrder: async () => {
      calls.push('order');
      return ok(order);
    },
    verifyCoursePayment: async (_id, data) => {
      calls.push('verify');
      assert.deepEqual(data, callback);
      return ok();
    },
    getCourse: async () => {
      calls.push('course');
      return ok({ course: { isEnrolled: true } });
    },
    ...overrides,
  };
  const options = {
    api,
    id: 'course_1',
    paid: true,
    openCheckout: async (received) => {
      calls.push('checkout');
      assert.deepEqual(received, order);
      return { type: 'success', data: callback };
    },
    onConfirming: () => calls.push('confirming'),
    onEnrollment: () => calls.push('enrolled'),
  };
  return { calls, options, api };
}

test('free enrollment uses the existing endpoint and checks authoritative access', async () => {
  const { calls, options } = setup();
  assert.equal(await enrollInCourseFlow({ ...options, paid: false }), 'enrolled');
  assert.deepEqual(calls, ['free', 'course', 'enrolled']);
});

test('paid checkout verifies before confirming access from the backend', async () => {
  const { calls, options } = setup();
  assert.equal(await enrollInCourseFlow(options), 'enrolled');
  assert.deepEqual(calls, ['order', 'checkout', 'confirming', 'verify', 'course', 'enrolled']);
});

test('cancelled or failed checkout never verifies or grants access', async () => {
  for (const type of ['cancelled', 'failed']) {
    const { calls, options } = setup();
    assert.equal(
      await enrollInCourseFlow({ ...options, openCheckout: async () => ({ type }) }),
      type,
    );
    assert.deepEqual(calls, ['order']);
  }
});

test('pending or unreachable verification permits status recheck without another payment', async () => {
  let enrolled = false;
  const { calls, options, api } = setup({
    verifyCoursePayment: async () => {
      throw new Error('timeout');
    },
    getCourse: async () => ok({ course: { isEnrolled: enrolled } }),
  });
  assert.equal(await enrollInCourseFlow(options), 'confirming');
  assert.deepEqual(calls, ['order', 'checkout', 'confirming']);
  enrolled = true;
  assert.equal((await checkEnrollment(api, options.id)).enrolled, true);
  assert.deepEqual(calls, ['order', 'checkout', 'confirming']);
});

test('already enrolled and error responses do not open checkout', async () => {
  const { calls, options } = setup({
    createCoursePaymentOrder: async () => ({
      status: 409,
      data: { success: false, error: { code: 'ALREADY_ENROLLED' } },
    }),
  });
  assert.equal(await enrollInCourseFlow(options), 'enrolled');
  assert.deepEqual(calls, ['course', 'enrolled']);
  const rejected = setup({
    createCoursePaymentOrder: async () => ({
      status: 400,
      data: { success: false, message: 'Invalid course' },
    }),
  });
  await assert.rejects(enrollInCourseFlow(rejected.options), /Invalid course/);
  assert.deepEqual(rejected.calls, []);
});

test('verification success alone never grants access', async () => {
  const { calls, options } = setup({
    getCourse: async () => ok({ course: { isEnrolled: false } }),
  });
  assert.equal(await enrollInCourseFlow(options), 'confirming');
  assert.ok(!calls.includes('enrolled'));
});

test('a stale order conflict is reported instead of treated as enrollment', async () => {
  const { calls, options } = setup({
    createCoursePaymentOrder: async () => ({
      status: 409,
      data: {
        success: false,
        error: { code: 'PAYMENT_ORDER_STALE', message: 'Refresh the course price' },
      },
    }),
  });
  await assert.rejects(enrollInCourseFlow(options), /Refresh the course price/);
  assert.deepEqual(calls, []);
});

test('a pending verification response keeps enrollment in confirmation', async () => {
  const { calls, options } = setup({
    verifyCoursePayment: async () => ({
      status: 202, data: { success: false, pending: true },
    }),
    getCourse: async () => { throw new Error('offline'); },
  });
  assert.equal(await enrollInCourseFlow(options), 'confirming');
  assert.ok(!calls.includes('enrolled'));
});
