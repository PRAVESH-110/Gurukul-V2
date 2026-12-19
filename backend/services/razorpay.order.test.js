jest.mock('../models/Payment', () => ({
  findById: jest.fn(),
  findOne: jest.fn(),
  create: jest.fn(),
  findOneAndUpdate: jest.fn(),
  updateOne: jest.fn(),
}));
jest.mock('../models/Course', () => ({ findById: jest.fn(), findOne: jest.fn() }));
jest.mock('../models/Enrollment', () => ({
  exists: jest.fn(),
  findOne: jest.fn(),
  create: jest.fn(),
}));
jest.mock('../models/User', () => ({ findById: jest.fn(), findByIdAndUpdate: jest.fn() }));
jest.mock('../models/Notification', () => ({ create: jest.fn() }));

const Payment = require('../models/Payment');
const Course = require('../models/Course');
const Enrollment = require('../models/Enrollment');
const { createOrder } = require('./razorpay.service');

describe('createOrder', () => {
  let course;
  let paymentIntent;
  let activePayment;
  let req;
  let res;
  let next;
  let previousEnv;
  let previousFetch;

  const makeResponse = (status, body) => ({
    ok: status >= 200 && status < 300,
    status,
    json: jest.fn().mockResolvedValue(body),
  });

  beforeEach(() => {
    jest.clearAllMocks();
    previousEnv = {
      keyId: process.env.RAZORPAY_KEY_ID,
      keySecret: process.env.RAZORPAY_KEY_SECRET,
      currency: process.env.RAZORPAY_CURRENCY,
    };
    previousFetch = global.fetch;
    process.env.RAZORPAY_KEY_ID = 'test_key_id';
    process.env.RAZORPAY_KEY_SECRET = 'test_key_secret';
    process.env.RAZORPAY_CURRENCY = 'INR';

    course = {
      _id: 'course-1',
      isPublished: true,
      isFree: false,
      price: 50,
      enrolledStudents: [],
      isEnrolled: jest.fn().mockReturnValue(false),
    };
    paymentIntent = null;
    activePayment = null;
    req = { params: { courseId: 'course-1' }, user: { _id: 'user-1' } };
    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    };
    next = jest.fn();

    Course.findOne.mockResolvedValue(course);
    Enrollment.exists.mockResolvedValue(false);
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'info').mockImplementation(() => {});
    Payment.findOne.mockImplementation((query) => {
      if (query.activeOrderKey) return Promise.resolve(activePayment);
      return { sort: jest.fn().mockResolvedValue(null) };
    });
    Payment.create.mockImplementation(async (data) => {
      paymentIntent = { ...data, _id: 'intent-1' };
      activePayment = paymentIntent;
      return paymentIntent;
    });
    Payment.findOneAndUpdate.mockImplementation(async (_query, update) => {
      Object.assign(paymentIntent, update.$set);
      activePayment = paymentIntent;
      return paymentIntent;
    });
    Payment.findById.mockImplementation(async () => paymentIntent);
    Payment.updateOne.mockResolvedValue({ acknowledged: true });
    global.fetch = jest.fn();
  });

  afterEach(() => {
    if (previousEnv.keyId === undefined) delete process.env.RAZORPAY_KEY_ID;
    else process.env.RAZORPAY_KEY_ID = previousEnv.keyId;
    if (previousEnv.keySecret === undefined) delete process.env.RAZORPAY_KEY_SECRET;
    else process.env.RAZORPAY_KEY_SECRET = previousEnv.keySecret;
    if (previousEnv.currency === undefined) delete process.env.RAZORPAY_CURRENCY;
    else process.env.RAZORPAY_CURRENCY = previousEnv.currency;
    if (previousFetch === undefined) delete global.fetch;
    else global.fetch = previousFetch;
    jest.restoreAllMocks();
  });

  test('persists a unique local intent before returning a valid Razorpay order', async () => {
    global.fetch.mockImplementationOnce(async () =>
      makeResponse(200, {
        id: 'order-1',
        receipt: paymentIntent.receipt,
        amount: 5000,
        currency: 'INR',
      }),
    );
    Payment.findOneAndUpdate.mockImplementationOnce(async (_query, update) => {
      Object.assign(paymentIntent, update.$set);
      activePayment = paymentIntent;
      return paymentIntent;
    });

    await createOrder(req, res, next);

    const orderRequest = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(Payment.create).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'creating_order', activeOrderKey: 'user-1:course-1' }),
    );
    expect(orderRequest.receipt).toBe(paymentIntent.receipt);
    expect(orderRequest.receipt).toHaveLength(35);
    expect(paymentIntent.status).toBe('pending');
    expect(paymentIntent.orderId).toBe('order-1');
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: true, orderId: 'order-1', amount: 5000 }),
    );
    expect(console.info).toHaveBeenCalledWith(
      'Razorpay order request stage:',
      expect.objectContaining({ stage: 'payment_intent', outcome: 'complete' }),
    );
    expect(next).not.toHaveBeenCalled();
  });

  test('reuses a pending order instead of creating another Razorpay order', async () => {
    activePayment = {
      _id: 'intent-existing',
      course: 'course-1',
      amount: 5000,
      currency: 'INR',
      status: 'pending',
      orderId: 'order-existing',
    };

    await createOrder(req, res, next);

    expect(global.fetch).not.toHaveBeenCalled();
    expect(Payment.create).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: true, orderId: 'order-existing' }),
    );
  });

  test('recovers an order by receipt after the local order-ID update fails', async () => {
    global.fetch
      .mockImplementationOnce(async () =>
        makeResponse(200, {
          id: 'order-recovered',
          receipt: paymentIntent.receipt,
          amount: 5000,
          currency: 'INR',
        }),
      )
      .mockImplementationOnce(async () =>
        makeResponse(200, {
          items: [
            {
              id: 'order-recovered',
              receipt: paymentIntent.receipt,
              amount: 5000,
              currency: 'INR',
            },
          ],
        }),
      );
    Payment.findOneAndUpdate
      .mockRejectedValueOnce(new Error('database write unavailable'))
      .mockImplementationOnce(async (_query, update) => {
        Object.assign(paymentIntent, update.$set);
        activePayment = paymentIntent;
        return paymentIntent;
      });

    await createOrder(req, res, next);
    expect(res.status).toHaveBeenLastCalledWith(503);
    expect(paymentIntent.status).toBe('creating_order');

    res.status.mockClear();
    res.json.mockClear();
    await createOrder(req, res, next);

    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(global.fetch.mock.calls[1][0]).toContain(
      `orders?receipt=${encodeURIComponent(paymentIntent.receipt)}`,
    );
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: true, orderId: 'order-recovered' }),
    );
    expect(next).not.toHaveBeenCalled();
  });

  test('bounds a stalled Razorpay request and recovers by receipt without creating a duplicate', async () => {
    global.fetch
      .mockRejectedValueOnce(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      .mockImplementationOnce(async () =>
        makeResponse(200, {
          items: [
            {
              id: 'order-after-abort',
              receipt: paymentIntent.receipt,
              amount: 5000,
              currency: 'INR',
            },
          ],
        }),
      );

    await createOrder(req, res, next);

    expect(global.fetch.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(Payment.create).toHaveBeenCalledTimes(1);
    expect(paymentIntent.status).toBe('pending');
    expect(paymentIntent.orderId).toBe('order-after-abort');
    expect(res.status).toHaveBeenCalledWith(201);
    expect(console.info).toHaveBeenCalledWith(
      'Razorpay order request stage:',
      expect.objectContaining({ stage: 'razorpay_order_create', outcome: 'timeout' }),
    );
  });

  test('recovers an order by receipt when the create request times out after reaching Razorpay', async () => {
    global.fetch
      .mockRejectedValueOnce(new TypeError('request timed out'))
      .mockImplementationOnce(async () =>
        makeResponse(200, {
          items: [
            {
              id: 'order-after-timeout',
              receipt: paymentIntent.receipt,
              amount: 5000,
              currency: 'INR',
            },
          ],
        }),
      );

    await createOrder(req, res, next);

    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(paymentIntent.status).toBe('pending');
    expect(paymentIntent.orderId).toBe('order-after-timeout');
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: true, orderId: 'order-after-timeout' }),
    );
    expect(next).not.toHaveBeenCalled();
  });

  test('treats a malformed successful provider response as ambiguous and recovers by receipt', async () => {
    global.fetch
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: jest.fn().mockRejectedValue(new Error('invalid JSON')),
      })
      .mockImplementationOnce(async () =>
        makeResponse(200, {
          items: [
            {
              id: 'order-malformed-response',
              receipt: paymentIntent.receipt,
              amount: 5000,
              currency: 'INR',
            },
          ],
        }),
      );

    await createOrder(req, res, next);

    expect(Payment.updateOne).not.toHaveBeenCalled();
    expect(paymentIntent.status).toBe('pending');
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: true, orderId: 'order-malformed-response' }),
    );
  });

  test('releases a stale intent only after a successful receipt lookup finds no order', async () => {
    activePayment = {
      _id: 'intent-stale',
      user: 'user-1',
      course: 'course-1',
      amount: 5000,
      currency: 'INR',
      status: 'creating_order',
      receipt: 'gk_stale_receipt',
      activeOrderKey: 'user-1:course-1',
      createdAt: new Date(Date.now() - 3 * 60 * 1000),
    };
    Payment.updateOne.mockImplementationOnce(async () => {
      activePayment.status = 'failed';
      delete activePayment.activeOrderKey;
      return { modifiedCount: 1 };
    });
    global.fetch
      .mockResolvedValueOnce(makeResponse(200, { items: [] }))
      .mockImplementationOnce(async () =>
        makeResponse(200, {
          id: 'order-new-intent',
          receipt: paymentIntent.receipt,
          amount: 5000,
          currency: 'INR',
        }),
      );

    await createOrder(req, res, next);

    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(Payment.create).toHaveBeenCalledTimes(1);
    expect(paymentIntent.status).toBe('pending');
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: true, orderId: 'order-new-intent' }),
    );
  });

  test('returns a safe provider error and releases the failed intent after a definite rejection', async () => {
    global.fetch.mockResolvedValueOnce(
      makeResponse(400, { error: { code: 'BAD_REQUEST_ERROR', description: 'private detail' } }),
    );

    await createOrder(req, res, next);

    expect(Payment.updateOne).toHaveBeenCalledWith(
      { _id: 'intent-1', status: 'creating_order' },
      { $set: { status: 'failed' }, $unset: { activeOrderKey: 1 } },
    );
    expect(res.status).toHaveBeenCalledWith(502);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: {
        code: 'PAYMENT_PROVIDER_ERROR',
        message: 'The payment provider could not start your payment. Please try again.',
      },
      message: 'The payment provider could not start your payment. Please try again.',
    });
    expect(JSON.stringify(res.json.mock.calls)).not.toContain('private detail');
    expect(next).not.toHaveBeenCalled();
  });

  test('does not call Razorpay when the local intent cannot be stored', async () => {
    Payment.create.mockRejectedValueOnce(new Error('database unavailable'));

    await createOrder(req, res, next);

    expect(global.fetch).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(expect.any(Error));
  });
});
