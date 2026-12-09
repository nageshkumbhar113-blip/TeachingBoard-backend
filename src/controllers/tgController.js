// 📨 POST /api/tg/reward — the Telegram worker (Cloudflare) calls this ONLY when a reward is earned (X-Tg-Key =
// TG_SHARED_SECRET). Idempotent per reward id. Render / Atlas see nothing else of the Telegram funnel.
//   body { rid, code, kind: 'days' | 'maha', days, why: 'join' | 'paid' | 'five' | 'top', friend_code, friend_tg }
//   days → a free (never-paid) student gets free days from today or from the end of the free days (free_extra_until);
//          a paid student gets the days on the plan's end (expiry_date). maha → one more free महा-Test (maha_free_n).
//   join / paid / five: the friend must be a real other account made from a signed Telegram link (tg_id = friend_tg,
//   another number); paid: the friend must have paid. A refused reward is not saved, so it can be sent again later.
const User = require('../models/User');
const TgReward = require('../models/TgReward');
const asyncHandler = require('../utils/asyncHandler');
const TL = require('../utils/tgLink');
const { freeUntil } = require('../utils/contentAccess');
const DAY = 864e5, RID = /^[a-z0-9_]{3,60}$/;

exports.reward = asyncHandler(async (req, res) => {
  if (!TL.keyOk(req)) return res.status(401).json({ success: false, message: 'bad key' });
  const b = req.body || {};
  const rid = String(b.rid || '').toLowerCase(), code = String(b.code || '').toUpperCase().trim();
  const kind = b.kind === 'maha' ? 'maha' : b.kind === 'days' ? 'days' : '';
  const days = Math.round(Number(b.days) || 0), why = String(b.why || '');
  if (!RID.test(rid) || !code || !kind || (kind === 'days' && !(days >= 1 && days <= 62)) || !['join', 'paid', 'five', 'top'].includes(why)) {
    return res.status(400).json({ success: false, message: 'bad request' });
  }
  const done = await TgReward.findOne({ rid }).lean();
  if (done) return res.json({ success: true, dup: true, until: done.until });
  const student = await User.findOne({ role: 'student', student_code: code });
  if (!student || student.status === 'blocked') return res.status(404).json({ success: false, message: 'student not found' });
  let friendCode = '';
  if (why !== 'top') {   // 🛡 the friend: another real account, made from a signed Telegram link
    friendCode = String(b.friend_code || '').toUpperCase().trim();
    const f = friendCode && await User.findOne({ role: 'student', student_code: friendCode }).select('student_code mobile tg_id free_tier expiry_date').lean();
    const bad = !f ? 'friend not found'
      : f.student_code === student.student_code ? 'same account'
        : (f.mobile && f.mobile === student.mobile) ? 'same number'
          : (!f.tg_id || f.tg_id !== String(b.friend_tg || '')) ? 'not from telegram'
            : (why === 'paid' && (f.free_tier !== false || !(f.expiry_date && new Date(f.expiry_date).getTime() > Date.now()))) ? 'friend has not paid' : '';
    if (bad) return res.status(409).json({ success: false, message: bad });
  }
  const now = Date.now();
  let until = null;
  if (kind === 'maha') student.maha_free_n = (student.maha_free_n || 0) + 1;
  else if (student.free_tier === true) {
    const end = Math.max(now, freeUntil(student)?.getTime() || 0);
    until = new Date(end + days * DAY); student.free_extra_until = until;
  } else if (student.expiry_date) {
    until = new Date(Math.max(now, new Date(student.expiry_date).getTime()) + days * DAY); student.expiry_date = until;
  } else {
    until = null;   // a plan with no end: nothing to add, the reward is still noted
  }
  try {
    await TgReward.create({ rid, student_code: student.student_code, kind, days: kind === 'days' ? days : 0, why, friend_code: friendCode, until });
  } catch (e) {
    if (e && e.code === 11000) return res.json({ success: true, dup: true });   // the same reward at the same moment
    throw e;
  }
  await student.save();
  res.json({ success: true, until, maha_free_n: student.maha_free_n || 0 });
});
