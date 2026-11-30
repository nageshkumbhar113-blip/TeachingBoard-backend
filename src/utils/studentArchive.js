// 🗑️ Delete = move to DeletedStudent (restorable), never a plain remove. 🧹 the clean-up list.
const User = require('../models/User');
const DeletedStudent = require('../models/DeletedStudent');
const { freeWindowOver } = require('./contentAccess');
const { invalidateUserCache } = require('../middleware/auth');

const DAY = 864e5;

// tests a student has given anywhere (practice tests, महा-Test / रोजचे पेपर, word tests)
async function testCounts(codes) {
  const out = new Map(codes.map(c => [c, 0]));
  if (!codes.length) return out;
  const models = ['Attempt', 'WeeklyEntry', 'WordTestAttempt', 'VocabAttempt'];
  for (const m of models) {
    let M; try { M = require('../models/' + m); } catch { continue; }
    const rows = await M.aggregate([{ $match: { student_code: { $in: codes } } }, { $group: { _id: '$student_code', n: { $sum: 1 } } }]);
    rows.forEach(r => out.set(r._id, (out.get(r._id) || 0) + r.n));
  }
  return out;
}

async function hasPaid(student) {
  const StudentSubscription = require('../models/StudentSubscription');
  const FeeRecord = require('../models/FeeRecord');
  return !!(await StudentSubscription.exists({ $or: [{ student_user_id: student.user_id }, { student_code: student.student_code }], payment_verified: true, is_trial: { $ne: true } })
    || await FeeRecord.exists({ student_code: student.student_code, paid_amount: { $gt: 0 } }));
}

// 🧹 who may go: free plan, free days over, never opened the app (not bound), joined ≥ days ago, 0 tests, never paid
async function cleanupCandidates(days = 30) {
  const cutoff = new Date(Date.now() - Math.max(1, Number(days) || 30) * DAY);
  const list = await User.find({
    role: 'student', free_tier: true, status: 'active', created_at: { $lte: cutoff },
    $and: [{ $or: [{ device_id: null }, { device_id: '' }, { device_id: { $exists: false } }] }, { shared_device: { $ne: true } }],
  }).lean();
  const over = list.filter(u => freeWindowOver(u));
  const tests = await testCounts(over.map(u => u.student_code).filter(Boolean));
  const out = [];
  for (const u of over) {
    if ((tests.get(u.student_code) || 0) > 0) continue;
    if (await hasPaid(u)) continue;
    out.push(u);
  }
  return out;
}

async function archiveStudent(student, { by = '', reason = '' } = {}) {
  const doc = typeof student.toObject === 'function' ? student.toObject() : { ...student };
  const tests = (await testCounts([doc.student_code])).get(doc.student_code) || 0;
  await DeletedStudent.create({
    student_code: doc.student_code || '', user_id: doc.user_id || '', name: doc.name || '', mobile: doc.mobile || '',
    assigned_batches: doc.assigned_batches || [], school_name: doc.school_name || '', joined_at: doc.created_at || null,
    last_login_at: doc.last_login_at || null, tests, was_bound: !!doc.device_id, free_tier: !!doc.free_tier,
    deleted_by: by, reason: String(reason || '').slice(0, 200), doc,
  });
  await User.deleteOne({ _id: doc._id });
  invalidateUserCache('student', doc.user_id);
  return tests;
}

// ♻️ put the account back exactly as it was (same code, PIN, class, dates); refused if the code / login id is taken again
async function restoreStudent(id) {
  const row = await DeletedStudent.findById(id);
  if (!row) { const e = new Error('ही नोंद सापडली नाही'); e.status = 404; throw e; }
  const doc = row.doc || {};
  if (await User.exists({ $or: [{ _id: doc._id }, { user_id: doc.user_id }, ...(doc.student_code ? [{ student_code: doc.student_code }] : [])] })) {
    const e = new Error(`Code ${doc.student_code} आता दुसऱ्या account ला आहे — restore होत नाही`); e.status = 409; throw e;
  }
  await User.collection.insertOne(doc);
  await row.deleteOne();
  invalidateUserCache('student', doc.user_id);
  return doc;
}

module.exports = { cleanupCandidates, archiveStudent, restoreStudent, testCounts, hasPaid };
