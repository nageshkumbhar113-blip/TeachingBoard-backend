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

// ── 📱 duplicates: one number + one class with more than one account (owner 2026-11-30) ──
// keep: the paid one first, then most tests, app in use, last login, oldest
async function duplicateGroups() {
  const FG = require('./familyGuard');
  const all = await User.find({ role: 'student', demo_of_teacher: { $in: [null, ''] }, mobile: { $nin: [null, ''] } })
    .select('user_id name student_code mobile assigned_batches status free_tier expiry_date created_at last_login_at device_id').lean();
  const byNum = new Map();
  for (const u of all) { const k = FG.mob10(u.mobile); if (k.length !== 10) continue; if (!byNum.has(k)) byNum.set(k, []); byNum.get(k).push(u); }
  const groups = [];
  for (const [num, list] of byNum) {
    if (list.length < 2) continue;
    const classes = new Set(list.flatMap(u => (u.assigned_batches || []).filter(Boolean)));
    const seen = new Set();
    for (const cls of classes.size ? classes : ['']) {
      const g = list.filter(u => !(u.assigned_batches || []).filter(Boolean).length || (u.assigned_batches || []).includes(cls));
      const key = g.map(u => u.student_code).sort().join(',');
      if (g.length < 2 || seen.has(key)) continue;
      seen.add(key);
      groups.push({ mobile: num, cls, list: g });
    }
  }
  const codes = [...new Set(groups.flatMap(g => g.list.map(u => u.student_code)))];
  const tests = await testCounts(codes);
  const paidSet = new Set();
  for (const c of codes) { const u = all.find(x => x.student_code === c); if (u && await hasPaid(u)) paidSet.add(c); }
  return groups.map(g => {
    const rows = g.list.map(u => ({ student_code: u.student_code, name: u.name || '', assigned_batches: u.assigned_batches || [], paid: paidSet.has(u.student_code),
      full: !u.free_tier && !(u.expiry_date && new Date(u.expiry_date) < new Date()), bound: !!u.device_id, tests: tests.get(u.student_code) || 0,
      last_login_at: u.last_login_at || null, created_at: u.created_at || null, status: u.status }));
    const score = r => [r.paid ? 1 : 0, r.full ? 1 : 0, r.tests, r.bound ? 1 : 0, r.last_login_at ? new Date(r.last_login_at).getTime() : 0, -(r.created_at ? new Date(r.created_at).getTime() : 0)];
    const best = [...rows].sort((a, b) => { const x = score(a), y = score(b); for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return y[i] - x[i]; return 0; })[0];
    return { mobile: g.mobile, cls: g.cls, keep: best.student_code, paid_count: rows.filter(r => r.paid).length, rows };
  });
}

// keep one, the others (never a paid one) go to 🗑️ Deleted — checked again here
async function resolveDuplicate(keepCode, removeCodes, by = '') {
  const FG = require('./familyGuard');
  const keep = await User.findOne({ role: 'student', student_code: keepCode });
  if (!keep) { const e = new Error(`${keepCode} सापडला नाही`); e.status = 404; throw e; }
  const done = [], skipped = [];
  for (const code of removeCodes) {
    if (code === keepCode) continue;
    const u = await User.findOne({ role: 'student', student_code: code });
    if (!u) { skipped.push(`${code}: सापडला नाही`); continue; }
    if (FG.mob10(u.mobile) !== FG.mob10(keep.mobile)) { skipped.push(`${code}: नंबर वेगळा`); continue; }
    const a = (u.assigned_batches || []).filter(Boolean), k = (keep.assigned_batches || []).filter(Boolean);
    if (a.length && k.length && !a.some(x => k.includes(x))) { skipped.push(`${code}: class वेगळा (भावंड)`); continue; }
    if (k.length && a.some(x => !k.includes(x))) { skipped.push(`${code}: दुसऱ्या class मध्येही आहे (${a.filter(x => !k.includes(x)).join(', ')}) — हाताने पाहा`); continue; }
    if (await hasPaid(u)) { skipped.push(`${code}: 💳 पैसे भरलेले — delete होत नाही`); continue; }
    await archiveStudent(u, { by, reason: `📱 duplicate (${FG.mob10(keep.mobile)}) — ठेवलं: ${keep.student_code} ${keep.name || ''}` });
    done.push(code);
  }
  return { done, skipped };
}

module.exports.duplicateGroups = duplicateGroups;
module.exports.resolveDuplicate = resolveDuplicate;
