const { randomUUID } = require('crypto');
const User = require('../models/User');
const Attempt = require('../models/Attempt');
const StudentSubscription = require('../models/StudentSubscription');
const asyncHandler = require('../utils/asyncHandler');
// Marks-based % that matches what the student saw (falls back for old attempts)
const { OBTAINED, MAXIMUM } = require('../utils/attemptScore');
const AppError = require('../utils/AppError');
const { isValidMobile } = require('../utils/mobile');
const { isWeakPin } = require('../utils/pin');
const { normalizeExpiryDate } = require('../utils/accountStatus');

// '' / null -> null (no limit); otherwise a YYYY-MM-DD date.
function parseValidity(value) {
  const clean = String(value == null ? '' : value).trim();
  if (!clean) return null;
  const d = new Date(clean);
  if (Number.isNaN(d.getTime())) throw new AppError('Invalid validity date', 400);
  return new Date(d.toISOString().slice(0, 10));
}
const { invalidateUserCache } = require('../middleware/auth');

// Student discount (%) for this teacher's bulk-imported students (Admin › Students › Import).
function parseBulkDiscount(value) {
  if (value === '' || value == null) return 0;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 100) throw new AppError('bulk_discount_percent must be 0–100', 400);
  return Math.round(n * 100) / 100;
}

// Version of the terms a self-registering teacher agrees to: the free plan allows
// 4 papers per batch, and unlimited Paper Builder needs 10 paid students in that batch.
const TEACHER_TERMS_VERSION = 'teacher-terms-v2';   // v2 (2026-11-19): सूट when the teacher pays for students; no commission
const YOUTUBE_TERMS_VERSION = 'youtube-partner-terms-v1';
const { getConfig: getPartnerConfig } = require('../utils/partnerCommission');

function clientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return (fwd || req.ip || '').slice(0, 64);
}

function normalizeCode(value) {
  return String(value || '').trim().toUpperCase();
}

function normalizeStudentCodes(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(item => normalizeCode(item)).filter(Boolean))];
}

function serializeTeacher(t) {
  return {
    id: t.user_id,
    name: t.name,
    role: 'teacher',
    teacher_code: t.teacher_code || '',
    mobile: t.mobile || '',
    assigned_students: Array.isArray(t.assigned_students) ? t.assigned_students : [],
    status: t.status || 'active',
    validity_until: normalizeExpiryDate(t.validity_until),
    institute_name: t.institute_name || '',
    board_papers_allowed: t.board_papers_allowed === true,
    channel_name: t.channel_name || '',
    channel_url: t.channel_url || '',
    contact_pref: t.contact_pref || '',
    signup_ad: t.signup_ad || '',
    terms_version: t.terms_version || '',
    partner_type: t.partner_type || '',
    commission_enabled: t.commission_enabled === true,
    commission_mode: t.commission_mode || 'flat',
    commission_value: t.commission_value || 0,
    commission_first_payment_only: t.commission_first_payment_only !== false,
    bulk_discount_percent: Number(t.bulk_discount_percent || 0),
    paper_unlimited: (t.paper_unlimited || []).map(e => ({ batch: e.batch, until: normalizeExpiryDate(e.until) })),
    rules_required: t.rules_required === true,
    rules_version_accepted: t.rules_version_accepted || '',
    rules_accepted_at: t.rules_accepted_at || null,
    payout_upi_id: t.payout_upi_id || '',
    payout_name: t.payout_name || '',
    pan: t.pan || '',
    request_source: t.request_source || 'admin',
    demo_booked_at: t.demo_booked_at || null,
    demo_course: t.demo_course || '',
    demo_student: t._demoStudent || null,   // 🎯 { code, status, why, until } (getTeachers)
    terms_accepted_at: t.terms_accepted_at || null,
    approved_at: t.approved_at || null,
    last_login_at: t.last_login_at || null,
    created_at: t.created_at || null,
  };
}

// ── Admin: CRUD ──────────────────────────────────────────────────────────────

// POST /api/teachers/register - public self-registration. The account starts
// 'pending': the teacher gets a code straight away but cannot log in until an
// admin approves (and contacts them).
exports.registerTeacher = asyncHandler(async (req, res) => {
  const name = String(req.body.name || '').trim();
  const mobile = String(req.body.mobile || '').trim();
  const partnerType = String(req.body.partner_type || 'school').trim().toLowerCase();
  const institute = String(req.body.institute_name || '').trim();
  const channelName = String(req.body.channel_name || '').trim().slice(0, 100);
  const channelUrl = String(req.body.channel_url || '').trim().slice(0, 300);
  const pin = String(req.body.pin || '').trim();

  // owner 2026-11-19: the YouTube-partner sign-up is closed — only school / institute teachers register
  if (partnerType !== 'school') throw new AppError('YouTube शिक्षक नोंदणी बंद आहे — School / Classes शिक्षक म्हणून नोंदणी करा', 400);
  if (!name) throw new AppError('Name is required', 400);
  if (!isValidMobile(mobile)) throw new AppError('A valid 10-digit mobile number is required', 400);
  if (partnerType === 'school' && !institute) throw new AppError('Institute / coaching name is required', 400);
  if (partnerType === 'youtube') {
    if (!channelName) throw new AppError('YouTube channel name is required', 400);
    if (!/^https?:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\//i.test(channelUrl)) {
      throw new AppError('Enter your YouTube channel link, for example https://www.youtube.com/@yourchannel', 400);
    }
  }
  if (!/^\d{4}$/.test(pin)) throw new AppError('PIN must be 4 digits', 400);
  if (isWeakPin(pin)) throw new AppError('PIN is too easy to guess (avoid 0000, 1234, repeating patterns)', 400);
  if (req.body.agree !== true) throw new AppError('You must agree to the terms to register', 400);

  const dup = await User.findOne({ role: 'teacher', mobile });
  if (dup) throw new AppError('A teacher is already registered with this mobile number', 409);

  const prefix = name.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3) || 'TCH';
  let teacherCode;
  let attempts = 0;
  do {
    teacherCode = prefix + String(Math.floor(100 + Math.random() * 900));
    attempts++;
  } while (attempts < 10 && await User.findOne({ teacher_code: teacherCode }));
  if (await User.findOne({ teacher_code: teacherCode })) {
    throw new AppError('Could not generate a teacher code, please try again', 500);
  }

  // Registering makes the teacher a partner straight away: commission is switched on with the
  // default rate for the type (edited in Admin > Partners). The account itself still waits for approval.
  const cfg = await getPartnerConfig();
  const isYoutube = partnerType === 'youtube';

  await User.create({
    user_id: `teacher-${randomUUID()}`,
    name,
    role: 'teacher',
    teacher_code: teacherCode,
    mobile,
    institute_name: isYoutube ? '' : institute,
    channel_name: isYoutube ? channelName : '',
    channel_url: isYoutube ? channelUrl : '',
    partner_type: partnerType,
    // no सूट until the admin sets one (Admin › Teachers) — was: the default commission from Admin › Partners
    commission_enabled: false,
    commission_mode: 'percent',
    commission_value: 0,
    commission_first_payment_only: true,
    status: 'pending',
    request_source: 'self',
    contact_pref: ['whatsapp', 'call'].includes(req.body.contact_pref) ? req.body.contact_pref : 'whatsapp',
    signup_ad: String(req.body.signup_ad || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 40),
    terms_accepted_at: new Date(),
    terms_version: isYoutube ? YOUTUBE_TERMS_VERSION : TEACHER_TERMS_VERSION,
    terms_ip: clientIp(req),
    assigned_students: [],
    pin_hash: User.hashPin(pin),
  });

  // from a teacher ad (?treg=…&ad=…&fbclid=…): tell Meta a registration happened (no personal data)
  if (req.body.signup_ad && req.body.fbclid) {
    const META = require('../utils/meta');
    META.sendEvent({ name: 'CompleteRegistration', id: `treg-${teacherCode}`, fbc: META.fbcOf(req.body.fbclid), ua: String(req.get('user-agent') || '').slice(0, 300) })
      .catch(err => console.warn('[meta capi] registration', err.message));
  }
  // …and to Google for a teacher who came from a YouTube ad (&gclid=…)
  if (req.body.signup_ad) {
    const GADS = require('../utils/googleAds');
    const click = GADS.clickOf(req.body);
    if (Object.keys(click).length) GADS.sendLead(click).catch(err => console.warn('[google ads] registration', err.message));
  }

  res.status(201).json({
    success: true,
    message: 'Registration received. An admin will contact you; you can log in after approval.',
    teacher_code: teacherCode,
    name,
    status: 'pending',
  });
});

exports.getTeachers = asyncHandler(async (req, res) => {
  const limit = Math.min(Math.max(parseInt(req.query.limit) || 200, 1), 1000);
  const skip  = Math.max(parseInt(req.query.skip) || 0, 0);
  // Shops are teachers underneath but are managed in Admin > Partners > Shops.
  const teachers = await User.find({ role: 'teacher', partner_type: { $ne: 'shop' } })
    .sort({ created_at: -1 })
    .skip(skip)
    .limit(limit)
    .lean();
  // 🎯 each teacher's school demo student (ad demo)
  const demos = await User.find({ role: 'student', demo_of_teacher: { $in: teachers.map(t => t.teacher_code).filter(Boolean) } }, 'student_code status demo_of_teacher demo_why expiry_date').lean();
  const dm = new Map(demos.map(s => [s.demo_of_teacher, { code: s.student_code, status: s.expiry_date && new Date(s.expiry_date) > new Date() ? 'active' : 'off', why: s.demo_why || '', until: s.expiry_date }]));
  teachers.forEach(t => { t._demoStudent = dm.get(t.teacher_code) || null; });
  res.json({ success: true, count: teachers.length, skip, limit, data: teachers.map(serializeTeacher) });
});

exports.createTeacher = asyncHandler(async (req, res) => {
  const name = String(req.body.name || '').trim();
  const pin  = String(req.body.pin  || '').trim();
  let teacherCode = normalizeCode(req.body.teacher_code);

  if (!name) throw new AppError('name is required', 400);
  if (!isValidMobile(req.body.mobile)) throw new AppError('A valid 10-digit mobile number is required', 400);
  if (!pin || !/^\d{4}$/.test(pin)) throw new AppError('pin must be 4 digits', 400);

  // Auto-generate teacher_code if not provided
  if (!teacherCode) {
    const prefix = name.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3) || 'TCH';
    let attempts = 0;
    do {
      teacherCode = prefix + String(Math.floor(100 + Math.random() * 900));
      attempts++;
    } while (attempts < 10 && await User.findOne({ teacher_code: teacherCode }));
  } else {
    const existing = await User.findOne({ teacher_code: teacherCode });
    if (existing) throw new AppError('Teacher code already exists', 409);
  }

  const teacher = await User.create({
    user_id: `teacher-${randomUUID()}`,
    name,
    role: 'teacher',
    teacher_code: teacherCode,
    mobile: String(req.body.mobile || '').trim(),
    institute_name: String(req.body.institute_name || '').trim(),
    board_papers_allowed: req.body.board_papers_allowed === true,
    validity_until: parseValidity(req.body.validity_until),
    assigned_students: normalizeStudentCodes(req.body.assigned_students),
    bulk_discount_percent: parseBulkDiscount(req.body.bulk_discount_percent),
    pin_hash: User.hashPin(pin),
  });

  res.status(201).json({ success: true, data: serializeTeacher(teacher), pin });
});

exports.updateTeacher = asyncHandler(async (req, res) => {
  const teacher = await User.findOne({ user_id: req.params.id, role: 'teacher' });
  if (!teacher) throw new AppError('Teacher not found', 404);

  if (req.body.name !== undefined) {
    const name = String(req.body.name || '').trim();
    if (!name) throw new AppError('name is required', 400);
    teacher.name = name;
  }

  if (req.body.mobile !== undefined) {
    if (!isValidMobile(req.body.mobile)) throw new AppError('A valid 10-digit mobile number is required', 400);
    teacher.mobile = String(req.body.mobile).trim();
  }

  if (req.body.institute_name !== undefined) {
    teacher.institute_name = String(req.body.institute_name || '').trim();
  }

  if (req.body.board_papers_allowed !== undefined) {
    teacher.board_papers_allowed = req.body.board_papers_allowed === true;
  }

  // Partner programme settings (admin only; this route is admin-only)
  if (req.body.partner_type !== undefined) {
    const pt = String(req.body.partner_type || '').trim().toLowerCase();
    if (!['', 'school'].includes(pt) && pt !== teacher.partner_type) throw new AppError('partner_type must be school', 400);
    teacher.partner_type = pt;
  }
  if (req.body.commission_enabled !== undefined) teacher.commission_enabled = req.body.commission_enabled === true;
  if (req.body.commission_mode !== undefined) {
    const m = String(req.body.commission_mode || '').trim().toLowerCase();
    if (!['flat', 'percent'].includes(m)) throw new AppError('commission_mode must be flat or percent', 400);
    teacher.commission_mode = m;
  }
  if (req.body.commission_value !== undefined) {
    const v = Number(req.body.commission_value);
    if (!Number.isFinite(v) || v < 0 || v > 100000 || (teacher.commission_mode === 'percent' && v > 100)) {
      throw new AppError('commission_value is out of range', 400);
    }
    teacher.commission_value = v;
  }
  if (req.body.commission_first_payment_only !== undefined) teacher.commission_first_payment_only = req.body.commission_first_payment_only !== false;

  if (req.body.validity_until !== undefined) {
    teacher.validity_until = parseValidity(req.body.validity_until);
  }
  if (req.body.bulk_discount_percent !== undefined) teacher.bulk_discount_percent = parseBulkDiscount(req.body.bulk_discount_percent);

  if (req.body.status !== undefined) {
    const status = String(req.body.status || '').trim().toLowerCase();
    if (!['pending', 'active', 'blocked'].includes(status)) throw new AppError('Invalid status', 400);
    teacher.status = status;
    if (status === 'active' && !teacher.approved_at) {
      teacher.approved_at = new Date();
      teacher.approved_by = String(req.user?.id || '').trim();
    }
  }

  if (req.body.assigned_students !== undefined) {
    teacher.assigned_students = normalizeStudentCodes(req.body.assigned_students);
  }

  if (req.body.pin !== undefined) {
    const pin = String(req.body.pin || '').trim();
    if (!pin || !/^\d{4}$/.test(pin)) throw new AppError('pin must be 4 digits', 400);
    teacher.pin_hash = User.hashPin(pin);
  }

  await teacher.save();
  invalidateUserCache('teacher', teacher.user_id);
  res.json({ success: true, data: serializeTeacher(teacher) });
});

exports.deleteTeacher = asyncHandler(async (req, res) => {
  const teacher = await User.findOne({ user_id: req.params.id, role: 'teacher' });
  if (!teacher) throw new AppError('Teacher not found', 404);
  await teacher.deleteOne();
  res.json({ success: true, message: 'Teacher deleted' });
});

// Students not present in ANY teacher's assigned_students list — for the
// admin "Assign students" checklist on the Teachers screen.
exports.getUnassignedStudents = asyncHandler(async (req, res) => {
  const teachers = await User.find({ role: 'teacher' }, 'assigned_students').lean();
  const assignedCodes = new Set(teachers.flatMap(t => t.assigned_students || []));

  const students = await User.find({ role: 'student' })
    .select('user_id name student_code mobile status')
    .sort({ name: 1 })
    .lean();

  const unassigned = students
    .filter(s => s.student_code && !assignedCodes.has(s.student_code))
    .map(s => ({
      id: s.user_id,
      name: s.name,
      student_code: s.student_code,
      mobile: s.mobile || '',
      status: s.status || 'active',
    }));

  res.json({ success: true, count: unassigned.length, data: unassigned });
});

// ── Teacher: own student progress ────────────────────────────────────────────

exports.getMyStudents = asyncHandler(async (req, res) => {
  const teacherDoc = req.userDoc || await User.findOne({ user_id: req.user.id }).lean();
  if (!teacherDoc) throw new AppError('Teacher not found', 404);

  const studentCodes = Array.isArray(teacherDoc.assigned_students)
    ? teacherDoc.assigned_students.filter(Boolean)
    : [];

  if (!studentCodes.length) {
    return res.json({ success: true, data: [] });
  }

  // Fetch student records
  const students = await User.find({ student_code: { $in: studentCodes }, role: 'student' })
    .select('user_id name student_code mobile school_name assigned_batches expiry_date')
    .lean();

  // Students with a verified, paid, still-running subscription (online or the admin's bulk import)
  const paidCodes = new Set(await StudentSubscription.distinct('student_code', {
    student_code: { $in: studentCodes }, payment_verified: true, is_trial: false, status: 'active', expiry_date: { $gt: new Date() },
  }));

  // Aggregate attempt stats per student
  const statsPipeline = [
    { $match: { student_code: { $in: studentCodes } } },
    {
      $group: {
        _id: '$student_code',
        total_attempts: { $sum: 1 },
        total_score: { $sum: OBTAINED },
        total_questions: { $sum: MAXIMUM },
        last_attempt: { $max: '$submitted_at' },
      }
    }
  ];
  const stats = await Attempt.aggregate(statsPipeline);
  const statsMap = new Map(stats.map(s => [s._id, s]));
  // 📦 + the Digital Teacher's tests from the day packets (last 3 months) — 2026-12-04
  for (const [code, m] of await require('../utils/monthRecords').stats(studentCodes)) {
    const st = statsMap.get(code) || { _id: code, total_attempts: 0, total_score: 0, total_questions: 0, last_attempt: null };
    st.total_attempts += m.tests; st.total_score += m.marks; st.total_questions += m.max;
    if (!st.last_attempt || m.last > st.last_attempt) st.last_attempt = m.last;
    statsMap.set(code, st);
  }

  const data = students.map(s => {
    const st = statsMap.get(s.student_code) || {};
    const totalQ = st.total_questions || 0;
    return {
      student_code: s.student_code,
      name: s.name,
      mobile: s.mobile || '',
      school_name: s.school_name || '',
      assigned_batches: s.assigned_batches || [],
      expiry_date: normalizeExpiryDate(s.expiry_date),
      paid: paidCodes.has(s.student_code),
      total_attempts: st.total_attempts || 0,
      avg_score_pct: totalQ > 0 ? Math.round((st.total_score / totalQ) * 100) : 0,
      last_attempt: st.last_attempt || null,
    };
  });

  res.json({ success: true, data });
});

exports.getStudentAttempts = asyncHandler(async (req, res) => {
  const teacherDoc = req.userDoc || await User.findOne({ user_id: req.user.id }).lean();
  if (!teacherDoc) throw new AppError('Teacher not found', 404);

  const studentCode = normalizeCode(req.params.code);
  if (!studentCode) throw new AppError('student_code is required', 400);

  // Verify the student is assigned to this teacher
  const assignedCodes = Array.isArray(teacherDoc.assigned_students)
    ? teacherDoc.assigned_students.map(normalizeCode)
    : [];
  if (!assignedCodes.includes(studentCode)) {
    throw new AppError('Student not assigned to this teacher', 403);
  }

  const limit = Math.min(Math.max(parseInt(req.query.limit) || 50, 1), 200);
  const skip  = Math.max(parseInt(req.query.skip) || 0, 0);

  // 📦 the Digital Teacher's tests (day packets, last 3 months) are listed with the others, newest first (2026-12-04)
  const eng = await require('../utils/monthRecords').rows([studentCode], new Date(Date.now() - 93 * 864e5), new Date(Date.now() + 864e5));
  const attempts = await Attempt.find({ student_code: studentCode })
    .sort({ submitted_at: -1 })
    .skip(eng.length ? 0 : skip)
    .limit(eng.length ? skip + limit : limit)
    .lean();
  const data = eng.length ? [...attempts, ...eng].sort((a, b) => new Date(b.submitted_at) - new Date(a.submitted_at)).slice(skip, skip + limit) : attempts;

  res.json({ success: true, count: data.length, skip, limit, data });
});

// ── Teacher: Analytics ───────────────────────────────────────────────────────

async function _getTeacherStudentCodes(req) {
  const teacherDoc = req.userDoc || await User.findOne({ user_id: req.user.id }).lean();
  if (!teacherDoc) throw new AppError('Teacher not found', 404);
  return Array.isArray(teacherDoc.assigned_students)
    ? teacherDoc.assigned_students.filter(Boolean)
    : [];
}

// Analytics are shown to Indian teachers: calendar days are IST days.
const IST_TZ = 'Asia/Kolkata';
const IST_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const _istDateStr = ms => new Date(ms + IST_MS).toISOString().slice(0, 10);
const _istDayStart = dateStr => {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) - IST_MS);
};

// the engine courses' tests (day packets → month records) as attempt-like rows, for the analytics below (owner 2026-12-06)
const _engineRows = (codes, since) => require('../utils/monthRecords').rows(codes, since || new Date(Date.now() - 93 * DAY_MS), new Date(Date.now() + DAY_MS)).catch(() => []);
// add the engine rows to subject groups { subject → { total_attempts, total_wrong, total_correct, total_questions } }
async function _subjectGroups(studentCodes) {
  const g = new Map();
  for (const r of await Attempt.aggregate([{ $match: { student_code: { $in: studentCodes }, total_questions: { $gt: 0 } } },
    { $group: { _id: '$subject', total_attempts: { $sum: 1 }, total_wrong: { $sum: '$wrong_answers' }, total_correct: { $sum: '$correct_answers' }, total_questions: { $sum: '$total_questions' } } }])) g.set(r._id, { ...r });
  for (const r of await _engineRows(studentCodes)) {
    if (!r.total_questions || !r.subject || r.subject === 'Mixed') continue;
    const x = g.get(r.subject) || { _id: r.subject, total_attempts: 0, total_wrong: 0, total_correct: 0, total_questions: 0 };
    x.total_attempts++; x.total_wrong += r.wrong_answers; x.total_correct += r.correct_answers; x.total_questions += r.total_questions; g.set(r.subject, x);
  }
  return [...g.values()];
}

// GET /api/teacher/analytics/weekly — attempts per day for last 7 days
exports.getWeeklyAnalytics = asyncHandler(async (req, res) => {
  const studentCodes = await _getTeacherStudentCodes(req);
  if (!studentCodes.length) return res.json({ success: true, data: [] });

  // Days are Indian calendar days. Grouping by the UTC date put every test
  // taken between midnight and 5:30 am IST on the previous day's bar.
  const today = _istDateStr(Date.now());
  const since = _istDayStart(_istDateStr(Date.now() - 6 * DAY_MS));

  const raw = await Attempt.aggregate([
    { $match: { student_code: { $in: studentCodes }, submitted_at: { $gte: since } } },
    {
      $group: {
        _id: { $dateToString: { format: '%Y-%m-%d', date: '$submitted_at', timezone: IST_TZ } },
        count:           { $sum: 1 },
        total_score:     { $sum: OBTAINED },
        total_questions: { $sum: MAXIMUM },
      },
    },
    { $sort: { _id: 1 } },
  ]);

  // Fill missing days with zero so chart always has 7 bars
  const byDay = new Map(raw.map(r => [r._id, r]));
  for (const e of await _engineRows(studentCodes, since)) {   // engine courses' tests
    const r = byDay.get(e.day) || { _id: e.day, count: 0, total_score: 0, total_questions: 0 };
    r.count++; r.total_score += e.marks_obtained; r.total_questions += e.max_marks; byDay.set(e.day, r);
  }
  const data = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(_istDayStart(today).getTime() - i * DAY_MS + 12 * 60 * 60 * 1000); // midday of that IST day
    const key = _istDateStr(d.getTime());
    const r = byDay.get(key);
    data.push({
      date:    key,
      label:   d.toLocaleDateString('mr-IN', { weekday: 'short', timeZone: IST_TZ }),
      count:   r?.count || 0,
      avg_pct: r && r.total_questions > 0
        ? Math.round((r.total_score / r.total_questions) * 100)
        : 0,
    });
  }

  res.json({ success: true, data });
});

// GET /api/teacher/analytics/monthly — attempts per week for last 4 weeks
exports.getMonthlyAnalytics = asyncHandler(async (req, res) => {
  const studentCodes = await _getTeacherStudentCodes(req);
  if (!studentCodes.length) return res.json({ success: true, data: [] });

  // Four rolling 7-day windows ending now (W4 = the last 7 days). Each attempt
  // is put straight into its window by age. Previously attempts were grouped
  // by ISO calendar week and the whole week was then dropped into whichever
  // rolling window held its earliest attempt — counts landed in the wrong
  // bar, and two calendar weeks meeting one window lost one of them.
  const MS_WEEK = 7 * DAY_MS;
  const now = new Date();
  const since = new Date(now.getTime() - 4 * MS_WEEK);

  const raw = await Attempt.aggregate([
    { $match: { student_code: { $in: studentCodes }, submitted_at: { $gte: since, $lte: now } } },
    {
      $group: {
        _id: { $floor: { $divide: [{ $subtract: [now, '$submitted_at'] }, MS_WEEK] } }, // 0 = last 7 days … 3
        count:           { $sum: 1 },
        total_score:     { $sum: OBTAINED },
        total_questions: { $sum: MAXIMUM },
      },
    },
  ]);
  const byWindow = new Map(raw.map(r => [Math.min(3, r._id), r]));
  for (const e of await _engineRows(studentCodes, since)) {   // engine courses' tests
    const w = Math.min(3, Math.max(0, Math.floor((now - e.submitted_at) / MS_WEEK)));
    const r = byWindow.get(w) || { _id: w, count: 0, total_score: 0, total_questions: 0 };
    r.count++; r.total_score += e.marks_obtained; r.total_questions += e.max_marks; byWindow.set(w, r);
  }

  // Ensure exactly 4 buckets (fill empty weeks with 0)
  const data = [];
  for (let w = 3; w >= 0; w--) {
    const weekStart = new Date(now.getTime() - (w + 1) * MS_WEEK);
    const match = byWindow.get(w);
    data.push({
      label:   `W${4 - w}`,
      week_of: weekStart.toLocaleDateString('mr-IN', { day: 'numeric', month: 'short', timeZone: IST_TZ }),
      count:   match?.count || 0,
      avg_pct: match && match.total_questions > 0
        ? Math.round((match.total_score / match.total_questions) * 100)
        : 0,
    });
  }

  res.json({ success: true, data });
});

// GET /api/teacher/analytics/weak-topics — subjects with highest wrong %
exports.getWeakTopics = asyncHandler(async (req, res) => {
  const studentCodes = await _getTeacherStudentCodes(req);
  if (!studentCodes.length) return res.json({ success: true, data: [] });
  // old tests (Attempt) + the engine courses' tests (month records)
  const data = (await _subjectGroups(studentCodes)).filter(x => x.total_questions > 0)
    .map(x => ({ subject: x._id, total_attempts: x.total_attempts, total_wrong: x.total_wrong, total_questions: x.total_questions, wrong_pct: Math.round(100 * x.total_wrong / x.total_questions) }))
    .sort((x, y) => y.wrong_pct - x.wrong_pct).slice(0, 10);
  res.json({ success: true, data });
});

// GET /api/teacher/analytics/strong-topics — subjects with highest correct %
exports.getStrongTopics = asyncHandler(async (req, res) => {
  const studentCodes = await _getTeacherStudentCodes(req);
  if (!studentCodes.length) return res.json({ success: true, data: [] });
  const data = (await _subjectGroups(studentCodes)).filter(x => x.total_questions > 0)
    .map(x => ({ subject: x._id, total_attempts: x.total_attempts, total_correct: x.total_correct, total_questions: x.total_questions, correct_pct: Math.round(100 * x.total_correct / x.total_questions) }))
    .sort((x, y) => y.correct_pct - x.correct_pct).slice(0, 10);
  res.json({ success: true, data });
});

// GET /api/teacher/analytics/ranking — students ranked by avg score %
exports.getRanking = asyncHandler(async (req, res) => {
  const studentCodes = await _getTeacherStudentCodes(req);
  if (!studentCodes.length) return res.json({ success: true, data: [] });

  const data = await Attempt.aggregate([
    { $match: { student_code: { $in: studentCodes } } },
    {
      $group: {
        _id:             '$student_code',
        total_attempts:  { $sum: 1 },
        total_score:     { $sum: OBTAINED },
        total_questions: { $sum: MAXIMUM },
        student_name:    { $last: '$student_name' },
      },
    },
    {
      $addFields: {
        avg_pct: {
          $cond: [
            { $gt: ['$total_questions', 0] },
            { $round: [{ $multiply: [{ $divide: ['$total_score', '$total_questions'] }, 100] }, 0] },
            0,
          ],
        },
      },
    },
    { $sort: { avg_pct: -1, total_attempts: -1 } },
    {
      $project: {
        _id: 0,
        student_code:   '$_id',
        name:           '$student_name',
        total_attempts: 1,
        avg_pct:        1,
      },
    },
  ]);

  // the engine courses' tests (month records) join the ranking
  const eng = await _engineRows(studentCodes);
  if (eng.length) {
    const by = new Map(data.map(d => [d.student_code, { ...d, _s: 0, _q: 0 }]));
    const raw = await Attempt.aggregate([{ $match: { student_code: { $in: studentCodes } } }, { $group: { _id: '$student_code', s: { $sum: OBTAINED }, q: { $sum: MAXIMUM } } }]);
    for (const r of raw) if (by.has(r._id)) Object.assign(by.get(r._id), { _s: r.s, _q: r.q });
    const names = new Map((await User.find({ role: 'student', student_code: { $in: [...new Set(eng.map(e => e.student_code))] } }, 'student_code name').lean()).map(u => [u.student_code, u.name]));
    for (const e of eng) {
      const d = by.get(e.student_code) || { student_code: e.student_code, name: names.get(e.student_code) || e.student_code, total_attempts: 0, avg_pct: 0, _s: 0, _q: 0 };
      d.total_attempts++; d._s += e.marks_obtained; d._q += e.max_marks; by.set(e.student_code, d);
    }
    const merged = [...by.values()].map(({ _s, _q, ...d }) => ({ ...d, avg_pct: _q > 0 ? Math.round(100 * _s / _q) : d.avg_pct }))
      .sort((x, y) => y.avg_pct - x.avg_pct || y.total_attempts - x.total_attempts);
    return res.json({ success: true, data: merged });
  }
  res.json({ success: true, data });
});

// ── Teacher: register FCM device token ───────────────────────────────────────

exports.updateDeviceToken = asyncHandler(async (req, res) => {
  const token = String(req.body.device_token || '').trim();
  if (!token) throw new AppError('device_token is required', 400);

  await User.updateOne({ user_id: req.user.id }, { $set: { device_token: token } });
  res.json({ success: true, message: 'Device token updated' });
});
