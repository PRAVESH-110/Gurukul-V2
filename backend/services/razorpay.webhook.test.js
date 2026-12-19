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

const crypto = require('crypto');
const mongoose = require('mongoose');
const Payment = require('../models/Payment');
const Course = require('../models/Course');
const Enrollment = require('../models/Enrollment');
const User = require('../models/User');
const Notification = require('../models/Notification');
const { webhook } = require('./razorpay.service');

describe('Razorpay webhook', () => {
  const webhookSecret = 'test_webhook_secret';
  let payment;
  let course;
  let req;
  let res;
  let previousSecret;

  const makeReq = (event, eventId = 'event-1') => {
    const body = Buffer.from(JSON.stringify(event));
    const signature = crypto.createHmac('sha256', webhookSecret).update(body).digest('hex');
    const headers = {
      'x-razorpay-signature': signature,
      'x-razorpay-event-id': eventId,
    };
    return { body, get: (name) => headers[name.toLowerCase()] };
  };

  const paymentEvent = (eventName, overrides = {}) => ({
    entity: 'event',
    event: eventName,
    payload: {
      payment: {
        entity: {
          id: 'payment-1',
          order_id: 'order-1',
          amount: 5000,
          currency: 'INR',
          status: eventName === 'payment.failed' ? 'failed' : 'captured',
          error_code: 'BAD_REQUEST_ERROR',
          error_description: 'Payment declined',
          ...overrides,
        },
      },
    },
  });

  beforeEach(() => {
    jest.clearAllMocks();
    previousSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
    process.env.RAZORPAY_WEBHOOK_SECRET = webhookSecret;

    payment = {
      _id: 'payment-record-1',
      user: 'user-1',
      course: 'course-1',
      orderId: 'order-1',
      amount: 5000,
      currency: 'INR',
      status: 'pending',
      paymentId: null,
      paidAt: null,
      webhookEvents: [],
      save: jest.fn().mockResolvedValue(undefined),
    };
    course = {
      _id: 'course-1',
      creator: 'creator-1',
      title: 'Test course',
      price: 50,
      isPublished: true,
      enrollmentCount: 0,
      enrolledStudents: [],
      isEnrolled(userId) {
        return this.enrolledStudents.some((item) => item.user === userId);
      },
      save: jest.fn().mockResolvedValue(undefined),
    };
    req = null;
    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
      sendStatus: jest.fn().mockReturnThis(),
      get: jest.fn(),
    };
    Payment.findOne.mockResolvedValue(payment);
    Payment.findById.mockReturnValue({ session: jest.fn().mockResolvedValue(payment) });
    Payment.updateOne.mockResolvedValue({ acknowledged: true, modifiedCount: 1 });
    Course.findById.mockReturnValue({ session: jest.fn().mockResolvedValue(course) });
    Enrollment.findOne.mockReturnValue({ session: jest.fn().mockResolvedValue(null) });
    Enrollment.create.mockResolvedValue([]);
    User.findByIdAndUpdate.mockResolvedValue(undefined);
    User.findById.mockReturnValue({
      select: jest.fn().mockReturnValue({
        session: jest.fn().mockResolvedValue({ firstName: 'Test', lastName: 'Student' }),
      }),
    });
    Notification.create.mockResolvedValue([]);
    jest.spyOn(mongoose, 'startSession').mockResolvedValue({
      withTransaction: jest.fn(async (callback) => callback()),
      endSession: jest.fn().mockResolvedValue(undefined),
    });
  });

  afterEach(() => {
    if (previousSecret === undefined) delete process.env.RAZORPAY_WEBHOOK_SECRET;
    else process.env.RAZORPAY_WEBHOOK_SECRET = previousSecret;
    jest.restoreAllMocks();
  });

  test.each(['payment.captured', 'order.paid'])(
    'finalizes a captured payment from %s',
    async (eventName) => {
      const event = paymentEvent(eventName);
      if (eventName === 'order.paid') {
        event.payload.order = {
          entity: {
            id: 'order-1',
            amount: 5000,
            amount_paid: 5000,
            currency: 'INR',
            status: 'paid',
          },
        };
      }
      req = makeReq(event);

      await webhook(req, res);

      expect(Payment.findOne).toHaveBeenCalledWith({ orderId: 'order-1' });
      expect(payment.status).toBe('paid');
      expect(payment.paymentId).toBe('payment-1');
      expect(payment.webhookEvents).toContain('event-1');
      expect(Enrollment.create).toHaveBeenCalledTimes(1);
      expect(Notification.create).toHaveBeenCalledTimes(1);
      expect(res.sendStatus).toHaveBeenCalledWith(200);
    },
  );

  test('validates that order.paid payment and order entities agree', async () => {
    const event = paymentEvent('order.paid');
    event.payload.order = {
      entity: {
        id: 'different-order',
        amount: 5000,
        amount_paid: 5000,
        currency: 'INR',
        status: 'paid',
      },
    };
    req = makeReq(event);

    await webhook(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(Payment.findOne).not.toHaveBeenCalled();
  });

  test('records a failed attempt without closing the order to later retries', async () => {
    req = makeReq(paymentEvent('payment.failed'));

    await webhook(req, res);

    expect(Payment.updateOne).toHaveBeenCalledWith(
      { _id: 'payment-record-1', status: 'pending', webhookEvents: { $ne: 'event-1' } },
      {
        $set: {
          failureCode: 'BAD_REQUEST_ERROR',
          failureDescription: 'Payment declined',
        },
        $addToSet: { webhookEvents: 'event-1' },
      },
    );
    expect(payment.status).toBe('pending');
    expect(res.sendStatus).toHaveBeenCalledWith(200);
  });

  test('does not apply a late failed attempt to an already paid payment', async () => {
    payment.status = 'paid';
    req = makeReq(paymentEvent('payment.failed'));

    await webhook(req, res);

    expect(Payment.updateOne).toHaveBeenCalledWith(
      { _id: 'payment-record-1', status: 'pending', webhookEvents: { $ne: 'event-1' } },
      expect.any(Object),
    );
    expect(payment.status).toBe('paid');
    expect(res.sendStatus).toHaveBeenCalledWith(200);
  });

  test('ignores unrelated failed payments without an order ID', async () => {
    req = makeReq(paymentEvent('payment.failed', { order_id: null }));

    await webhook(req, res);

    expect(res.sendStatus).toHaveBeenCalledWith(200);
    expect(Payment.findOne).not.toHaveBeenCalled();
    expect(Payment.updateOne).not.toHaveBeenCalled();
  });

  test('rejects invalid signatures without processing the event', async () => {
    req = makeReq(paymentEvent('payment.captured'));
    req.get = (name) => (name.toLowerCase() === 'x-razorpay-signature' ? '00' : 'event-1');

    await webhook(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(Payment.findOne).not.toHaveBeenCalled();
  });

  test('rejects parsed request bodies so signature verification always uses raw bytes', async () => {
    req = makeReq(paymentEvent('payment.captured'));
    req.body = { event: 'payment.captured' };

    await webhook(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: { code: 'INVALID_WEBHOOK_PAYLOAD', message: 'Webhook body must be raw bytes' },
    });
    expect(Payment.findOne).not.toHaveBeenCalled();
  });

  test('returns a retryable server error when a captured payment has no local order', async () => {
    Payment.findOne.mockResolvedValue(null);
    req = makeReq(paymentEvent('payment.captured'));

    await webhook(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(Payment.findById).not.toHaveBeenCalled();
  });
});
