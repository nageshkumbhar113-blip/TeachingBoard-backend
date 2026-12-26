const User = require('../models/User');
const Batch = require('../models/Batch');
const { recordCommissionForPayment, getConfig: getPartnerConfig } = require('../utils/partnerCommission');
const StudentSubscription = require('../models/StudentSubscription');
const asyncHandler = require('../utils/asyncHandler');
const AppError = require('../utils/AppError');
const razorpay = require('../utils/razorpay');
const { sendToUser } = require('../utils/fcm');
const { invalidateUserCache } = require('../middleware/auth');

// ── Helpers ──────────────────────────────────────────────────────────────────

function normalizeCode(v) { return String(v || '').trim().toUpperCase(); }

// Authenticate a student by code + PIN (works even when login is blocked
// for pending/expired accounts, which is exactly when they need to pay).
async function authStudentByPin(studentCode, pin) {
  const code = normalizeCode(studentCode);
  const student = await User.findOne({ student_code: code, role: 'student' });
  if (!student || !student.verifyPin(String(pin || '').trim())) {
    // 403 (not 401): the frontend's request() treats 401 as "session expired"
    // and triggers a global re-login popup, which would disrupt the pay flow.
    throw new AppError('Invalid student code or PIN', 403);
  }
  if (student.status === 'blocked') {
    throw new AppError('Account is blocked', 403);
  }
  return student;
}

// Resolve a paid, active batch and the price for the chosen period.
async function resolvePaidBatch(batchName, period) {
  const batch = await Batch.findOne({ name: String(batchName || '').trim() });
  if (!batch) throw new AppError('Batch not found', 404);
  if (batch.is_active === false) throw new AppError('Batch is not available', 403);

  const price = require('../utils/plans').priceOf(batch, period);
  if (!price || price <= 0) {
    throw new AppError(`This batch has no ${period} price configured`, 400);
  }
  return { batch, price };
}

// YouTube-subscriber discount (plan: 50% Discount via Self-Claim + Teacher
// Manual Approval) — applies only when: the student has an APPROVED
// SubscriberClaim (student.youtube_sub_verified_for_partner), the global
// toggle is on, the batch has no conflicting legacy Batch.discount already
// set (no stacking), and — if configured first-payment-only — this is the
// student's first-ever paid (non-trial) subscription.
// owner (2026-11-12): the YouTube-subscriber student discount is switched off (teachers' commission stays);
// the only discount is our own first-test offer
async function resolveStudentDiscount(student, batch, basePrice) {
  const offers = [await _firstTestOffer(student, basePrice), await _freeEndOffer(student, basePrice)].filter(Boolean).sort((x, y) => y.percent - x.percent);
  return offers[0] || { percent: 0, amount: basePrice, source: '' };
}
// 🎁 the free days are over (4थी / 7वी): the Digital Teacher's offer (Admin › 🎁 सूट: 30 % for 24 h) — first payment only
async function _freeEndOffer(student, basePrice) {
  const o = require('../utils/freeEndOffer').freeEndNow(student);
  if (!o) return null;
  const priorPaid = await StudentSubscription.exists({ student_code: student.student_code, payment_verified: true, is_trial: false });
  if (priorPaid) return null;
  return { percent: o.percent, amount: Math.round(basePrice * (100 - o.percent) / 100), source: 'free_end_offer', first_payment_only: true, ends: o.ends };
}
// 🎁 the free part's first-payment offer (50 % for 24 h after the first test, then 30 % until Sunday night) — the
// same one the website / the parent's pay page / WhatsApp show, for the free account made from that visitor
async function _firstTestOffer(student, basePrice) {
  if (!student?.student_code) return null;
  const GuestLead = require('../models/GuestLead');
  // every lead of this account (the team's 🎁 offer may sit on an older one) — the best offer running now
  const leads = await GuestLead.find({ converted_code: student.student_code }).sort({ created_at: -1 }).limit(5).lean();
  const offerNow = require('./guestController').offerNow;
  const o = leads.map(l => offerNow(l)).filter(Boolean).sort((x, y) => y.percent - x.percent)[0] || null;
  if (!o) return null;
  const priorPaid = await StudentSubscription.exists({ student_code: student.student_code, payment_verified: true, is_trial: false });
  if (priorPaid) return null;
  return { percent: o.percent, amount: Math.round(basePrice * (100 - o.percent) / 100), source: o.stage === 'team' ? 'team_offer' : 'first_test_offer', first_payment_only: true, ends: o.ends };
}
async function _youtubeDiscount(student, batch, basePrice) {
  const none = { percent: 0, amount: basePrice, source: '' };
  if (!student?.youtube_sub_verified_for_partner) return none;
  if (batch?.discount) return none; // no stacking with an admin batch-wide discount
  // The discount comes from that teacher's verification — it ends if the
  // admin suspends the teacher (suspension previously left it running).
  const YoutubeTeacherPartner = require('../models/YoutubeTeacherPartner');
  const partnerActive = await YoutubeTeacherPartner.exists({ _id: student.youtube_sub_verified_for_partner, status: 'active' }).catch(() => null);
  if (!partnerActive) return none;

  // cfg comes from a .lean() read, which does NOT apply Mongoose schema
  // defaults for fields missing on the stored document (unlike
  // partnerController.js's configView, which the Admin settings screen goes
  // through) — a PartnerConfig doc saved before this feature existed has no
  // student_discount_* fields at all, so they must be defaulted here the
  // same way configView does, or this silently reads them as undefined and
  // the discount never applies even though Admin's screen shows it as on.
  const cfg = await getPartnerConfig();
  const discountEnabled = cfg.student_discount_enabled !== false;
  const discountPercent = cfg.student_discount_percent ?? 50;
  const firstPaymentOnly = cfg.student_discount_first_payment_only !== false;
  if (!discountEnabled || !(discountPercent > 0)) return none;

  if (firstPaymentOnly) {
    const priorPaid = await StudentSubscription.exists({
      student_user_id: student.user_id,
      payment_verified: true,
      is_trial: false,
    });
    if (priorPaid) return none;
  }

  const percent = discountPercent;
  const amount = Math.round(basePrice * (1 - percent / 100));
  return { percent, amount, source: 'youtube_subscriber_approved', first_payment_only: firstPaymentOnly };
}

// Extend access: active status, ensure batch assigned, push expiry forward.
async function activateStudentForBatch(student, batchName, newExpiry) {
  student.status = 'active';
  // A payment upgrades a free-tier (self-registered) student to full access.
  student.free_tier = false;
  if (!Array.isArray(student.assigned_batches)) student.assigned_batches = [];
  if (!student.assigned_batches.includes(batchName)) {
    student.assigned_batches.push(batchName);
  }
  // Never shorten an existing longer subscription
  if (!student.expiry_date || newExpiry > student.expiry_date) {
    student.expiry_date = newExpiry;
  }
  if (!student.approved_at) {
    student.approved_at = new Date();
    student.approved_by = 'payment';
  }
  await student.save();
  invalidateUserCache('student', student.user_id);
  // the WhatsApp bot: this family paid — offers and pay reminders stop, the login message goes out
  const WABOT = require('../utils/waBot');
  if (WABOT.on() && student.student_code) {
    // with what was paid (the newest verified payment): the parent's message shows the amount, the plan and till when
    Promise.all([
      require('../models/GuestLead').findOne({ converted_code: student.student_code }, 'gid').lean(),
      StudentSubscription.findOne({ student_code: student.student_code, payment_verified: true, is_trial: false }, 'amount period batch expiry_date razorpay_payment_id').sort({ created_at: -1 }).lean(),
    ]).then(([l, sub]) => { if (l) WABOT.notify(l.gid, 'paid', { code: student.student_code, amount: sub?.amount || 0, period: sub?.period || '', till: sub?.expiry_date || student.expiry_date || null, pay_id: sub?.razorpay_payment_id || '', series: require('../utils/seriesInfo').cleanName(batchName) }); })
      .catch(err => console.warn('[wa bot] paid', err.message));
  }
}

exports.activateStudentForBatch = activateStudentForBatch;

// ── one order at a time (owner 2026-12-04): Pay pressed again within 30 minutes → the same order (Razorpay takes
// one payment per order, so the family cannot pay twice by mistake); paid in the last 10 minutes → no new order
async function sameOrderAgain(student, batchName, period, amount) {
  const since = new Date(Date.now() - 30 * 60e3);
  const paid = await StudentSubscription.findOne({ student_user_id: student.user_id, batch: batchName, period, payment_verified: true, start_date: { $gte: new Date(Date.now() - 10 * 60e3) } }, '_id').lean();
  if (paid) return { paid: true };
  const open = await StudentSubscription.findOne({ student_user_id: student.user_id, batch: batchName, period, amount, payment_verified: false, status: 'created', created_at: { $gte: since }, razorpay_order_id: { $ne: '' } }, 'razorpay_order_id').sort({ created_at: -1 }).lean();
  return open ? { order_id: open.razorpay_order_id } : null;
}
exports.sameOrderAgain = sameOrderAgain;

// ── ✅ a payment is counted ONCE (owner 2026-12-04) ───────────────────────────
// The app's verify, the public verify and Razorpay's webhook may arrive at the same moment. The row is claimed with
// one atomic update (payment_verified false → true); only the call that wins extends the account and records the
// सूट entry — the others answer "already". amountPaise (webhook): must equal the order's amount, else nothing opens.
async function claimAndActivate(orderId, paymentId, { studentUserId = '', amountPaise = null } = {}) {
  const q = { razorpay_order_id: orderId, ...(studentUserId ? { student_user_id: studentUserId } : {}) };
  const sub0 = await StudentSubscription.findOne(q);
  if (!sub0) return { notFound: true };
  if (sub0.payment_verified) return { already: true, sub: sub0 };
  if (amountPaise != null && Math.round(Number(amountPaise)) !== Math.round(Number(sub0.amount) * 100)) {
    await StudentSubscription.updateOne({ _id: sub0._id, payment_verified: { $ne: true } }, { $set: { status: 'failed', amount_mismatch: Math.round(Number(amountPaise)) / 100, razorpay_payment_id: paymentId } });
    console.warn('[payment] amount mismatch', orderId, amountPaise, sub0.amount);
    return { mismatch: true };
  }
  const sub = await StudentSubscription.findOneAndUpdate(
    { _id: sub0._id, payment_verified: { $ne: true } },
    { $set: { payment_verified: true, razorpay_payment_id: paymentId, status: 'active', start_date: new Date() } },
    { new: true });
  if (!sub) return { already: true, sub: sub0 };
  const student = await User.findOne({ user_id: sub.student_user_id, role: 'student' });
  if (!student) return { noStudent: true, sub };
  // Extend from the later of now / current expiry so renewals stack
  const base = (student.expiry_date && student.expiry_date > new Date()) ? student.expiry_date : new Date();
  sub.prev_expiry = student.expiry_date || null;
  sub.prev_free_tier = student.free_tier === true;
  sub.expiry_date = StudentSubscription.computeExpiry(sub.period, base, 1, sub.batch);
  await sub.save();
  await activateStudentForBatch(student, sub.batch, sub.expiry_date);
  await recordCommissionForPayment(sub, student);
  return { done: true, sub, student };
}
exports.claimAndActivate = claimAndActivate;

// ── Public config (frontend needs the key id to open Checkout) ────────────────

exports.getConfig = asyncHandler(async (_req, res) => {
  res.json({
    success: true,
    configured: razorpay.isConfigured(),
    key_id: razorpay.getKeyId(),
  });
});

// ── Price preview, with any YouTube-subscriber discount applied ──────────────
// Body: { student_code, pin, batch, period } — same auth pattern as every
// other student-facing payment route. Lets the plan-select screen show the
// discounted price (with a badge) BEFORE the student commits to createOrder.

exports.previewPrice = asyncHandler(async (req, res) => {
  const period = String(req.body.period || '').trim();
  if (!require('../utils/plans').isPeriod(period)) {
    throw new AppError('period must be monthly, quarterly, halfyearly or yearly', 400);
  }

  const student = await authStudentByPin(req.body.student_code, req.body.pin);
  const { batch, price } = await resolvePaidBatch(req.body.batch, period);
  const discount = await resolveStudentDiscount(student, batch, price);

  res.json({
    success: true,
    original_price: price,
    discounted_price: discount.amount,
    discount_percent: discount.percent,
    // eligibility disclosure for the plan screen
    discount_reason: discount.source,
    discount_first_payment_only: discount.first_payment_only === true,
    discount_ends: discount.ends || null,
  });
});

// ── Create a Razorpay order (student_code + PIN authenticated) ────────────────
// Body: { student_code, pin, batch, period: 'monthly' | 'yearly' }

exports.createOrder = asyncHandler(async (req, res) => {
  const period = String(req.body.period || '').trim();
  if (!require('../utils/plans').isPeriod(period)) {
    throw new AppError('period must be monthly, quarterly, halfyearly or yearly', 400);
  }

  const student = await authStudentByPin(req.body.student_code, req.body.pin);
  const { batch, price } = await resolvePaidBatch(req.body.batch, period);

  // Server computes the amount — never trust the client.
  const discount = await resolveStudentDiscount(student, batch, price);
  const again = await sameOrderAgain(student, batch.name, period, discount.amount);
  if (again) return res.status(again.paid ? 409 : 201).json(again.paid ? { success: false, message: 'या class चे पैसे आत्ताच भरले आहेत ✅ — app परत उघडा' } : {
    success: true, order_id: again.order_id, amount: discount.amount * 100, currency: 'INR', key_id: razorpay.getKeyId(), batch: batch.name, period,
    original_price: price, discount_percent: discount.percent, prefill: { name: student.name, contact: student.mobile || '' }, reused: true });

  const order = await razorpay.createOrder({
    amount: discount.amount * 100, // paise
    currency: 'INR',
    receipt: `tb_${student.student_code}_${Date.now()}`,
    notes: {
      student_code: student.student_code,
      student_user_id: student.user_id,
      batch: batch.name,
      period,
    },
  });

  await StudentSubscription.create({
    student_user_id: student.user_id,
    student_code: student.student_code,
    batch: batch.name,
    period,
    amount: discount.amount,
    currency: 'INR',
    razorpay_order_id: order.id,
    status: 'created',
    is_trial: false,
    discount_applied_percent: discount.percent,
    discount_source: discount.source,
  });

  res.status(201).json({
    success: true,
    order_id: order.id,
    amount: order.amount, // paise
    currency: order.currency,
    key_id: razorpay.getKeyId(),
    batch: batch.name,
    period,
    original_price: price,
    discount_percent: discount.percent,
    prefill: { name: student.name, contact: student.mobile || '' },
  });
});

// ── Free trial: discontinued ──────────────────────────────────────────────────
// Replaced by the free-chapter model (first chapter of every subject is free
// for every account, see utils/contentAccess.js). Kept as a stub so old app
// versions that still call it get a clear message instead of a 404.

exports.startTrial = asyncHandler(async (_req, _res) => {
  throw new AppError('Free trial has been replaced by free chapters. Register and open the free chapter, or subscribe to unlock everything.', 410);
});

// ── Verify payment synchronously from the Checkout success handler ───────────
// Body: { student_code, pin, razorpay_order_id, razorpay_payment_id, razorpay_signature }
// This does not replace the webhook (kept as an idempotent backup) — it gives
// an immediate activation path that does not depend on Razorpay's webhook
// delivery reaching this server (webhook URL misconfiguration, retries, etc.
// would otherwise leave a paying student stuck in "pending").

exports.verifyPayment = asyncHandler(async (req, res) => {
  const student = await authStudentByPin(req.body.student_code, req.body.pin);

  const orderId    = String(req.body.razorpay_order_id   || '').trim();
  const paymentId  = String(req.body.razorpay_payment_id || '').trim();
  const signature  = String(req.body.razorpay_signature  || '').trim();
  if (!orderId || !paymentId || !signature) {
    throw new AppError('razorpay_order_id, razorpay_payment_id and razorpay_signature are required', 400);
  }

  if (!razorpay.verifyPaymentSignature(orderId, paymentId, signature)) {
    throw new AppError('Payment verification failed', 400);
  }

  const r = await claimAndActivate(orderId, paymentId, { studentUserId: student.user_id });
  if (r.notFound) throw new AppError('Order not found', 404);
  if (r.already) return res.json({ success: true, message: 'Already verified', student: { status: student.status } });
  const st = r.student || student;
  res.json({ success: true, message: 'Payment verified', student: { status: st.status, expiry_date: st.expiry_date } });
});

// ── Verify payment WITHOUT a PIN (external-browser checkout flow) ────────────
// Body: { razorpay_order_id, razorpay_payment_id, razorpay_signature }
// The student's PIN can't safely travel to an external browser tab (would
// show up in URLs/browser history), so this endpoint relies purely on
// Razorpay's signature as proof — the same trust model the webhook already
// uses below. order_id ties the payment back to exactly one student via the
// StudentSubscription row created at order time; nothing else identifies
// "who" here, which is fine since only Razorpay can produce a valid signature
// for a given order_id + payment_id pair.
exports.verifyPaymentPublic = asyncHandler(async (req, res) => {
  const orderId   = String(req.body.razorpay_order_id   || '').trim();
  const paymentId = String(req.body.razorpay_payment_id || '').trim();
  const signature = String(req.body.razorpay_signature  || '').trim();
  if (!orderId || !paymentId || !signature) {
    throw new AppError('razorpay_order_id, razorpay_payment_id and razorpay_signature are required', 400);
  }

  if (!razorpay.verifyPaymentSignature(orderId, paymentId, signature)) {
    throw new AppError('Payment verification failed', 400);
  }

  // ➕ a teacher's order for student accounts (Teacher app): accounts are made now
  const TeacherOrder = require('../models/TeacherOrder');
  if (await TeacherOrder.exists({ razorpay_order_id: orderId })) {
    await require('./teacherOrderController').markPaid(orderId, paymentId);
    return res.json({ success: true, message: 'Payment verified' });
  }

  const r = await claimAndActivate(orderId, paymentId);
  if (r.notFound) throw new AppError('Order not found', 404);
  if (r.noStudent) throw new AppError('Student not found', 404);
  res.json({ success: true, message: r.already ? 'Already verified' : 'Payment verified' });
});

// ── Razorpay webhook (public; verified by signature on RAW body) ──────────────

exports.webhook = asyncHandler(async (req, res) => {
  const signature = req.headers['x-razorpay-signature'];
  // req.rawBody is captured by the express.json verify hook in app.js
  const rawBody = req.rawBody || Buffer.from(JSON.stringify(req.body || {}));

  if (!razorpay.verifyWebhookSignature(rawBody, signature)) {
    return res.status(400).json({ success: false, message: 'Invalid signature' });
  }

  const event = req.body?.event;
  const paymentEntity = req.body?.payload?.payment?.entity;

  // Only act on successful payment events
  if (event === 'payment.captured' || event === 'order.paid') {
    const orderId = paymentEntity?.order_id;
    const paymentId = paymentEntity?.id;
    if (!orderId || !paymentId) {
      return res.status(200).json({ success: true, message: 'Ignored (no order/payment id)' });
    }

    // YouTube Teacher Partner subscriptions share this one webhook (no new
    // Render service) — distinguished by order.notes.type, set at order-create
    // time in youtubeTeacherPaymentController.createSubscriptionOrder.
    // ➕ a teacher's order for student accounts (Teacher app)
    if (paymentEntity?.notes?.type === 'teacher_students') {
      await require('./teacherOrderController').markPaid(orderId, paymentId).catch(err => console.warn('teacher order:', err.message));
      return res.status(200).json({ success: true, message: 'Teacher order processed' });
    }

    if (paymentEntity?.notes?.type === 'youtube_teacher_subscription') {
      const YoutubeTeacherSubscription = require('../models/YoutubeTeacherSubscription');
      const ytSub = await YoutubeTeacherSubscription.findOne({ razorpay_order_id: orderId });
      if (!ytSub) return res.status(200).json({ success: true, message: 'Ignored (unknown order)' });
      if (ytSub.payment_verified) return res.status(200).json({ success: true, message: 'Already processed' });

      ytSub.razorpay_payment_id = paymentId;
      ytSub.payment_verified = true;
      ytSub.status = 'active';
      const startsAt = await YoutubeTeacherSubscription.renewalStart(ytSub.youtube_teacher_id, ytSub._id);
      ytSub.start_date = startsAt;
      ytSub.expiry_date = YoutubeTeacherSubscription.computeExpiry(ytSub.plan_type, startsAt);
      await ytSub.save();

      return res.status(200).json({ success: true, message: 'Payment processed' });
    }

    const r = await claimAndActivate(orderId, paymentId, { amountPaise: paymentEntity?.amount });
    if (r.notFound) return res.status(200).json({ success: true, message: 'Ignored (unknown order)' });
    if (r.mismatch) return res.status(200).json({ success: true, message: 'Amount mismatch — not activated' });
    if (r.already) return res.status(200).json({ success: true, message: 'Already processed' });
    if (r.noStudent) return res.status(200).json({ success: true, message: 'Ignored (student gone)' });
    return res.status(200).json({ success: true, message: 'Payment processed' });
  }

  // ↩️ a refund made here (Admin) or on the Razorpay dashboard: recorded, the account follows (owner 2026-12-04)
  if (/^refund\.(created|processed|failed)$/.test(String(event || ''))) {
    const rf = req.body?.payload?.refund?.entity;
    if (rf?.payment_id) await noteRefund(rf.payment_id, { refund_id: rf.id, amount: Number(rf.amount || 0) / 100, status: event === 'refund.failed' ? 'failed' : event === 'refund.processed' ? 'processed' : 'pending', by: 'razorpay', reason: rf.notes?.reason || 'Razorpay dashboard' });
    return res.status(200).json({ success: true, message: 'Refund noted' });
  }

  // Acknowledge other events so Razorpay stops retrying
  return res.status(200).json({ success: true, message: 'Event ignored' });
});

// ── Subscription status for a student (code + PIN) ────────────────────────────
// Body: { student_code, pin }

exports.getStatus = asyncHandler(async (req, res) => {
  const student = await authStudentByPin(req.body.student_code, req.body.pin);
  const subs = await StudentSubscription.find({ student_user_id: student.user_id })
    .sort({ created_at: -1 })
    .lean();

  res.json({
    success: true,
    student: {
      student_code: student.student_code,
      status: student.status,
      expiry_date: student.expiry_date,
      assigned_batches: student.assigned_batches || [],
    },
    subscriptions: subs.map(s => ({
      batch: s.batch,
      period: s.period,
      amount: s.amount,
      status: s.status,
      is_trial: s.is_trial,
      payment_verified: s.payment_verified,
      start_date: s.start_date,
      expiry_date: s.expiry_date,
    })),
  });
});

// ── Admin: students who started a paid checkout but never completed it ───────
// A Razorpay order is written as status:'created' the moment the student
// picks a plan; it only flips to 'active' after verifyPayment/webhook. Any
// 'created' row still sitting there after a grace period is a real drop-off
// — a lead who showed buying intent for a specific paid plan, worth calling.
exports.getPendingPayments = asyncHandler(async (req, res) => {
  const GRACE_MS = 15 * 60 * 1000; // ignore attempts from the last 15 min — likely still mid-checkout
  const cutoff = new Date(Date.now() - GRACE_MS);

  const abandoned = await StudentSubscription.find({
    status: 'created',
    period: { $in: require('../utils/plans').PERIODS },
    created_at: { $lte: cutoff },
  }).sort({ created_at: -1 }).limit(200).lean();

  if (!abandoned.length) return res.json({ success: true, data: [] });

  const userIds = [...new Set(abandoned.map(s => s.student_user_id))];
  const students = await User.find({ user_id: { $in: userIds } })
    .select('user_id name mobile student_code status assigned_batches')
    .lean();
  const studentMap = new Map(students.map(s => [s.user_id, s]));

  // A student who backs out and retries the same batch (common — they
  // reopen the plan screen, pick a plan, bail again) writes a NEW 'created'
  // row each time via createOrder, since orders are never reused/updated.
  // Collapse those into one follow-up entry per student+batch, keeping the
  // most recent attempt (abandoned is already sorted created_at desc).
  const seen = new Set();
  const data = abandoned
    .map(sub => {
      const student = studentMap.get(sub.student_user_id);
      if (!student) return null;
      // Already has access to this batch (this attempt or a later retry
      // succeeded) — nothing to follow up on.
      if ((student.assigned_batches || []).includes(sub.batch)) return null;
      const dedupeKey = `${sub.student_user_id}|${sub.batch}`;
      if (seen.has(dedupeKey)) return null;
      seen.add(dedupeKey);
      return {
        student_code: student.student_code,
        name: student.name,
        mobile: student.mobile,
        batch: sub.batch,
        period: sub.period,
        amount: sub.amount,
        started_at: sub.created_at,
      };
    })
    .filter(Boolean);

  res.json({ success: true, data });
});

// ── Admin: revenue summary (total / today / this month) ──────────────────────
// Sums the `amount` of every verified payment. created_at is used as the
// revenue date — Razorpay orders are captured within minutes of creation in
// this flow, so it's an accurate enough proxy without a separate paid_at field.
exports.getRevenueSummary = asyncHandler(async (req, res) => {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

  const sum = async match => {
    const rows = await StudentSubscription.aggregate([
      { $match: match },
      { $group: { _id: null, total: { $sum: { $subtract: ['$amount', { $ifNull: ['$refunded_amount', 0] }] } } } },   // minus refunds
    ]);
    return rows[0]?.total || 0;
  };

  const [total, today, month] = await Promise.all([
    sum({ payment_verified: true }),
    sum({ payment_verified: true, created_at: { $gte: startOfToday } }),
    sum({ payment_verified: true, created_at: { $gte: startOfMonth } }),
  ]);

  res.json({ success: true, data: { total, today, month } });
});

// ── CRON: Subscription expiry reminders (called by cron-job.org daily) ───────
// Same auth pattern as feeController.processReminders — a daily hit from an
// external scheduler, guarded by a shared secret. Fires once per student per
// expiry_date (expiry_notified_for tracks the last one notified), so it's
// safe to run daily across the whole D-8..D-0 window without re-spamming —
// but fires again after a renewal produces a new expiry_date.
exports.processExpiryReminders = asyncHandler(async (req, res) => {
  const secret   = String(req.headers['x-cron-secret'] || '').trim();
  const expected = String(process.env.CRON_SECRET || '').trim();
  if (!expected || !require('../utils/safeEqual')(secret, expected)) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }

  const now = new Date();
  const windowEnd = new Date(now);
  windowEnd.setDate(windowEnd.getDate() + 8);

  const students = await User.find({
    role: 'student',
    status: 'active',
    expiry_date: { $gte: now, $lte: windowEnd },
    device_token: { $exists: true, $nin: [null, ''] },
  }).lean();

  let notified = 0;
  for (const student of students) {
    const already = student.expiry_notified_for &&
      new Date(student.expiry_notified_for).getTime() === new Date(student.expiry_date).getTime();
    if (already) continue;

    const daysLeft = Math.max(0, Math.ceil((new Date(student.expiry_date) - now) / 86400000));
    const title = '⏰ Subscription लवकरच संपणार आहे';
    const body  = daysLeft > 0
      ? `${student.name} ची subscription ${daysLeft} दिवसात संपेल. वेळेत renew करा, अन्यथा access बंद होईल.`
      : `${student.name} ची subscription आज संपते. वेळेत renew करा.`;

    await sendToUser(student.device_token, title, body, {
      type: 'subscription_expiry',
      student_code: student.student_code,
      days_left: String(daysLeft),
    }).catch(err => console.warn('Expiry FCM error:', err.message));

    await User.updateOne({ user_id: student.user_id }, { $set: { expiry_notified_for: student.expiry_date } });
    notified++;
  }

  res.json({ success: true, notified_count: notified, checked: students.length });
});

// ── ↩️ refunds (owner 2026-12-04) ────────────────────────────────────────────
// Admin › Students › ⋮ › ↩️ Refund: the student's online payments; a full or part refund (normal speed — Razorpay
// charges nothing for it; its fee on the payment is not returned). The Admin PIN again. A full refund takes this
// payment's time off the account (back to free when nothing else is paid) and cancels its सूट entry; a part refund
// leaves the account. The same happens when the refund is made on the Razorpay dashboard (webhook).
const { reverseEntry } = require('../utils/partnerCommission');
const CommissionEntry = require('../models/CommissionEntry');
const REFUND_REASONS = { parent: 'पालकांची विनंती', double: 'चुकून दोनदा भरले', tech: 'तांत्रिक अडचण', other: 'इतर' };

async function applyRefund(sub) {
  const counted = (sub.refunds || []).filter(r => r.status !== 'failed').reduce((a, r) => a + (Number(r.amount) || 0), 0);
  sub.refunded_amount = Math.round(counted * 100) / 100;
  const full = sub.refunded_amount >= Number(sub.amount || 0) - 0.5;
  if (full && sub.status !== 'refunded') {
    sub.status = 'refunded';
    const student = await User.findOne({ user_id: sub.student_user_id, role: 'student' });
    if (student) {
      // this payment's time comes off: the account's end goes back by it (never into the past by more than now)
      const from = sub.prev_expiry && sub.start_date && sub.prev_expiry > sub.start_date ? sub.prev_expiry : sub.start_date;
      const span = sub.expiry_date && from ? Math.max(0, new Date(sub.expiry_date) - new Date(from)) : 0;
      const now = Date.now(), cur = student.expiry_date ? new Date(student.expiry_date).getTime() : now;
      const next = span ? cur - span : now - 60e3;
      student.expiry_date = new Date(Math.max(next, Math.min(now - 60e3, next)));
      // nothing paid left → the account is as before its first payment (a free account again)
      const otherPaid = await StudentSubscription.exists({ student_user_id: student.user_id, payment_verified: true, is_trial: false, status: { $ne: 'refunded' }, _id: { $ne: sub._id } });
      if (!otherPaid) {
        const first = await StudentSubscription.findOne({ student_user_id: student.user_id, payment_verified: true, is_trial: false }, 'prev_free_tier').sort({ start_date: 1 }).lean();
        if (first?.prev_free_tier === true || student.expiry_date.getTime() <= now) student.free_tier = true;
      }
      await student.save();
      invalidateUserCache('student', student.user_id);
    }
    // the सूट entry of this payment is cancelled
    const ce = sub.razorpay_payment_id ? await CommissionEntry.findOne({ razorpay_payment_id: sub.razorpay_payment_id, type: 'commission' }).lean() : null;
    if (ce) await reverseEntry(ce._id, 'Refund').catch(e => console.warn('refund: सूट entry', e.message));
  }
  await sub.save();
  // the team member's sale of the month goes down by it (NKs Team app › 🎯 target)
  const WABOT = require('../utils/waBot');
  if (WABOT.on() && sub.student_code && sub.razorpay_payment_id) {
    require('../models/GuestLead').findOne({ converted_code: sub.student_code }, 'gid').lean()
      .then(l => { if (l) WABOT.notify(l.gid, 'refund', { pay_id: sub.razorpay_payment_id, amount: sub.refunded_amount }); })
      .catch(e => console.warn('[wa bot] refund', e.message));
  }
  return sub;
}
// the webhook (or our own call's answer): one refund recorded once, its status kept up to date
async function noteRefund(paymentId, { refund_id = '', amount = 0, status = 'pending', by = 'razorpay', reason = '', note = '' }) {
  const sub = await StudentSubscription.findOne({ razorpay_payment_id: paymentId });
  if (!sub) return null;
  const have = (sub.refunds || []).find(r => refund_id && r.refund_id === refund_id);
  if (have) { if (status !== 'pending' || have.status === 'pending') have.status = status; }
  else sub.refunds.push({ refund_id, amount, status, by, reason, note, at: new Date() });
  sub.markModified('refunds');
  return applyRefund(sub);
}

exports.adminStudentPayments = asyncHandler(async (req, res) => {
  const code = String(req.params.code || '').trim().toUpperCase();
  const rows = await StudentSubscription.find({ student_code: code, payment_verified: true, is_trial: false, razorpay_payment_id: { $exists: true, $ne: '' } })
    .select('batch period amount refunded_amount refunds status start_date expiry_date razorpay_payment_id created_at source').sort({ created_at: -1 }).limit(20).lean();
  const tests = await require('../models/Attempt').countDocuments({ student_code: code, submitted_at: { $gte: rows[0]?.start_date || new Date() } }).catch(() => 0);
  res.json({ success: true, data: rows.map(r => ({ id: String(r._id), batch: r.batch, period: r.period, amount: r.amount, refunded: r.refunded_amount || 0, left: Math.max(0, (r.amount || 0) - (r.refunded_amount || 0)), status: r.status, paid_at: r.start_date || r.created_at, payment_id: r.razorpay_payment_id, refunds: r.refunds || [], days: Math.floor((Date.now() - new Date(r.start_date || r.created_at)) / 864e5) })), tests_since: tests, reasons: REFUND_REASONS });
});

exports.adminRefund = asyncHandler(async (req, res) => {
  const ADMIN_SEC = require('../utils/adminSecurity');
  const wait = ADMIN_SEC.blocked();
  if (wait) return res.status(429).json({ success: false, message: `खूप चुकीचे प्रयत्न — ${wait} सेकंदांनी पुन्हा करा` });
  const admin = await User.findOne({ role: 'admin' });
  let ok = false; try { ok = !!admin && admin.verifyPin(String(req.body.pin || '').trim()); } catch { ok = false; }
  if (!ok) { ADMIN_SEC.noteTry(); ADMIN_SEC.fail(req, 'refund_pin'); throw new AppError('Admin PIN चुकीचा', 403); /* not 401: the Admin stays logged in */ }
  const sub = await StudentSubscription.findById(String(req.body.subscription_id || '')).catch(() => null);
  if (!sub || !sub.payment_verified || !sub.razorpay_payment_id) throw new AppError('हे online payment सापडले नाही', 404);
  if ((sub.refunds || []).some(r => r.status === 'pending' && r.by === 'admin' && Date.now() - new Date(r.at) < 10 * 60e3)) throw new AppError('या payment चा refund आत्ताच चालू आहे — थोड्या वेळाने पाहा', 409);
  const left = Math.round((Number(sub.amount || 0) - Number(sub.refunded_amount || 0)) * 100) / 100;
  const amount = Math.round(Number(req.body.amount) * 100) / 100;
  if (!(amount >= 1) || amount > left) throw new AppError(`रक्कम ₹1 ते ₹${left} मध्ये हवी`, 400);
  const reasonKey = String(req.body.reason || ''), reason = REFUND_REASONS[reasonKey] || REFUND_REASONS.other, note = String(req.body.note || '').slice(0, 300);
  // claim first (no two refunds at once), then ask Razorpay
  sub.refunds.push({ refund_id: '', amount, reason, note, by: 'admin', status: 'pending', at: new Date() });
  sub.markModified('refunds'); await sub.save();
  let rf;
  try { rf = await razorpay.refundPayment(sub.razorpay_payment_id, Math.round(amount * 100), { reason, student_code: sub.student_code }); }
  catch (e) {
    const last = sub.refunds[sub.refunds.length - 1]; last.status = 'failed'; last.note = (note + ' · ' + e.message).slice(0, 300);
    sub.markModified('refunds'); await sub.save();
    throw new AppError('Razorpay ने refund नाकारला: ' + e.message, 502);
  }
  const last = sub.refunds[sub.refunds.length - 1];
  last.refund_id = rf.id || ''; last.status = rf.status === 'processed' ? 'processed' : 'pending';
  sub.markModified('refunds');
  await applyRefund(sub);
  const student = await User.findOne({ user_id: sub.student_user_id }, 'expiry_date free_tier').lean();
  res.json({ success: true, data: { refund_id: rf.id, amount, status: last.status, full: sub.status === 'refunded', expiry_date: student?.expiry_date || null, free: !!student?.free_tier } });
});
exports._applyRefund = applyRefund;
