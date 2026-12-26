// 📦 POST /api/student/day — the phone's ONE call a day (owner 2026-12-04).
// Body: { day: 'YYYY-MM-DD', st: streak, t: [[subject, lesson, kind, right, n, marks, max, sec, weak]...], since, cv, tk }
// The reply carries what the phone would otherwise ask for again and again: the teachers joined (also by the
// WhatsApp bot), reported questions fixed (to thank), questions taken out of the tests since the last packet,
// the engine settings when they changed. Sending a day again replaces it (the phone sends the whole day).
// Free child (free_tier, never paid — owner 2026-12-05): no month record; only a few numbers (fs) kept on the account,
// overwritten each time. The reply says mode 'free' / 'full'; when it turns 'full' (paid) the phone sends its history.
const asyncHandler = require('../utils/asyncHandler');
const StudentMonth = require('../models/StudentMonth');
const User = require('../models/User');
const QuestionReport = require('../models/QuestionReport');
const EngineConfig = require('../models/EngineConfig');
const IST = 5.5 * 3600e3;
const str = (v, n) => String(v ?? '').slice(0, n);
const num = (v, max) => Math.max(0, Math.min(max, Math.round(Number(v) || 0)));

function cleanTests(t) {
  if (!Array.isArray(t)) return [];
  return t.slice(0, 80).map(r => {
    if (!Array.isArray(r)) return null;
    const [subject, lesson, kind, right, n, marks, max, sec, weak] = r;
    const row = [str(subject, 40), str(lesson, 120), str(kind, 60), num(right, 500), num(n, 500), num(marks, 1000), num(max, 1000), num(sec, 36000)];
    const w = Array.isArray(weak) ? weak.slice(0, 5).map(x => (Array.isArray(x) ? [str(x[0], 60), num(x[1], 500), num(x[2], 500)] : null)).filter(Boolean) : [];
    if (w.length) row.push(w);
    return row;
  }).filter(r => r && r[4] > 0);
}

// the free child's numbers: tests, best marks of, last test, lessons, days, average %
function cleanFs(f) {
  if (!f || typeof f !== 'object') return null;
  const last = Number(f.last) || 0;
  return { n: num(f.n, 100000), best: num(f.best, 1000), of: num(f.of, 1000), last: last > 0 && last <= Date.now() + 864e5 ? new Date(last) : null,
    ls: num(f.ls, 10000), d: num(f.d, 10000), avg: num(f.avg, 100), at: new Date() };
}

// 🌐 सेमी: { exam: { subject: 'mr' | 'en' } } — the family's choice of each subject's language
function cleanSl(sl) {
  if (!sl || typeof sl !== 'object' || Array.isArray(sl)) return null;
  const out = {};
  for (const [ex, m] of Object.entries(sl).slice(0, 6)) {
    if (!/^[a-z0-9]{1,12}$/i.test(ex) || !m || typeof m !== 'object') continue;
    const o = {}; for (const [s, l] of Object.entries(m).slice(0, 12)) if ((l === 'mr' || l === 'en') && s && !/[.$]/.test(s)) o[str(s, 40)] = l;
    if (Object.keys(o).length) out[ex] = o;
  }
  return Object.keys(out).length ? out : null;
}

exports.dayPacket = asyncHandler(async (req, res) => {
  const code = String(req.user?.student_code || '').toUpperCase();
  if (!code) return res.status(401).json({ success: false, message: 'Student login required' });
  const b = req.body || {};
  const out = { now: Date.now() };
  // the language choice alone (sent when it is made): nothing else of the packet runs
  if (b.sl) {
    const sl = cleanSl(b.sl);
    if (sl) await User.updateOne({ role: 'student', student_code: code }, { $set: { semi_lang: sl } });
    return res.json({ success: true, data: { ...out, sl: !!sl } });
  }
  // the day: a real day, not in the future (IST), not older than 60 days
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(b.day || '')) ? String(b.day) : '';
  const today = new Date(Date.now() + IST).toISOString().slice(0, 10);
  const old = new Date(Date.now() + IST - 60 * 864e5).toISOString().slice(0, 10);
  const tests = cleanTests(b.t);
  const me = await User.findOne({ role: 'student', student_code: code }, 'free_tier assigned_batches').lean();
  // 👩‍🏫 the teachers this child is joined to (a teacher can join by the WhatsApp bot)
  const tch = await User.find({ role: 'teacher', assigned_students: code }, 'teacher_code name').lean();
  // a free child joined to a teacher still sends everything (the teacher's weekly report needs the tests)
  const freeOnly = me?.free_tier === true && !tch.length;
  out.mode = freeOnly ? 'free' : 'full';
  if (freeOnly) {
    const fs = cleanFs(b.fs);
    if (fs) {
      const before = (await User.findOne({ role: 'student', student_code: code }, 'free_stats').lean())?.free_stats;
      await User.updateOne({ role: 'student', student_code: code }, { $set: { free_stats: fs } }); out.saved = { fs: true };
      // new tests since the last packet: the family's free part goes on (first-payment offer, the bot's counts)
      if ((Number(fs.n) || 0) > (Number(before?.n) || 0)) require('./guestController').noteAccountAttempt(code, 'Digital Teacher test', Number(fs.avg) || 0, Number(fs.avg) || 0, 100).catch(() => {});
    }
  }
  // 🗓️ the phone's Study Plan (engine courses) — a short copy for the parents, overwritten each time
  if (!freeOnly && Array.isArray(b.sp) && b.sp.length >= 10) {
    const n = (v, max) => Math.max(0, Math.min(max, Math.round(Number(v) || 0)));
    const sp = { exam: str(b.sp[0], 60), date: str(b.sp[1], 10), made: str(b.sp[2], 10), done: n(b.sp[3], 9999), total: n(b.sp[4], 9999), perDay: n(b.sp[5], 999), todayDone: n(b.sp[6], 999),
      expected: n(b.sp[7], 100), actual: n(b.sp[8], 100), streak: n(b.sp[9], 3650), bySub: (Array.isArray(b.sp[10]) ? b.sp[10] : []).slice(0, 8).map(x => [str(x?.[0], 40), n(x?.[1], 9999), n(x?.[2], 9999)]), at: new Date() };
    if (/^\d{4}-\d{2}-\d{2}$/.test(sp.date)) await User.updateOne({ role: 'student', student_code: code }, { $set: { dt_plan: sp } });
  }
  if (freeOnly) { /* above */ } else if (day && day <= today && day >= old && tests.length) {
    await StudentMonth.updateOne(
      { student_code: code, month: day.slice(0, 7) },
      { $set: { [`days.${day.slice(8)}`]: { t: tests, st: num(b.st, 3650), at: new Date() }, batch: str((me?.assigned_batches || [])[0], 120), updated_at: new Date() } },
      { upsert: true });
    out.saved = { day, tests: tests.length };
  }
  out.teachers = tch.map(t => ({ code: t.teacher_code, name: t.name || '' }));
  // ⚠️ the questions this child reported that are fixed → the Digital Teacher thanks once
  const fixed = await QuestionReport.find({ student_code: code, status: 'fixed', told_student: false }, 'key question').limit(10).lean();
  if (fixed.length) { out.fixed = fixed.map(f => str(f.question, 80)); await QuestionReport.updateMany({ _id: { $in: fixed.map(f => f._id) } }, { $set: { told_student: true } }); }
  // ⚠️ questions taken out of the tests since the last packet (everything when the phone has none / a month passed)
  const since = Number(b.since) || 0;
  const full = !since || Date.now() - since > 30 * 864e5;
  const q = full ? { status: { $in: ['open', 'fixed'] } } : { status: { $in: ['open', 'fixed'] }, created_at: { $gt: new Date(since - 3600e3) } };
  out.blocked = { full, keys: await QuestionReport.distinct('key', q) };
  // ⚙️ the engine settings — only when they changed
  const cfg = await EngineConfig.findOne({ key: 'main' }, 'updated_at').lean();
  const cv = cfg?.updated_at ? String(new Date(cfg.updated_at).getTime()) : '0';
  if (String(b.cv || '') !== cv) out.cfg = { v: cv };   // the phone then reads /engine-config once
  res.json({ success: true, data: out });
});

// 📱 GET /api/student/day/history — a new phone gets back its own engine tests (owner 2026-12-06): the month records
// of the last 6 months as short rows. Read once per phone; a free child has none (its tests stay on the old phone).
exports.dayHistory = asyncHandler(async (req, res) => {
  const code = String(req.user?.student_code || '').toUpperCase();
  if (!code) return res.status(401).json({ success: false, message: 'Student login required' });
  const rows = await require('../utils/monthRecords').rows([code], new Date(Date.now() - 186 * 864e5), new Date(Date.now() + 864e5));
  res.json({ success: true, data: rows.slice(0, 600).map(r => [r.day, r.subject, r.chapter, r.kind, r.correct_answers, r.total_questions, r.marks_obtained, r.max_marks, r.time_taken]) });
});
