// 📱 One mobile + one class = ONE student account (owner 2026-11-30: "tyach number la duplicate account
// tyar hot ahet … parat asa vhayla nako kontyahi maragani"). A brother / sister in ANOTHER class may have
// their own account on the same number. School-demo accounts (demo_of_teacher) are not counted.
const User = require('../models/User');

const mob10 = m => String(m || '').replace(/\D/g, '').slice(-10);
const mobVariants = m => { const t = mob10(m); return t.length === 10 ? [t, '91' + t, '+91' + t, '0' + t, '+91 ' + t] : []; };
const norm = v => String(v || '').trim().toLowerCase();

// accounts on this number that are in one of these classes (an account with no class yet counts as "same")
async function sameClassAccounts(mobile, batches = [], { excludeUserId = '' } = {}) {
  const vs = mobVariants(mobile); if (!vs.length) return [];
  const want = new Set((batches || []).map(norm).filter(Boolean));
  const list = await User.find({ role: 'student', mobile: { $in: vs }, demo_of_teacher: { $in: [null, ''] }, ...(excludeUserId ? { user_id: { $ne: excludeUserId } } : {}) })
    .select('user_id name student_code mobile assigned_batches status free_tier expiry_date created_at device_id').sort({ created_at: 1 }).lean();
  return list.filter(s => { const has = (s.assigned_batches || []).map(norm).filter(Boolean); return !has.length || !want.size || has.some(b => want.has(b)); });
}

// the message shown when a second account is refused
const dupeMessage = s => `या नंबरवर या class चं account आधीच आहे: ${s.name} — Code ${s.student_code}. तेच वापरा (PIN विसरला असेल तर reset करा).`;

// calls for the same number wait for each other (two taps / two devices at once never make two accounts)
const _locks = new Map();
function withMobileLock(mobile, fn) {
  const key = mob10(mobile) || '_';
  const prev = _locks.get(key) || Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  const tail = run.catch(() => {});
  _locks.set(key, tail);
  tail.then(() => { if (_locks.get(key) === tail) _locks.delete(key); });
  return run;
}

module.exports = { mob10, mobVariants, sameClassAccounts, dupeMessage, withMobileLock };
