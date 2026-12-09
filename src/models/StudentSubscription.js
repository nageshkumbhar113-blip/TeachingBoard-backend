const { mongoose } = require('../config/db');

/**
 * StudentSubscription — one record per batch purchase / trial.
 * Keyed by string identifiers (student_user_id / student_code / batch name)
 * to match the rest of the codebase (User.user_id, assigned_batches store names).
 */
const studentSubscriptionSchema = new mongoose.Schema(
  {
    // Who
    student_user_id: { type: String, required: true, index: true, trim: true }, // User.user_id
    student_code:    { type: String, required: true, index: true, trim: true },

    // What
    batch:  { type: String, required: true, trim: true }, // batch name
    period: { type: String, enum: ['trial', 'monthly', 'quarterly', 'halfyearly', 'yearly'], required: true },

    // Money (stored in rupees; Razorpay order uses paise)
    amount:   { type: Number, default: 0, min: 0 },
    currency: { type: String, default: 'INR' },

    // Razorpay
    razorpay_order_id:   { type: String, index: true, default: '' },
    razorpay_payment_id: { type: String, unique: true, sparse: true },
    razorpay_signature:  { type: String, default: '' },
    payment_verified:    { type: Boolean, default: false, index: true },

    // Lifecycle
    status: {
      type: String,
      enum: ['created', 'active', 'expired', 'cancelled', 'failed', 'refunded'],
      default: 'created',
      index: true,
    },
    is_trial:    { type: Boolean, default: false },
    start_date:  { type: Date, default: null },
    expiry_date: { type: Date, default: null, index: true },

    // A Razorpay order created but abandoned (checkout closed without
    // paying) stays status:'created' forever — dedupe flag for the
    // one-time "complete your payment" nudge (see notificationScheduler.js).
    payment_reminder_sent: { type: Boolean, default: false },

    // Audit trail when a YouTube-subscriber discount was applied to `amount`
    // at order-creation time (paymentController.resolvePaidBatch) — empty/0
    // for every ordinary full-price order.
    discount_applied_percent: { type: Number, default: 0, min: 0, max: 100 },
    discount_source:          { type: String, default: '', trim: true }, // e.g. 'youtube_subscriber_approved'

    // 'admin_bulk' = paid offline to the admin and created by Admin › Students › Import
    // (razorpay_payment_id then holds a "bulk:<import>:<student>:<batch>" key so a repeated
    // import never records the money twice).
    // 'teacher_bulk' = a teacher made the account in the Teacher app and paid for it (TeacherOrder): `amount`
    // is what was really paid, after the teacher's सूट (discount_source 'teacher_discount').
    source:     { type: String, enum: ['online', 'admin_bulk', 'teacher_bulk'], default: 'online' },
    paid_by_teacher:     { type: String, default: '', trim: true },
    import_id:  { type: String, default: '', index: true },
    list_price: { type: Number, default: 0, min: 0 }, // price before the discount
    // the student's expiry before this payment (a full refund gives exactly this time back) — 2026-12-04
    prev_expiry: { type: Date, default: null },
    prev_free_tier: { type: Boolean, default: null },
    // the webhook's amount did not match the order → not activated (Admin sees it)
    amount_mismatch: { type: Number, default: null },
    // ↩️ refunds (Admin › Students › ↩️ Refund, or the Razorpay dashboard through the webhook)
    refunds: [{
      _id: false,
      refund_id: { type: String, default: '' },
      amount:    { type: Number, default: 0 },          // rupees
      reason:    { type: String, default: '' },
      note:      { type: String, default: '' },
      by:        { type: String, default: '' },         // 'admin' | 'razorpay'
      at:        { type: Date, default: Date.now },
      status:    { type: String, default: 'pending' },  // pending | processed | failed
    }],
    refunded_amount: { type: Number, default: 0 },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
    versionKey: false,
  }
);

studentSubscriptionSchema.index({ student_code: 1, status: 1 });
studentSubscriptionSchema.index({ student_user_id: 1, batch: 1 });

// The academic year ends April 30 — students get promoted to the next class
// each year, so a subscription (monthly or yearly) should never grant access
// past that boundary even if its rolling period would otherwise extend
// further. Returns the nearest upcoming April 30 on/after `from`.
function _nextAprilThirty(from) {
  const year = from.getFullYear();
  const aprilThirtyThisYear = new Date(year, 3, 30, 23, 59, 59, 999); // month 3 = April
  return from <= aprilThirtyThisYear ? aprilThirtyThisYear : new Date(year + 1, 3, 30, 23, 59, 59, 999);
}

// Compute expiry from a start date + period.
// batch (optional): an exam-group course (MAHATET …) has no school year → no 30 April cap (owner 2026-12-09)
studentSubscriptionSchema.statics.computeExpiry = function (period, from = new Date(), trialDays = 1, batch = '') {
  const d = new Date(from);
  if (period === 'trial')   d.setDate(d.getDate() + (Number(trialDays) || 1));
  const plan = require('../utils/plans').planOf(period);
  if (plan) d.setDate(d.getDate() + plan.days);

  const examGroup = !!batch && require('../utils/engineCourses').groupOfName(batch) === 'exam';
  if (plan && plan.cap !== false && !examGroup) {   // 3 / 6 months: the full 90 / 180 days (owner 2026-12-06)
    const cap = _nextAprilThirty(from);
    if (d > cap) return cap;
  }
  return d;
};

module.exports = mongoose.models.StudentSubscription ||
  mongoose.model('StudentSubscription', studentSubscriptionSchema);
