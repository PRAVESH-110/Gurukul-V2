const mongoose = require('mongoose');

const paymentSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    course: { type: mongoose.Schema.Types.ObjectId, ref: 'Course', required: true, index: true },
    // The local intent exists before a Razorpay order ID is available.
    orderId: { type: String, default: undefined, unique: true, sparse: true },
    receipt: { type: String, default: undefined, unique: true, sparse: true },
    activeOrderKey: { type: String, default: undefined, unique: true, sparse: true },
    paymentId: { type: String, default: undefined, unique: true, sparse: true },
    amount: { type: Number, required: true }, // paise
    currency: { type: String, default: 'INR', required: true },
    status: {
      type: String,
      enum: ['creating_order', 'pending', 'paid', 'failed'],
      default: 'pending',
      index: true,
    },
    failureCode: { type: String, default: null },
    failureDescription: { type: String, default: null },
    paidAt: { type: Date, default: null },
    webhookEvents: { type: [String], default: [] },
  },
  { timestamps: true },
);

module.exports = mongoose.model('Payment', paymentSchema);
