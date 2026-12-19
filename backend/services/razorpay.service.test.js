jest.mock('../models/Payment', () => ({ findById: jest.fn() }));
jest.mock('../models/Course', () => ({ findById: jest.fn() }));
jest.mock('../models/Enrollment', () => ({ findOne: jest.fn(), create: jest.fn() }));
jest.mock('../models/User', () => ({ findById: jest.fn(), findByIdAndUpdate: jest.fn() }));
jest.mock('../models/Notification', () => ({ create: jest.fn() }));

const mongoose = require('mongoose');
const Payment = require('../models/Payment');
const Course = require('../models/Course');
const Enrollment = require('../models/Enrollment');
const User = require('../models/User');
const Notification = require('../models/Notification');
const { finalizePaidPayment } = require('./razorpay.service');

describe('finalizePaidPayment', () => {
  let payment;
  let course;
  let enrollment;
  let transactionQueue;

  beforeEach(() => {
    jest.clearAllMocks();
    transactionQueue = Promise.resolve();

    payment = {
      _id: 'payment-1',
      user: 'user-1',
      course: 'course-1',
      amount: 5000,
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
    enrollment = null;

    jest.spyOn(mongoose, 'startSession').mockImplementation(async () => ({
      withTransaction: jest.fn(async (callback) => {
        let release;
        const previousTransaction = transactionQueue;
        transactionQueue = new Promise((resolve) => {
          release = resolve;
        });
        await previousTransaction;
        try {
          return await callback();
        } finally {
          release();
        }
      }),
      endSession: jest.fn().mockResolvedValue(undefined),
    }));
    Payment.findById.mockReturnValue({ session: jest.fn().mockResolvedValue(payment) });
    Course.findById.mockReturnValue({ session: jest.fn().mockResolvedValue(course) });
    Enrollment.findOne.mockReturnValue({
      session: jest.fn().mockImplementation(async () => enrollment),
    });
    Enrollment.create.mockImplementation(async (records) => {
      enrollment = records[0];
      return records;
    });
    User.findByIdAndUpdate.mockResolvedValue(undefined);
    User.findById.mockReturnValue({
      select: jest.fn().mockReturnValue({
        session: jest.fn().mockResolvedValue({ firstName: 'Test', lastName: 'Student' }),
      }),
    });
    Notification.create.mockResolvedValue([]);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('callback and duplicate webhook delivery create one enrollment and one set of side effects', async () => {
    const results = await Promise.all([
      finalizePaidPayment(payment, 'razorpay-payment-1'),
      finalizePaidPayment(payment, 'razorpay-payment-1', 'event-1'),
      finalizePaidPayment(payment, 'razorpay-payment-1', 'event-1'),
    ]);

    expect(results.every((result) => result.status === 'paid')).toBe(true);
    expect(payment.paymentId).toBe('razorpay-payment-1');
    expect(payment.webhookEvents).toEqual(['event-1']);
    expect(Enrollment.create).toHaveBeenCalledTimes(1);
    expect(course.save).toHaveBeenCalledTimes(1);
    expect(course.enrollmentCount).toBe(1);
    expect(User.findByIdAndUpdate).toHaveBeenCalledTimes(1);
    expect(Notification.create).toHaveBeenCalledTimes(1);
    expect(payment.save).toHaveBeenCalledTimes(2);
  });

  test('does not duplicate enrollment notifications when a legacy enrollment already exists', async () => {
    course.enrolledStudents.push({ user: 'user-1' });

    await finalizePaidPayment(payment, 'razorpay-payment-1');

    expect(Enrollment.create).toHaveBeenCalledTimes(1);
    expect(course.enrollmentCount).toBe(0);
    expect(course.save).not.toHaveBeenCalled();
    expect(Notification.create).not.toHaveBeenCalled();
    expect(payment.status).toBe('paid');
  });
});
