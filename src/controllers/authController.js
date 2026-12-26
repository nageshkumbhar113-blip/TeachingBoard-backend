const User = require('../models/User');
const asyncHandler = require('../utils/asyncHandler');
const { createToken } = require('../utils/token');
const { isAppRequest } = require('../utils/appOrigin');
const ADMIN_SEC = require('../utils/adminSecurity');
const { normalizeExpiryDate } = require('../utils/accountStatus');
const { hasFullAccess, freeUntil } = require('../utils/contentAccess');
const { isExpiredDate: _isExpiredDate } = require('../utils/accountStatus');

function normalizeBatches(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(item => String(item || '').trim()).filter(Boolean))];
}

function serializeStudent(student) {
  return {
    id: student.user_id,
    name: student.name,
    role: student.role,
    student_code: student.student_code || '',
    mobile: student.mobile || '',
    school_name: student.school_name || '',   // 📊 the progress card shows the school (2026-12-04)
    status: student.status || 'active',
    assigned_batches: normalizeBatches(student.assigned_batches),
    expiry_date: normalizeExpiryDate(student.expiry_date),
    shared_device: !!student.shared_device,
    // 'full' = every chapter; 'free' = free chapters only (self-registered
    // and unpaid, or paid period expired). Drives the lock UI in the app.
    access_level: hasFullAccess(student) ? 'full' : 'free',
    // free-tier only: when the free part closes (ISO). The app locks everything after it, offline too.
    free_until: freeUntil(student)?.toISOString() || '',
    semi_lang: student.semi_lang || null,   // 🌐 सेमी: subject languages (a new phone does not ask again)
    maha_free_n: student.maha_free_n || 0,   // 📨 extra free महा-Tests earned on Telegram (every 5 friends)
    server_time: new Date().toISOString(),
    engine_courses: require('../utils/engineCourses').mapObject(),   // 🎓 course name → engine key (the app reads the key)
    engine_groups: require('../utils/engineCourses').groupsObject(),   // 🎒 / 🎯 course key → section
  };
}

function serializeTeacher(teacher) {
  return {
    id: teacher.user_id,
    name: teacher.name,
    role: teacher.role,
    teacher_code: teacher.teacher_code || '',
    mobile: teacher.mobile || '',
    institute_name: teacher.institute_name || '',
    partner_type: teacher.partner_type || '',
    commission_enabled: teacher.commission_enabled === true,
    assigned_students: Array.isArray(teacher.assigned_students) ? teacher.assigned_students : [],
  };
}

function serializeParent(parent) {
  return {
    id: parent.user_id,
    name: parent.name,
    role: parent.role,
    parent_code: parent.parent_code || '',
    mobile: parent.mobile || '',
    children: Array.isArray(parent.children) ? parent.children : [],
  };
}

exports.login = asyncHandler(async (req, res) => {
  const role = String(req.body.role || '').trim().toLowerCase();

  if (!['admin', 'student', 'teacher', 'parent'].includes(role)) {
    return res.status(400).json({ success: false, message: 'role must be admin, student, teacher, or parent' });
  }

  // ── Admin login ──────────────────────────────────
  if (role === 'admin') {
    const pin = String(req.body.pin || '').trim();
    if (!pin) {
      return res.status(400).json({ success: false, message: 'pin is required for admin login' });
    }

    // wrong PINs / codes from ALL networks together: after 10 in 15 min, one try a minute (utils/adminSecurity.js)
    const wait = ADMIN_SEC.blocked();
    if (wait) { ADMIN_SEC.log(req, 'blocked'); return res.status(429).json({ success: false, code: 'ADMIN_SLOW', message: `खूप चुकीचे प्रयत्न — ${wait} सेकंदांनी पुन्हा करा` }); }
    ADMIN_SEC.noteTry();

    const adminDoc = await User.findOne({ role: 'admin' });
    if (!adminDoc) {
      return res.status(503).json({ success: false, message: 'Admin account not initialised' });
    }

    let pinOk = false;
    try { pinOk = adminDoc.verifyPin(pin); } catch { pinOk = false; }   // a PIN of another length: just wrong
    if (!pinOk) {
      ADMIN_SEC.fail(req, 'wrong_pin');
      return res.status(401).json({ success: false, message: 'Invalid admin PIN' });
    }

    // the second step: a remembered device, or the Google Authenticator code (once the owner turned it on)
    const step = await ADMIN_SEC.secondStep(req);
    if (!step.ok) return res.status(401).json({ success: false, code: step.code, message: step.message });

    return res.json({
      success: true,
      message: 'Admin login successful',
      token: createToken({ id: adminDoc.user_id, name: adminDoc.name, role: 'admin' }),
      user: { id: adminDoc.user_id, name: adminDoc.name, role: 'admin' },
      ...(step.device_key ? { device_key: step.device_key } : {}),
    });
  }

  // ── Teacher login ────────────────────────────────
  if (role === 'teacher') {
    const teacherCode = String(req.body.teacher_code || '').trim().toUpperCase();
    const shopMobile = String(req.body.mobile || '').replace(/\D/g, '').slice(-10);
    const pin = String(req.body.pin || '').trim();

    if (!teacherCode && shopMobile.length !== 10) return res.status(400).json({ success: false, message: 'teacher_code is required' });
    if (!pin)         return res.status(400).json({ success: false, message: 'pin is required' });

    // Shops (shop.html) log in with their mobile number instead of the code.
    const teacher = teacherCode
      ? await User.findOne({ teacher_code: teacherCode, role: 'teacher' })
      : await User.findOne({ mobile: shopMobile, role: 'teacher', partner_type: 'shop' });
    if (!teacher || !teacher.verifyPin(pin)) {
      return res.status(401).json({ success: false, message: 'Invalid credentials' });
    }

    if (teacher.status === 'pending') {
      return res.status(403).json({ success: false, message: 'Your registration is waiting for admin approval. We will contact you soon.', code: 'ACCOUNT_PENDING' });
    }
    if (teacher.status === 'blocked') {
      return res.status(403).json({ success: false, message: 'This teacher account is blocked. Please contact the admin.', code: 'ACCOUNT_BLOCKED' });
    }
    if (teacher.validity_until && _isExpiredDate(teacher.validity_until)) {
      return res.status(403).json({ success: false, message: 'Your validity period has ended. Please contact the admin to renew.', code: 'TEACHER_VALIDITY_ENDED' });
    }

    teacher.last_login_at = new Date();
    await teacher.save();
    require('../utils/teacherDemo').teacherDid(teacher, { tLogin: true });   // 🎯 demo teacher → the bot

    return res.json({
      success: true,
      message: 'Teacher login successful',
      token: createToken({
        id: teacher.user_id,
        name: teacher.name,
        role: 'teacher',
        teacher_code: teacher.teacher_code || '',
      }),
      user: serializeTeacher(teacher),
    });
  }

  // ── Parent login ─────────────────────────────────
  // No separate parent account needed — a student's own code+PIN also logs
  // them into the Parent view (single child = themselves). A genuine,
  // independently-created Parent account (role:'parent', multi-child) still
  // works too, for backward compatibility with any that already exist.
  if (role === 'parent') {
    const parentCode = String(req.body.parent_code || '').trim().toUpperCase();
    const pin = String(req.body.pin || '').trim();

    if (!parentCode) return res.status(400).json({ success: false, message: 'parent_code is required' });
    if (!pin)        return res.status(400).json({ success: false, message: 'pin is required' });

    let parent = await User.findOne({ parent_code: parentCode, role: 'parent' });
    let viaStudent = false;

    if (!parent || !parent.verifyPin(pin)) {
      const student = await User.findOne({ student_code: parentCode, role: 'student' });
      if (student && student.verifyPin(pin)) {
        // A blocked student's own code must not keep working through the
        // Parent view either.
        if (student.status === 'blocked') {
          return res.status(403).json({ success: false, message: 'Student access is blocked', code: 'ACCOUNT_BLOCKED' });
        }
        parent = student;
        viaStudent = true;
      } else {
        return res.status(401).json({ success: false, message: 'Invalid credentials' });
      }
    }

    parent.last_login_at = new Date();
    await parent.save();

    return res.json({
      success: true,
      message: 'Parent login successful',
      token: createToken({
        id: parent.user_id,
        name: parent.name,
        role: 'parent',
        parent_code: viaStudent ? parent.student_code : (parent.parent_code || ''),
      }),
      user: viaStudent
        ? {
            id: parent.user_id,
            name: parent.name,
            role: 'parent',
            parent_code: parent.student_code,
            mobile: parent.mobile || '',
            children: [parent.student_code],
          }
        : serializeParent(parent),
    });
  }

  // ── Student login ────────────────────────────────
  const studentCode = String(req.body.student_code || '').trim().toUpperCase();
  const pin = String(req.body.pin || '').trim();

  if (!studentCode) {
    return res.status(400).json({ success: false, message: 'student_code is required for student login' });
  }

  if (!pin) {
    return res.status(400).json({ success: false, message: 'pin is required for student login' });
  }

  const student = await User.findOne({ student_code: studentCode, role: 'student' });
  if (!student || !student.verifyPin(pin)) {
    return res.status(401).json({ success: false, message: 'Invalid credentials' });
  }

  const deviceId = String(req.body.device_id || '').trim();
  let bindDevice = false;
  if (deviceId) {
    if (student.moved_from_device && student.moved_from_device === deviceId && student.device_id !== deviceId) {
      // the student moved this account away from this very phone (help bot › नवीन phone)
      return res.status(403).json({
        success: false,
        message: 'हे account नवीन phone वर shift केलं आहे. या phone वर ते आता वापरता येणार नाही.',
        code: 'DEVICE_MOVED',
      });
    }
    if (!student.device_id) {
      bindDevice = true;
    } else if (student.device_id !== deviceId && !student.shared_device) {
      return res.status(403).json({
        success: false,
        message: 'हे account दुसऱ्या device वर registered आहे. Admin ला reset करायला सांगा.',
        code: 'DEVICE_MISMATCH',
      });
    }
  }

  if (student.status === 'pending') {
    return res.status(403).json({ success: false, message: 'Approval pending', code: 'ACCOUNT_PENDING' });
  }

  if (student.status === 'blocked') {
    return res.status(403).json({ success: false, message: 'Student access is blocked', code: 'ACCOUNT_BLOCKED' });
  }

  // Expired students may still log in — they get free chapters only
  // (access_level: 'free'), with a Renew prompt in the app.

  student.last_login_at = new Date();
  if (bindDevice) {
    student.device_id = deviceId;
    student.device_bound_at = new Date();
  }
  await student.save();
  require('../utils/waBot').appUsed(student.student_code);   // a free visitor's account: CRM shows the app
  require('../utils/teacherDemo').studentDid(student, { sLogin: true }).catch(() => {});   // 🎯 a school demo student
  // the account was made in the middle of a website test (with the parent's number): the tests taken on the
  // website after that are still under the visitor's code — they come into the account at this login
  if (student.free_tier) {
    try {
      const GuestLead = require('../models/GuestLead'), Attempt = require('../models/Attempt');
      const gl = await GuestLead.findOne({ converted_code: student.student_code }, 'gid').lean();
      if (gl) await Attempt.updateMany({ student_code: `GUEST-${gl.gid}` }, { $set: { student_code: student.student_code, student_name: student.name } });
    } catch (err) { console.warn('[login] guest tests', err.message); }
  }

  return res.json({
    success: true,
    message: 'Student login successful',
    token: createToken({
      id: student.user_id,
      name: student.name,
      role: 'student',
      student_code: student.student_code || '',
    }),
    user: serializeStudent(student),
  });
});

exports.me = asyncHandler(async (req, res) => {
  if (!req.user?.id) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }

  if (req.user.guest) {
    const g = req.userDoc;
    return res.json({
      success: true,
      user: {
        id: g.user_id,
        name: g.name,
        role: 'student',
        guest: true,
        student_code: g.student_code,
        mobile: '',
        status: 'active',
        assigned_batches: g.assigned_batches,
        expiry_date: '',
        shared_device: false,
        access_level: 'free',
      },
    });
  }

  const userDoc = await User.findOne({ user_id: req.user.id });
  if (!userDoc) {
    return res.status(404).json({ success: false, message: 'User not found' });
  }
  // the app opened today: remember the day (at most one small write a day) — the 5 pm teacher push skips them
  if (userDoc.role === 'student' && req.user.role === 'student') {
    const day = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
    if (userDoc.last_seen_day !== day) User.updateOne({ user_id: userDoc.user_id }, { $set: { last_seen_day: day } }).catch(() => {});
    // opened in the installed app: noted once a day (Admin › महा-Test list: 📲 App ✓ / 🌐 website only)
    if (isAppRequest(req) && userDoc.app_last_day !== day) {
      User.updateOne({ user_id: userDoc.user_id }, { $set: { app_last_day: day, ...(userDoc.app_first_at ? {} : { app_first_at: new Date() }) } }).catch(() => {});
    }
  }

  // A "parent" session may be backed by a Student document (student's own
  // code+PIN used to log in as parent) — dispatch on the JWT's role claim,
  // not the underlying document's own role, or a student-identity parent
  // session would incorrectly get student-shaped /me data.
  if (req.user.role === 'parent') {
    return res.json({
      success: true,
      user: {
        id: userDoc.user_id,
        name: userDoc.name,
        role: 'parent',
        parent_code: userDoc.role === 'student' ? (userDoc.student_code || '') : (userDoc.parent_code || ''),
        mobile: userDoc.mobile || '',
        children: userDoc.role === 'student'
          ? (userDoc.student_code ? [userDoc.student_code] : [])
          : (Array.isArray(userDoc.children) ? userDoc.children : []),
      },
    });
  }

  if (userDoc.role === 'student') {
    if (userDoc.status === 'blocked') {
      return res.status(403).json({ success: false, message: 'Student access is blocked', code: 'ACCOUNT_BLOCKED' });
    }

    return res.json({
      success: true,
      user: {
        id: userDoc.user_id,
        name: userDoc.name,
        role: userDoc.role,
        student_code: userDoc.student_code || '',
        mobile: userDoc.mobile || '',
        school_name: userDoc.school_name || '',
        status: userDoc.status || 'active',
        assigned_batches: Array.isArray(userDoc.assigned_batches) ? userDoc.assigned_batches : [],
        expiry_date: normalizeExpiryDate(userDoc.expiry_date),
        shared_device: !!userDoc.shared_device,
        access_level: hasFullAccess(userDoc) ? 'full' : 'free',
        free_until: freeUntil(userDoc)?.toISOString() || '',
        semi_lang: userDoc.semi_lang || null,
        maha_free_n: userDoc.maha_free_n || 0,   // 📨 extra free महा-Tests earned on Telegram (every 5 friends)
        server_time: new Date().toISOString(),
        engine_courses: require('../utils/engineCourses').mapObject(),
        engine_groups: require('../utils/engineCourses').groupsObject(),
      },
    });
  }

  if (userDoc.role === 'teacher') {
    return res.json({
      success: true,
      user: {
        id: userDoc.user_id,
        name: userDoc.name,
        role: userDoc.role,
        teacher_code: userDoc.teacher_code || '',
        mobile: userDoc.mobile || '',
        assigned_students: Array.isArray(userDoc.assigned_students) ? userDoc.assigned_students : [],
      },
    });
  }

  if (userDoc.role === 'parent') {
    return res.json({
      success: true,
      user: {
        id: userDoc.user_id,
        name: userDoc.name,
        role: userDoc.role,
        parent_code: userDoc.parent_code || '',
        mobile: userDoc.mobile || '',
        children: Array.isArray(userDoc.children) ? userDoc.children : [],
      },
    });
  }

  return res.json({
    success: true,
    user: { id: userDoc.user_id, name: userDoc.name, role: userDoc.role },
  });
});
