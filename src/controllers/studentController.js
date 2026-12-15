const { randomUUID } = require('crypto');
const User = require('../models/User');
const asyncHandler = require('../utils/asyncHandler');
const AppError = require('../utils/AppError');
const { normalizeExpiryDate } = require('../utils/accountStatus');
const Batch = require('../models/Batch');
const { hasFullAccess, freeUntil } = require('../utils/contentAccess');
const { invalidateUserCache } = require('../middleware/auth');

function normalizeBatches(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(item => String(item || '').trim()).filter(Boolean))];
}

function normalizeStudentCode(value) {
  return String(value || '').trim().toUpperCase();
}

function normalizePin(value) {
  return String(value || '').trim();
}

const { isWeakPin } = require('../utils/pin');
const { isValidMobile } = require('../utils/mobile');

function normalizeDate(value) {
  const clean = String(value || '').trim();
  if (!clean) return null;
  const parsed = new Date(clean);
  if (Number.isNaN(parsed.getTime())) {
    throw new AppError('Invalid expiry date', 400);
  }
  return new Date(parsed.toISOString().slice(0, 10));
}

function serializeStudent(student) {
  return {
    id: student.user_id,
    name: student.name,
    role: student.role,
    student_code: student.student_code || '',
    mobile: student.mobile || '',
    status: student.status || 'active',
    assigned_batches: normalizeBatches(student.assigned_batches),
    expiry_date: normalizeExpiryDate(student.expiry_date),
    referred_by_teacher: student.referred_by_teacher || '',
    approved_at: student.approved_at || null,
    approved_by: student.approved_by || '',
    last_login_at: student.last_login_at || null,
    request_source: student.request_source || 'admin',
    created_at: student.created_at || null,
    updated_at: student.updated_at || null,
    school_name: student.school_name || '',
    device_bound: !!student.device_id,
    device_bound_at: student.device_bound_at || null,
    shared_device: !!student.shared_device,
    free_tier: !!student.free_tier,
    access_level: hasFullAccess(student) ? 'full' : 'free',
    // free plan: the day its free days end (Admin shows 🔒 बंद / ⏳ बाकी); '' = no such limit
    free_until: freeUntil(student)?.toISOString() || '',
    maha_free_n: student.maha_free_n || 0,
  };
}

exports.getStudents = asyncHandler(async (req, res) => {
  const limit = Math.min(Math.max(parseInt(req.query.limit) || 500, 1), 1000);
  const skip  = Math.max(parseInt(req.query.skip) || 0, 0);
  const students = await User.find({ role: 'student' }).sort({ created_at: -1 }).skip(skip).limit(limit).lean();
  res.json({
    success: true,
    count: students.length,
    skip,
    limit,
    data: students.map(serializeStudent),
  });
});

exports.createStudent = asyncHandler(async (req, res) => {
  const studentCode = normalizeStudentCode(req.body.student_code);
  const name = String(req.body.name || '').trim();
  const pin = normalizePin(req.body.pin);
  const status = String(req.body.status || 'active').trim().toLowerCase();

  if (!studentCode) throw new AppError('student_code is required', 400);
  if (!name) throw new AppError('name is required', 400);
  if (!isValidMobile(req.body.mobile)) throw new AppError('A valid 10-digit mobile number is required', 400);
  if (!pin || !/^\d{4}$/.test(pin)) throw new AppError('pin must be 4 digits', 400);
  if (!['pending', 'active', 'blocked'].includes(status)) throw new AppError('Invalid status', 400);

  const existing = await User.findOne({ student_code: studentCode, role: 'student' });
  if (existing) throw new AppError('Student code already exists', 409);

  // 💳 a paid plan taken offline (cash / UPI) — checked before the account is made (studentImportController.planOne)
  const op = req.body.offline_plan && typeof req.body.offline_plan === 'object' ? req.body.offline_plan : null;
  const SI = op ? require('./studentImportController') : null;
  const opKey = op ? String(op.key || '').trim() : '';
  if (op && !/^[A-Za-z0-9_-]{8,64}$/.test(opKey)) throw new AppError('offline_plan.key is required', 400);
  const planned = op ? await SI.planOne({ ...op, courses: normalizeBatches(req.body.assigned_batches) }) : null;

  // 📱 one number + one class = one account (owner 2026-11-30)
  const FG = require('../utils/familyGuard');
  const student = await FG.withMobileLock(req.body.mobile, async () => {
    const same = await FG.sameClassAccounts(req.body.mobile, normalizeBatches(req.body.assigned_batches));
    if (same.length) throw new AppError(FG.dupeMessage(same[0]), 409);
    return User.create({
    user_id: `student-${randomUUID()}`,
    name,
    role: 'student',
    student_code: studentCode,
    mobile: String(req.body.mobile || '').trim(),
    status,
    assigned_batches: normalizeBatches(req.body.assigned_batches),
    expiry_date: normalizeDate(req.body.expiry_date),
    pin_hash: User.hashPin(pin),
    approved_at: status === 'active' ? new Date() : null,
    approved_by: String(req.user?.id || '').trim(),
    request_source: String(req.body.request_source || 'admin').trim() === 'self' ? 'self' : 'admin',
  });
  });

  const paid = planned ? await SI.saveOne(student, planned, opKey, String(req.user?.id || '').trim()) : null;
  res.status(201).json({ success: true, data: serializeStudent(student), ...(paid ? { plan: paid } : {}) });
});

exports.updateStudent = asyncHandler(async (req, res) => {
  const student = await User.findOne({ user_id: req.params.id, role: 'student' });
  if (!student) throw new AppError('Student not found', 404);

  if (req.body.name !== undefined) {
    const name = String(req.body.name || '').trim();
    if (!name) throw new AppError('name is required', 400);
    student.name = name;
  }

  if (req.body.mobile !== undefined) {
    if (!isValidMobile(req.body.mobile)) throw new AppError('A valid 10-digit mobile number is required', 400);
    student.mobile = String(req.body.mobile).trim();
  }

  if (req.body.student_code !== undefined) {
    const studentCode = normalizeStudentCode(req.body.student_code);
    if (!studentCode) throw new AppError('student_code is required', 400);
    const existing = await User.findOne({
      student_code: studentCode,
      role: 'student',
      user_id: { $ne: student.user_id },
    });
    if (existing) throw new AppError('Student code already exists', 409);
    student.student_code = studentCode;
  }

  if (req.body.status !== undefined) {
    const status = String(req.body.status || '').trim().toLowerCase();
    if (!['pending', 'active', 'blocked'].includes(status)) throw new AppError('Invalid status', 400);
    student.status = status;
    if (status === 'active' && !student.approved_at) {
      student.approved_at = new Date();
      student.approved_by = String(req.user?.id || '').trim();
    }
  }

  if (req.body.assigned_batches !== undefined) {
    student.assigned_batches = normalizeBatches(req.body.assigned_batches);
  }

  if (req.body.expiry_date !== undefined) {
    student.expiry_date = normalizeDate(req.body.expiry_date);
    // Admin explicitly granting a validity period = full access.
    if (student.expiry_date) student.free_tier = false;
  }

  if (req.body.free_tier !== undefined) {
    student.free_tier = !!req.body.free_tier;
  }

  if ((req.body.mobile !== undefined || req.body.assigned_batches !== undefined) && !student.demo_of_teacher) {
    const FG = require('../utils/familyGuard');
    const same = await FG.sameClassAccounts(student.mobile, student.assigned_batches, { excludeUserId: student.user_id });
    if (same.length) throw new AppError(FG.dupeMessage(same[0]), 409);
  }

  if (req.body.pin !== undefined) {
    const pin = normalizePin(req.body.pin);
    if (!pin || !/^\d{4}$/.test(pin)) throw new AppError('pin must be 4 digits', 400);
    student.pin_hash = User.hashPin(pin);
  }

  if (req.body.shared_device !== undefined) {
    student.shared_device = !!req.body.shared_device;
    // If enabling shared_device, release device lock so any device can login
    if (student.shared_device) {
      student.device_id = null;
      student.device_bound_at = null;
    }
  }

  await student.save();
  invalidateUserCache('student', student.user_id);

  // Admin gave full access (e.g. the parent paid by a Razorpay payment link / UPI by hand): the family's lead is
  // paid at once — Admin › CRM "✅ Paid", no more offer / free-test messages, the bot's 🎉 with the code
  if ((req.body.expiry_date !== undefined || req.body.free_tier !== undefined) && require('../utils/contentAccess').hasFullAccess(student)) {
    const GuestLead = require('../models/GuestLead');
    GuestLead.findOne({ converted_code: student.student_code }, 'gid').sort({ created_at: -1 }).lean()
      .then(l => { if (l) require('../utils/waBot').notify(l.gid, 'paid', { code: student.student_code }, { sync: { paid: true } }); })
      .catch(err => console.warn('[admin paid] bot', err.message));
  }

  // Propagate expiry to teacher and parent when expiry_date is updated
  if (req.body.expiry_date !== undefined) {
    const code = student.student_code;

    // Parent: same expiry as the student
    await User.updateMany(
      { role: 'parent', children: code },
      { $set: { expiry_date: student.expiry_date } }
    );

    // Teacher: expiry = MAX of all their assigned students' expiry dates
    // If any student has null expiry (unlimited), teacher stays unlimited too
    const teachers = await User.find(
      { role: 'teacher', assigned_students: code },
      'user_id assigned_students'
    ).lean();

    if (teachers.length) {
      // Fetch every peer's expiry in ONE query (no per-teacher N+1),
      // then bulk-update all teachers.
      const allPeerCodes = [...new Set(
        teachers.flatMap(t => (t.assigned_students || []).filter(Boolean))
      )];
      const peerDocs = await User.find(
        { role: 'student', student_code: { $in: allPeerCodes } },
        'student_code expiry_date'
      ).lean();
      const expiryByCode = new Map();
      for (const p of peerDocs) expiryByCode.set(p.student_code, p.expiry_date);

      const ops = [];
      for (const teacher of teachers) {
        const codes = (teacher.assigned_students || []).filter(Boolean);
        if (!codes.length) continue;
        // only codes that matched an existing student — mirrors the original $in result
        const peerExpiries = codes.filter(c => expiryByCode.has(c)).map(c => expiryByCode.get(c));
        const newExpiry = peerExpiries.some(e => !e)
          ? null
          : peerExpiries.reduce((max, e) => (!max || e > max) ? e : max, null);
        ops.push({
          updateOne: {
            filter: { user_id: teacher.user_id },
            update: { $set: { expiry_date: newExpiry } },
          },
        });
      }
      if (ops.length) await User.bulkWrite(ops);
    }
  }

  res.json({ success: true, data: serializeStudent(student) });
});

// ── Student: register FCM device token (self-service, own account only) ──────
exports.updateOwnDeviceToken = asyncHandler(async (req, res) => {
  const token = String(req.body.device_token || '').trim();
  if (!token) throw new AppError('device_token is required', 400);

  await User.updateOne({ user_id: req.user.id, role: 'student' }, { $set: { device_token: token } });
  require('../utils/waBot').appUsed(req.user.student_code, { push: true });
  res.json({ success: true, message: 'Device token updated' });
});

exports.resetDevice = asyncHandler(async (req, res) => {
  const student = await User.findOne({ user_id: req.params.id, role: 'student' });
  if (!student) throw new AppError('Student not found', 404);
  student.device_id = null;
  student.device_bound_at = null;
  await student.save();
  res.json({ success: true, message: 'Device binding reset' });
});

exports.deleteStudent = asyncHandler(async (req, res) => {
  const student = await User.findOne({ user_id: req.params.id, role: 'student' });
  if (!student) throw new AppError('Student not found', 404);
  // A student who has paid (Razorpay or a fee record) is never removed for good: the account
  // is blocked instead, so the payment history stays and an admin can unblock it later.
  const StudentSubscription = require('../models/StudentSubscription');
  const FeeRecord = require('../models/FeeRecord');
  const paid = await StudentSubscription.exists({ $or: [{ student_user_id: student.user_id }, { student_code: student.student_code }], payment_verified: true, is_trial: { $ne: true } })
    || await FeeRecord.exists({ student_code: student.student_code, paid_amount: { $gt: 0 } });
  if (paid) {
    const was = student.status === 'blocked';
    if (!was) { student.status = 'blocked'; await student.save(); invalidateUserCache('student', student.user_id); }
    return res.json({ success: true, blocked: true, message: was
      ? `💳 ${student.name} ने पैसे भरले आहेत — delete होत नाही. आधीच Block आहे.`
      : `💳 ${student.name} ने पैसे भरले आहेत — delete केलं नाही, Block केलं. Status बदलून परत चालू करता येईल.` });
  }
  // 🗑️ kept in DeletedStudent so it can be ♻️ restored (owner 2026-11-30)
  await require('../utils/studentArchive').archiveStudent(student, { by: String(req.user?.id || 'admin'), reason: String(req.body?.reason || 'Admin ने हाताने delete') });
  res.json({ success: true, message: 'Student deleted' });
});

// ── 🧹 साफ करा / 🗑️ Deleted / ♻️ Restore (owner 2026-11-30) ──
const _stuRow = u => ({ student_code: u.student_code || '', name: u.name || '', mobile: u.mobile || '', assigned_batches: normalizeBatches(u.assigned_batches), school_name: u.school_name || '', created_at: u.created_at || null, last_login_at: u.last_login_at || null });
exports.cleanupList = asyncHandler(async (req, res) => {
  const days = Math.min(Math.max(parseInt(req.query.days) || 30, 1), 3650);
  const list = await require('../utils/studentArchive').cleanupCandidates(days);
  res.json({ success: true, days, count: list.length, data: list.map(_stuRow) });
});
exports.cleanupRun = asyncHandler(async (req, res) => {
  const A = require('../utils/studentArchive');
  const days = Math.min(Math.max(parseInt(req.body?.days) || 30, 1), 3650);
  const want = new Set((Array.isArray(req.body?.codes) ? req.body.codes : []).map(c => String(c || '').trim().toUpperCase()).filter(Boolean));
  if (!want.size) throw new AppError('कोणीही निवडलेलं नाही', 400);
  // checked again now: only those who still fit the rule go (a login / test / payment since the list → stays)
  const ok = (await A.cleanupCandidates(days)).filter(u => want.has(String(u.student_code || '').toUpperCase()));
  const reason = String(req.body?.reason || '').trim() || `🧹 साफ: free बंद, app नाही, ${days}+ दिवस, 0 tests`;
  for (const u of ok) await A.archiveStudent(u, { by: String(req.user?.id || 'admin'), reason });
  res.json({ success: true, deleted: ok.length, skipped: want.size - ok.length });
});
// 📱 one number + one class with more than one account: the list, and "keep this one" (owner 2026-11-30)
exports.duplicateList = asyncHandler(async (req, res) => {
  const groups = await require('../utils/studentArchive').duplicateGroups();
  res.json({ success: true, count: groups.length, data: groups });
});
exports.duplicateResolve = asyncHandler(async (req, res) => {
  const A = require('../utils/studentArchive');
  const items = Array.isArray(req.body?.items) ? req.body.items : [];
  if (!items.length) throw new AppError('काहीच निवडलेलं नाही', 400);
  const out = { done: [], skipped: [] };
  for (const it of items.slice(0, 2000)) {
    const keep = String(it.keep || '').trim(), remove = (Array.isArray(it.remove) ? it.remove : []).map(c => String(c || '').trim()).filter(Boolean);
    try { const r = await A.resolveDuplicate(keep, remove, String(req.user?.id || 'admin')); out.done.push(...r.done); out.skipped.push(...r.skipped); }
    catch (e) { out.skipped.push(`${keep}: ${e.message}`); }
  }
  res.json({ success: true, deleted: out.done.length, done: out.done, skipped: out.skipped });
});
exports.deletedList = asyncHandler(async (req, res) => {
  const rows = await require('../models/DeletedStudent').find({}, { doc: 0 }).sort({ deleted_at: -1 }).limit(5000).lean();
  res.json({ success: true, count: rows.length, data: rows.map(r => ({ id: String(r._id), student_code: r.student_code, name: r.name, mobile: r.mobile, assigned_batches: r.assigned_batches, school_name: r.school_name,
    joined_at: r.joined_at, last_login_at: r.last_login_at, tests: r.tests, was_bound: r.was_bound, free_tier: r.free_tier, deleted_at: r.deleted_at, reason: r.reason })) });
});
exports.restoreDeleted = asyncHandler(async (req, res) => {
  try {
    const doc = await require('../utils/studentArchive').restoreStudent(req.params.id);
    res.json({ success: true, message: `♻️ ${doc.name || doc.student_code} परत आला (code ${doc.student_code}, जुना PIN)` });
  } catch (e) { throw new AppError(e.message, e.status || 400); }
});

exports.selfRegister = asyncHandler(async (req, res) => {
  const name        = String(req.body.name        || '').trim();
  const mobile      = String(req.body.mobile      || '').trim();
  const school_name = String(req.body.school_name || '').trim();
  const pin         = normalizePin(req.body.pin);

  if (!name)                          throw new AppError('Name is required', 400);
  // 🎯 an exam-group course (an adult signs up alone): no school — the field holds the district, and may be empty
  const EC0 = require('../utils/engineCourses'), examGroup = EC0.groupOfName(EC0.resolveName(String(req.body.batch || '').trim())) === 'exam';
  if (!school_name && !examGroup)     throw new AppError('School name is required', 400);
  if (!pin || !/^\d{4}$/.test(pin))   throw new AppError('PIN must be 4 digits', 400);
  if (isWeakPin(pin))                 throw new AppError('PIN is too weak (avoid 0000, 1234, repeating patterns)', 400);
  if (!mobile)                        throw new AppError('Mobile number is required', 400);
  if (!isValidMobile(mobile))         throw new AppError('Invalid mobile number', 400);

  // Same person registering again (forgot the code, reinstalled, double-tapped) must not spawn a
  // duplicate account. Siblings sharing a parent's number are legitimate, so only the exact same
  // mobile + same name counts as a duplicate; a different name on the same mobile is allowed.
  const sameMobile = await User.find({ role: 'student', mobile }).select('name student_code').lean();
  const dupe = sameMobile.find(s => String(s.name || '').trim().toLowerCase().replace(/\s+/g, ' ') === name.toLowerCase().replace(/\s+/g, ' '));
  if (dupe) {
    throw new AppError(`This student is already registered. Log in with Student Code ${dupe.student_code} and your PIN. If you forgot the PIN, ask your teacher/admin to reset it.`, 409);
  }

  // Optional batch the student wants to study — lets them open that batch's
  // free chapters right away. Older app versions don't send one.
  const requestedBatch = require('../utils/engineCourses').resolveName(String(req.body.batch || '').trim());
  let assignedBatches = [];
  if (requestedBatch) {
    const batchDoc = await Batch.findOne({ name: requestedBatch }).lean();
    if (!batchDoc || batchDoc.is_active === false) throw new AppError('Batch not found', 404);
    assignedBatches = [batchDoc.name];
  }

  // Optional teacher code: links the new student to that teacher's list so the
  // teacher's dashboard (and later the Paper Builder quota) count them. Checked
  // BEFORE the student is created so a typo never leaves a half-registered account.
  const teacherCode = normalizeStudentCode(req.body.teacher_code);
  let teacherDoc = null;
  let typedFriend = null;
  if (teacherCode) {
    teacherDoc = await User.findOne({ role: 'teacher', teacher_code: teacherCode });
    if (!teacherDoc) {
      // Not a teacher code: it may be a friend's student code typed into the same field.
      typedFriend = await User.findOne({ role: 'student', student_code: teacherCode }).select('student_code mobile').lean();
      if (!typedFriend) {
        throw new AppError('This code was not found. Correct it or leave the field empty.', 404);
      }
    }
  }

  // Optional friend code (?ref=): the student who shared the app. A wrong, own or same-mobile code is
  // ignored quietly - registration must never fail because of a referral.
  let friendCode = '';
  const refCode = typedFriend ? typedFriend.student_code : normalizeStudentCode(req.body.ref_code);
  if (refCode) {
    const friend = await User.findOne({ role: 'student', student_code: refCode }).select('student_code mobile').lean();
    if (friend && friend.mobile !== mobile) friendCode = friend.student_code;
  }

  // 📨 a signed Telegram link (utils/tgLink.js): keep the Telegram id; a friend brought by someone (r) on an exam course
  // gets one free day more (3 instead of FREE_DAYS_EXAM 2). An unsigned or wrong link is ignored quietly.
  const tgFields = {};
  const tgl = require('../utils/tgLink').check(req.body.tg_id, req.body.tg_r, req.body.tg_k);
  if (tgl) {
    tgFields.tg_id = tgl.tg;
    if (tgl.r && require('../utils/engineCourses').groupOfName(assignedBatches[0]) === 'exam') {
      const d = (Number(process.env.FREE_DAYS_EXAM) > 0 ? Number(process.env.FREE_DAYS_EXAM) : 2) + 1;
      tgFields.free_extra_until = new Date(Date.now() + d * 864e5);
    }
  }

  // Auto-generate unique student_code from name
  const prefix = name.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3) || 'STU';
  let student_code, attempts = 0;
  do {
    student_code = prefix + String(Math.floor(100 + Math.random() * 900));
    attempts++;
  } while (attempts < 10 && await User.findOne({ student_code, role: 'student' }));

  const FG = require('../utils/familyGuard');
  const student = await FG.withMobileLock(mobile, async () => {
    // 📱 one number + one class = one account, whatever name is typed (owner 2026-11-30)
    const same = await FG.sameClassAccounts(mobile, assignedBatches);
    if (same.length) throw new AppError(FG.dupeMessage(same[0]), 409);
    return User.create({
    user_id:        `student-${randomUUID()}`,
    name,
    role:           'student',
    student_code,
    mobile,
    school_name,
    // Active immediately on the free tier: only free chapters open until a
    // payment activates the full course (see paymentController).
    status:         'active',
    free_tier:      true,
    assigned_batches: assignedBatches,
    approved_at:    new Date(),
    approved_by:    'auto',
    request_source: 'self',
    referred_by_teacher: teacherDoc ? (teacherDoc.teacher_code || '') : '',
    referred_by_student: friendCode,
    ...tgFields,
    pin_hash:       User.hashPin(pin),
  });
  });

  if (teacherDoc) {
    await User.updateOne(
      { _id: teacherDoc._id },
      { $addToSet: { assigned_students: student.student_code } }
    );
  }
  // 🎯 registered from an exam-course ad (?free=1&sec=exam&ad=…): the ad's row in Ads studio — never fails the registration
  if (req.body.ad_id) await require('./guestController').leadForAdRegistration(student, req.body.ad_id).catch(err => console.warn('[register] ad lead', err.message));

  res.status(201).json({
    success:      true,
    message:      'Registration complete. You can log in now.',
    student_code: student.student_code,
    name:         student.name,
    status:       student.status,
    access_level: 'free',
    assigned_batches: student.assigned_batches,
    teacher_linked: !!teacherDoc,
    teacher_name:   teacherDoc ? teacherDoc.name : '',
  });
});

// POST /api/student/free-end-offer — the Digital Teacher asks, after the free days (4थी / 7वी): the 🎁 first-payment
// offer (given the first time, then the same one until it ends), the class's prices with it, and the help numbers.
exports.freeEndOffer = asyncHandler(async (req, res) => {
  const FE = require('../utils/freeEndOffer');
  const OC = require('../utils/offerConfig');
  await OC.refresh();
  let student = await User.findOne({ student_code: req.user.student_code, role: 'student' }).lean();
  if (!student) throw new AppError('Student not found', 404);
  if (FE.mayGive(student)) {
    const o = FE.newOffer();
    await User.updateOne({ _id: student._id, 'free_end_offer.at': { $in: [null, undefined] } }, { $set: { free_end_offer: o } });
    invalidateUserCache('student', student.user_id);
    student = await User.findById(student._id).lean();
  }
  const StudentSubscription = require('../models/StudentSubscription');
  const paidBefore = !!(await StudentSubscription.exists({ student_code: student.student_code, payment_verified: true, is_trial: false }));
  const now = paidBefore ? null : FE.freeEndNow(student);
  const b = await Batch.findOne({ name: (student.assigned_batches || [])[0] }).select('name ' + require('../utils/plans').PRICE_FIELDS).lean();
  const price = p => (p > 0 ? { price: p, offer_price: now ? Math.round(p * (100 - now.percent) / 100) : p } : null);
  res.json({ success: true, data: {
    offer: now ? { percent: now.percent, ends: now.ends } : null,
    given: !!student.free_end_offer?.at, paid_before: paidBefore,
    batch: b?.name || '', ...Object.fromEntries(require('../utils/plans').PLANS.map(p => [p.key, price(b?.[p.field])])),
    help: ['8390484545', '9226719313'],
  } });
});
