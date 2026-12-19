const crypto = require('crypto');
const mongoose = require('mongoose');
const Payment = require('../models/Payment');
const Course = require('../models/Course');
const Enrollment = require('../models/Enrollment');
const User = require('../models/User');
const Notification = require('../models/Notification');
const ORDER_INTENT_RECOVERY_TIMEOUT_MS = 2 * 60 * 1000;
const configuredRazorpayTimeout =
  Number.parseInt(process.env.RAZORPAY_REQUEST_TIMEOUT_MS, 10) || 10000;
const RAZORPAY_REQUEST_TIMEOUT_MS = Math.max(1000, Math.min(configuredRazorpayTimeout, 120000));

const razorpayRequest = async (path, { method = 'POST', body } = {}) => {
  const credentials = Buffer.from(
    `${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`,
  ).toString('base64');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), RAZORPAY_REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`https://api.razorpay.com/v1/${path}`, {
      method,
      headers: { Authorization: `Basic ${credentials}`, 'Content-Type': 'application/json' },
      ...(body && { body: JSON.stringify(body) }),
      signal: controller.signal,
    });
    let result;
    try {
      result = await response.json();
    } catch (_error) {
      const error = new Error('Razorpay returned an invalid response');
      error.providerStatus = response.status;
      error.providerResponseInvalid = true;
      throw error;
    }
    if (!response.ok) {
      const error = new Error('Razorpay request failed');
      error.providerStatus = response.status;
      error.providerCode = result.error?.code;
      throw error;
    }
    return result;
  } catch (cause) {
    if (cause.providerStatus || cause.providerResponseInvalid) throw cause;
    const error = new Error(
      cause?.name === 'AbortError' ? 'Razorpay request timed out' : 'Razorpay request failed',
    );
    error.cause = cause;
    error.providerTimeout = cause?.name === 'AbortError';
    throw error;
  } finally {
    clearTimeout(timeout);
  }
};

const paymentOrderResponse = (res, payment, order = {}) =>
  res.status(201).json({
    success: true,
    orderId: order.id || payment.orderId,
    courseId: payment.course,
    amount: order.amount || payment.amount,
    currency: order.currency || payment.currency,
    keyId: process.env.RAZORPAY_KEY_ID,
  });

const paymentOrderError = (res, status, code, message) =>
  res.status(status).json({ success: false, error: { code, message }, message });

const validOrderForIntent = (order, payment) =>
  Boolean(
    order?.id &&
    order.receipt === payment.receipt &&
    order.amount === payment.amount &&
    order.currency === payment.currency,
  );

const findRazorpayOrderByReceipt = async (receipt) => {
  const result = await razorpayRequest(`orders?receipt=${encodeURIComponent(receipt)}&count=10`, {
    method: 'GET',
  });
  const matches = (result.items || []).filter((order) => order.receipt === receipt);
  return matches.length === 1 ? matches[0] : null;
};

const attachRazorpayOrder = async (payment, order) => {
  const savedPayment = await Payment.findOneAndUpdate(
    { _id: payment._id, status: 'creating_order', receipt: payment.receipt },
    { $set: { orderId: order.id, status: 'pending' } },
    { new: true, runValidators: true },
  );
  if (savedPayment) return savedPayment;

  const currentPayment = await Payment.findById(payment._id);
  if (currentPayment?.status === 'pending' && currentPayment.orderId === order.id)
    return currentPayment;
  throw new Error('Payment order intent could not be updated');
};

const recoverOrderForIntent = async (payment) => {
  const order = await findRazorpayOrderByReceipt(payment.receipt);
  if (!validOrderForIntent(order, payment)) return null;
  return attachRazorpayOrder(payment, order);
};

const releaseStaleOrderIntent = async (payment) => {
  const createdAt = payment.createdAt ? new Date(payment.createdAt).getTime() : 0;
  if (!createdAt || Date.now() - createdAt < ORDER_INTENT_RECOVERY_TIMEOUT_MS) return false;

  const result = await Payment.updateOne(
    {
      _id: payment._id,
      status: 'creating_order',
      receipt: payment.receipt,
      createdAt: { $lte: new Date(Date.now() - ORDER_INTENT_RECOVERY_TIMEOUT_MS) },
    },
    { $set: { status: 'failed' }, $unset: { activeOrderKey: 1 } },
  );
  return (result.modifiedCount || result.nModified || 0) > 0;
};

const createOrLoadPaymentIntent = async ({ user, course, amount, currency }) => {
  const activeOrderKey = `${user.toString()}:${course._id.toString()}`;
  let payment = await Payment.findOne({ activeOrderKey });
  if (payment?.status === 'failed') {
    await Payment.updateOne(
      { _id: payment._id, status: 'failed' },
      { $unset: { activeOrderKey: 1 } },
    );
    payment = null;
  }

  // Preserve/reuse an existing order created before activeOrderKey was added.
  if (!payment) {
    payment = await Payment.findOne({
      user,
      course: course._id,
      status: 'pending',
      orderId: { $exists: true },
    }).sort({ createdAt: -1 });
  }
  if (payment) return { payment, created: false };

  const receipt = `gk_${crypto.randomUUID().replace(/-/g, '')}`;
  const intent = {
    user,
    course: course._id,
    amount,
    currency,
    receipt,
    activeOrderKey,
    status: 'creating_order',
  };
  try {
    payment = await Payment.create(intent);
    return { payment, created: true };
  } catch (error) {
    // A simultaneous request may win the unique activeOrderKey index.
    if (error.code !== 11000) throw error;
    payment = await Payment.findOne({ activeOrderKey });
    if (!payment) throw error;
    return { payment, created: false };
  }
};

const finalizePaidPayment = async (payment, razorpayPaymentId, eventId) => {
  const session = await mongoose.startSession();
  let finalizedPayment;

  try {
    await session.withTransaction(async () => {
      // withTransaction may rerun this callback after a transient write conflict.
      finalizedPayment = null;
      const currentPayment = await Payment.findById(payment._id).session(session);
      if (!currentPayment) throw new Error('Payment record no longer exists');

      if (eventId && currentPayment.webhookEvents.includes(eventId)) {
        finalizedPayment = currentPayment;
        return;
      }

      if (currentPayment.status === 'paid') {
        if (
          razorpayPaymentId &&
          currentPayment.paymentId &&
          currentPayment.paymentId !== razorpayPaymentId
        ) {
          throw new Error('Payment is already finalized with a different payment ID');
        }
        if (razorpayPaymentId) currentPayment.paymentId = razorpayPaymentId;
        currentPayment.activeOrderKey = undefined;
        if (eventId && !currentPayment.webhookEvents.includes(eventId))
          currentPayment.webhookEvents.push(eventId);
        await currentPayment.save({ session });
        finalizedPayment = currentPayment;
        return;
      }

      const course = await Course.findById(currentPayment.course).session(session);
      if (!course || !course.isPublished) throw new Error('Paid course is no longer available');
      const expectedAmount = Math.round(Number(course.price) * 100);
      if (expectedAmount !== currentPayment.amount)
        throw new Error('Course price changed after payment order creation');

      const existingEnrollment = await Enrollment.findOne({
        course: course._id,
        user: currentPayment.user,
      }).session(session);
      const legacyEnrollmentExists = course.isEnrolled(currentPayment.user);
      const newlyEnrolled = !existingEnrollment && !legacyEnrollmentExists;

      if (!existingEnrollment) {
        await Enrollment.create(
          [
            {
              course: course._id,
              user: currentPayment.user,
              enrolledAt: new Date(),
              completedVideos: [],
              progress: 0,
            },
          ],
          { session },
        );
      }

      // Keep the legacy course array in sync without double-counting existing
      // enrollments that predate the standalone Enrollment record.
      if (!legacyEnrollmentExists) {
        course.enrolledStudents.push({
          user: currentPayment.user,
          enrolledAt: new Date(),
          completedVideos: [],
          progress: 0,
        });
        course.enrollmentCount = (course.enrollmentCount || 0) + 1;
        await course.save({ session });
      }

      await User.findByIdAndUpdate(
        currentPayment.user,
        { $addToSet: { enrolledCourses: course._id } },
        { session },
      );

      if (newlyEnrolled) {
        const student = await User.findById(currentPayment.user)
          .select('firstName lastName')
          .session(session);
        await Notification.create(
          [
            {
              recipient: currentPayment.user,
              type: 'ENROLLMENT',
              content: `You have successfully enrolled in ${course.title}!`,
            },
            {
              recipient: course.creator,
              type: 'ENROLLMENT_CREATOR',
              content: `👤 ${student?.firstName || 'A student'} ${student?.lastName || ''} has enrolled in your course "${course.title}"!`,
            },
          ],
          { session },
        );
      }

      currentPayment.status = 'paid';
      currentPayment.paymentId = razorpayPaymentId || currentPayment.paymentId;
      currentPayment.paidAt = currentPayment.paidAt || new Date();
      currentPayment.activeOrderKey = undefined;
      currentPayment.failureCode = null;
      currentPayment.failureDescription = null;
      if (eventId && !currentPayment.webhookEvents.includes(eventId))
        currentPayment.webhookEvents.push(eventId);
      await currentPayment.save({ session });
      finalizedPayment = currentPayment;
    });
  } finally {
    await session.endSession();
  }

  return finalizedPayment;
};

const createOrder = async (req, res, next) => {
  const requestStartedAt = Date.now();
  const stageStartedAt = { current: requestStartedAt };
  const logStage = (stage, outcome = 'complete') => {
    console.info('Razorpay order request stage:', {
      courseId: req.params.courseId,
      stage,
      outcome,
      durationMs: Date.now() - stageStartedAt.current,
      totalDurationMs: Date.now() - requestStartedAt,
    });
    stageStartedAt.current = Date.now();
  };
  try {
    if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) {
      return res.status(503).json({
        success: false,
        error: { code: 'PAYMENTS_UNAVAILABLE', message: 'Payments are not configured' },
        message: 'Payments are not configured',
      });
    }
    logStage('course_lookup', 'start');
    const course = await Course.findOne({ _id: req.params.courseId, isPublished: true });
    logStage('course_lookup');
    if (!course) return res.status(404).json({ success: false, message: 'Course not found' });
    if (course.isFree !== false || !(Number.isFinite(course.price) && course.price > 0))
      return res.status(400).json({
        success: false,
        error: {
          code: 'COURSE_NOT_PAYABLE',
          message: 'This course is not configured for paid enrollment',
        },
        message: 'This course is not configured for paid enrollment',
      });
    logStage('enrollment_lookup', 'start');
    const existingEnrollment = await Enrollment.exists({ course: course._id, user: req.user._id });
    logStage('enrollment_lookup');
    if (existingEnrollment || course.isEnrolled(req.user._id)) {
      return res.status(409).json({
        success: false,
        error: { code: 'ALREADY_ENROLLED', message: 'You are already enrolled in this course' },
        message: 'You are already enrolled in this course',
      });
    }
    const amount = Math.round(course.price * 100);
    if (!Number.isSafeInteger(amount) || amount <= 0)
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_COURSE_PRICE', message: 'Course price is invalid' },
        message: 'Course price is invalid',
      });
    const currency = process.env.RAZORPAY_CURRENCY || 'INR';
    logStage('payment_intent', 'start');
    const { payment, created } = await createOrLoadPaymentIntent({
      user: req.user._id,
      course,
      amount,
      currency,
    });
    logStage('payment_intent');

    if (payment.amount !== amount || payment.currency !== currency) {
      return paymentOrderError(
        res,
        409,
        'PAYMENT_ORDER_STALE',
        'The course price changed while this payment was being prepared. Refresh and try again.',
      );
    }
    if (payment.status === 'pending' && payment.orderId) return paymentOrderResponse(res, payment);
    if (payment.status === 'paid')
      return res.status(409).json({
        success: false,
        error: { code: 'ALREADY_ENROLLED', message: 'You are already enrolled in this course' },
        message: 'You are already enrolled in this course',
      });

    if (!created) {
      try {
        const recoveredPayment = await recoverOrderForIntent(payment);
        if (recoveredPayment) return paymentOrderResponse(res, recoveredPayment);
        if (await releaseStaleOrderIntent(payment)) return createOrder(req, res, next);
      } catch (error) {
        console.error('Razorpay order recovery deferred:', {
          receipt: payment.receipt,
          providerStatus: error.providerStatus,
        });
      }
      return paymentOrderError(
        res,
        503,
        'PAYMENT_ORDER_PENDING',
        'Your payment setup is still processing. Please retry shortly.',
      );
    }

    let order;
    try {
      logStage('razorpay_order_create', 'start');
      order = await razorpayRequest('orders', {
        body: {
          amount,
          currency,
          receipt: payment.receipt,
          notes: { userId: req.user._id.toString(), courseId: course._id.toString() },
        },
      });
      logStage('razorpay_order_create');
    } catch (error) {
      logStage('razorpay_order_create', error.providerTimeout ? 'timeout' : 'error');
      // A transport failure or provider 5xx is ambiguous: Razorpay may have
      // created the order even though this request did not receive its ID.
      if (!error.providerStatus || error.providerStatus >= 500 || error.providerResponseInvalid) {
        try {
          const recoveredPayment = await recoverOrderForIntent(payment);
          if (recoveredPayment) return paymentOrderResponse(res, recoveredPayment);
        } catch (recoveryError) {
          console.error('Razorpay order recovery deferred:', {
            receipt: payment.receipt,
            providerStatus: recoveryError.providerStatus,
          });
        }
        return paymentOrderError(
          res,
          503,
          'PAYMENT_ORDER_PENDING',
          'Your payment setup is still processing. Please retry shortly.',
        );
      }

      try {
        await Payment.updateOne(
          { _id: payment._id, status: 'creating_order' },
          { $set: { status: 'failed' }, $unset: { activeOrderKey: 1 } },
        );
      } catch (persistenceError) {
        console.error('Could not persist Razorpay order rejection:', {
          receipt: payment.receipt,
          providerStatus: error.providerStatus,
          message: persistenceError.message,
        });
        return paymentOrderError(
          res,
          503,
          'PAYMENT_ORDER_PENDING',
          'Your payment setup is still processing. Please retry shortly.',
        );
      }
      console.error('Razorpay rejected order creation:', {
        receipt: payment.receipt,
        providerStatus: error.providerStatus,
        providerCode: error.providerCode,
      });
      return paymentOrderError(
        res,
        502,
        'PAYMENT_PROVIDER_ERROR',
        'The payment provider could not start your payment. Please try again.',
      );
    }

    if (!validOrderForIntent(order, payment)) {
      try {
        const recoveredPayment = await recoverOrderForIntent(payment);
        if (recoveredPayment) return paymentOrderResponse(res, recoveredPayment);
      } catch (error) {
        console.error('Razorpay order response recovery deferred:', {
          receipt: payment.receipt,
          providerStatus: error.providerStatus,
        });
      }
      return paymentOrderError(
        res,
        503,
        'PAYMENT_ORDER_PENDING',
        'Your payment setup is still processing. Please retry shortly.',
      );
    }

    try {
      const savedPayment = await attachRazorpayOrder(payment, order);
      return paymentOrderResponse(res, savedPayment, order);
    } catch (error) {
      // The creating_order intent remains durable so a retry can recover this
      // exact Razorpay order by its unique receipt instead of making another.
      console.error('Razorpay order created but local attachment failed:', {
        receipt: payment.receipt,
        orderId: order.id,
        message: error.message,
      });
      return paymentOrderError(
        res,
        503,
        'PAYMENT_ORDER_PENDING',
        'Your payment setup is still processing. Please retry shortly.',
      );
    }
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
      return res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_PAYMENT_CALLBACK',
          message: 'Payment verification details are incomplete',
        },
        message: 'Payment verification details are incomplete',
      });
    const payment = await Payment.findOne({ orderId, user: req.user._id });
    if (!payment)
      return res.status(404).json({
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
      return res.status(400).json({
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
  if (!secret)
    return res.status(503).json({
      success: false,
      error: { code: 'WEBHOOK_NOT_CONFIGURED', message: 'Webhook is not configured' },
    });
  if (!Buffer.isBuffer(req.body))
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_WEBHOOK_PAYLOAD', message: 'Webhook body must be raw bytes' },
    });
  const signature = req.get('x-razorpay-signature') || '';
  const expected = crypto.createHmac('sha256', secret).update(req.body).digest();
  const actual = Buffer.from(signature, 'hex');
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected))
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_WEBHOOK_SIGNATURE', message: 'Invalid webhook signature' },
    });

  let event;
  try {
    event = JSON.parse(req.body.toString('utf8'));
  } catch (_error) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_WEBHOOK_PAYLOAD', message: 'Invalid webhook payload' },
    });
  }

  const supportedEvents = ['payment.captured', 'order.paid', 'payment.failed'];
  if (!supportedEvents.includes(event.event)) return res.sendStatus(200);

  try {
    const eventId = req.get('x-razorpay-event-id');
    const entity = event.payload?.payment?.entity;
    if (!entity?.id)
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_WEBHOOK_PAYLOAD', message: 'Invalid payment event payload' },
      });

    if (event.event === 'order.paid') {
      const order = event.payload?.order?.entity;
      if (
        !order ||
        typeof entity.order_id !== 'string' ||
        order.id !== entity.order_id ||
        order.status !== 'paid' ||
        order.amount !== entity.amount ||
        order.currency !== entity.currency ||
        order.amount_paid !== entity.amount
      ) {
        return res.status(400).json({
          success: false,
          error: { code: 'WEBHOOK_ORDER_MISMATCH', message: 'Payment and order do not match' },
        });
      }
    }

    if (event.event === 'payment.failed') {
      if (typeof entity.order_id !== 'string' || !entity.order_id) return res.sendStatus(200);
      if (entity.status !== 'failed')
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_WEBHOOK_PAYLOAD', message: 'Invalid failed payment event' },
        });

      const payment = await Payment.findOne({ orderId: entity.order_id });
      // A failed attempt without a matching Gurukul order grants no access.
      if (!payment) return res.sendStatus(200);
      if (eventId && payment.webhookEvents.includes(eventId)) return res.sendStatus(200);
      if (entity.amount !== payment.amount || entity.currency !== payment.currency)
        return res.status(400).json({
          success: false,
          error: { code: 'WEBHOOK_AMOUNT_MISMATCH', message: 'Payment amount does not match' },
        });

      const filter = { _id: payment._id, status: 'pending' };
      const update = {
        $set: {
          failureCode: String(entity.error_code || 'PAYMENT_FAILED').slice(0, 100),
          failureDescription: String(entity.error_description || 'Payment attempt failed').slice(
            0,
            500,
          ),
        },
      };
      if (eventId) {
        filter.webhookEvents = { $ne: eventId };
        update.$addToSet = { webhookEvents: eventId };
      }
      // Keep the order pending so the customer can retry another payment attempt.
      await Payment.updateOne(filter, update);
      return res.sendStatus(200);
    }

    if (entity.status !== 'captured')
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_WEBHOOK_PAYLOAD', message: 'Payment is not captured' },
      });
    if (typeof entity.order_id !== 'string' || !entity.order_id) return res.sendStatus(200);

    const payment = await Payment.findOne({ orderId: entity.order_id });
    if (!payment) {
      console.error('Captured Razorpay payment has no local order:', {
        orderId: entity.order_id,
        eventId,
      });
      return res.status(500).json({
        success: false,
        error: { code: 'PAYMENT_ORDER_NOT_FOUND', message: 'Payment order is not available yet' },
      });
    }
    if (entity.amount !== payment.amount || entity.currency !== payment.currency)
      return res.status(400).json({
        success: false,
        error: { code: 'WEBHOOK_AMOUNT_MISMATCH', message: 'Payment amount does not match' },
      });

    await finalizePaidPayment(payment, entity.id, eventId);
    return res.sendStatus(200);
  } catch (error) {
    console.error('Razorpay webhook processing error:', {
      name: error.name,
      message: error.message,
    });
    return res.status(500).json({
      success: false,
      error: { code: 'WEBHOOK_PROCESSING_FAILED', message: 'Webhook processing failed' },
    });
  }
};

module.exports = { createOrder, verifyCheckout, webhook, finalizePaidPayment };
