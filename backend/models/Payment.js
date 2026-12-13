const mongoose = require('mongoose');

const paymentSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    course: { type: mongoose.Schema.Types.ObjectId, ref: 'Course', required: true, index: true },
    orderId: { type: String, required: true, unique: true, index: true },
    paymentId: { type: String, default: null, unique: true, sparse: true },
    amount: { type: Number, required: true }, // paise
    currency: { type: String, default: 'INR', required: true },
    status: { type: String, enum: ['pending', 'paid', 'failed'], default: 'pending', index: true },
    failureCode: { type: String, default: null },
    failureDescription: { type: String, default: null },
    paidAt: { type: Date, default: null },
    webhookEvents: { type: [String], default: [] },
  },
  { timestamps: true },
);

module.exports = mongoose.model('Payment', paymentSchema);
