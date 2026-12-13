const crypto = require('crypto');
const Payment = require('../models/Payment');
const Course = require('../models/Course');
const Enrollment = require('../models/Enrollment');
const User = require('../models/User');
const Notification = require('../models/Notification');

const razorpayRequest = async (path, body) => {
  const credentials = Buffer.from(
    `${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`,
  ).toString('base64');
  const response = await fetch(`https://api.razorpay.com/v1/${path}`, {
    method: 'POST',
    headers: { Authorization: `Basic ${credentials}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error?.description || 'Unable to create Razorpay order');
  return result;
};

const finalizePaidPayment = async (payment, razorpayPaymentId) => {
  if (payment.status === 'paid') return payment;
  const course = await Course.findById(payment.course);
  if (!course || !course.isPublished) throw new Error('Paid course is no longer available');
  const expectedAmount = Math.round(Number(course.price) * 100);
  if (expectedAmount !== payment.amount)
    throw new Error('Course price changed after payment order creation');

  const enrollment = await Enrollment.findOneAndUpdate(
    { course: course._id, user: payment.user },
    { $setOnInsert: { enrolledAt: new Date(), completedVideos: [], progress: 0 } },
    { upsert: true, new: true },
  );
  const newlyEnrolled = enrollment.createdAt.getTime() === enrollment.updatedAt.getTime();
  if (newlyEnrolled && !course.isEnrolled(payment.user)) {
    course.enrolledStudents.push({
      user: payment.user,
      enrolledAt: new Date(),
      completedVideos: [],
      progress: 0,
    });
    course.enrollmentCount = (course.enrollmentCount || 0) + 1;
    await course.save();
  }
  await User.findByIdAndUpdate(payment.user, { $addToSet: { enrolledCourses: course._id } });
  payment.status = 'paid';
  payment.paymentId = razorpayPaymentId || payment.paymentId;
  await payment.save();
  if (newlyEnrolled) {
    const student = await User.findById(payment.user).select('firstName lastName');
    await Notification.create([
      {
        recipient: payment.user,
        type: 'ENROLLMENT',
        content: `You have successfully enrolled in ${course.title}!`,
      },
      {
        recipient: course.creator,
        type: 'ENROLLMENT_CREATOR',
        content: `👤 ${student?.firstName || 'A student'} ${student?.lastName || ''} has enrolled in your course "${course.title}"!`,
      },
    ]);
  }
  return payment;
};

const createOrder = async (req, res, next) => {
  try {
    if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) {
      return res
        .status(503)
        .json({
          success: false,
          error: { code: 'PAYMENTS_UNAVAILABLE', message: 'Payments are not configured' },
          message: 'Payments are not configured',
        });
    }
    const course = await Course.findOne({ _id: req.params.courseId, isPublished: true });
    if (!course) return res.status(404).json({ success: false, message: 'Course not found' });
    if (course.isFree !== false || !(Number.isFinite(course.price) && course.price > 0))
      return res
        .status(400)
        .json({
          success: false,
          error: {
            code: 'COURSE_NOT_PAYABLE',
            message: 'This course is not configured for paid enrollment',
          },
          message: 'This course is not configured for paid enrollment',
        });
    if (
      (await Enrollment.exists({ course: course._id, user: req.user._id })) ||
      course.isEnrolled(req.user._id)
    ) {
      return res
        .status(409)
        .json({
          success: false,
          error: { code: 'ALREADY_ENROLLED', message: 'You are already enrolled in this course' },
          message: 'You are already enrolled in this course',
        });
    }
    const amount = Math.round(course.price * 100);
    if (!Number.isSafeInteger(amount) || amount <= 0)
      return res
        .status(400)
        .json({
          success: false,
          error: { code: 'INVALID_COURSE_PRICE', message: 'Course price is invalid' },
          message: 'Course price is invalid',
        });
    const order = await razorpayRequest('orders', {
      amount,
      currency: process.env.RAZORPAY_CURRENCY || 'INR',
      receipt: `course_${course._id}_${Date.now()}`,
      notes: { userId: req.user._id.toString(), courseId: course._id.toString() },
    });
    await Payment.create({
      user: req.user._id,
      course: course._id,
      orderId: order.id,
      amount,
      currency: order.currency,
    });
    return res
      .status(201)
      .json({
        success: true,
        orderId: order.id,
        courseId: course._id,
        amount: order.amount,
        currency: order.currency,
        keyId: process.env.RAZORPAY_KEY_ID,
      });
  } catch (error) {
    return next(error);
  }
};

const verifyCheckout = async (req, res, next) => {
  try {
    const {
      razorpay_order_id: orderId,
      razorpay_payment_id: paymentId,
      razorpay_signature: signature,
    } = req.body || {};
    if (
      ![orderId, paymentId, signature].every(
        (value) => typeof value === 'string' && value.length > 0,
      )
    )
      return res
        .status(400)
        .json({
          success: false,
          error: {
            code: 'INVALID_PAYMENT_CALLBACK',
            message: 'Payment verification details are incomplete',
          },
          message: 'Payment verification details are incomplete',
        });
    const payment = await Payment.findOne({ orderId, user: req.user._id });
    if (!payment)
      return res
        .status(404)
        .json({
          success: false,
          error: { code: 'PAYMENT_ORDER_NOT_FOUND', message: 'Payment order not found' },
          message: 'Payment order not found',
        });
    if (payment.status === 'paid')
      return res.json({ success: true, status: 'paid', message: 'Payment was already verified' });
    const expected = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(`${orderId}|${paymentId}`)
      .digest();
    const actual = Buffer.from(String(signature || ''), 'hex');
    if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
      return res
        .status(400)
        .json({
          success: false,
          error: { code: 'INVALID_PAYMENT_SIGNATURE', message: 'Invalid payment signature' },
          message: 'Invalid payment signature',
        });
    }
    const credentials = Buffer.from(
      `${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`,
    ).toString('base64');
    const response = await fetch(
      `https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`,
      { headers: { Authorization: `Basic ${credentials}` } },
    );
    const providerPayment = await response.json();
    if (
      !response.ok ||
      providerPayment.order_id !== orderId ||
      providerPayment.amount !== payment.amount ||
      providerPayment.currency !== payment.currency
    ) {
      return res
        .status(400)
        .json({ success: false, message: 'Payment amount or order does not match' });
    }
    if (providerPayment.status !== 'captured')
      return res
        .status(202)
        .json({ success: false, pending: true, message: 'Payment is not captured yet' });
    await finalizePaidPayment(payment, paymentId);
    return res.json({ success: true, message: 'Payment verified and enrollment confirmed' });
  } catch (error) {
    return next(error);
  }
};

const webhook = async (req, res) => {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret) return res.status(503).send('Webhook not configured');
  const signature = req.get('x-razorpay-signature') || '';
  const expected = crypto.createHmac('sha256', secret).update(req.body).digest();
  const actual = Buffer.from(signature, 'hex');
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected))
    return res.status(400).send('Invalid webhook signature');
  try {
    const eventId = req.get('x-razorpay-event-id');
    const event = JSON.parse(req.body.toString('utf8'));
    if (!['payment.captured', 'order.paid'].includes(event.event)) return res.sendStatus(200);
    const entity = event.payload?.payment?.entity;
    if (!entity?.order_id || !entity?.id || entity.status !== 'captured')
      return res.sendStatus(200);
    const payment = await Payment.findOne({ orderId: entity.order_id });
    if (!payment) return res.sendStatus(200);
    if (entity.amount !== payment.amount || entity.currency !== payment.currency)
      return res.status(400).send('Payment amount mismatch');
    if (eventId && payment.webhookEvents.includes(eventId)) return res.sendStatus(200);
    await finalizePaidPayment(payment, entity.id);
    if (eventId)
      await Payment.updateOne({ _id: payment._id }, { $addToSet: { webhookEvents: eventId } });
    return res.sendStatus(200);
  } catch (error) {
    console.error('Razorpay webhook processing error:', error);
    return res.sendStatus(500);
  }
};

module.exports = { createOrder, verifyCheckout, webhook };
