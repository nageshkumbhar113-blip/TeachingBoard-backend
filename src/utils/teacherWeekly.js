// 📊 Teacher's weekly class report — built once a week, stored, then only read (owner 2026-11-30).
// Sources: practice tests (Attempt: lesson right/total) and रोजचे पेपर / महा-Test (WeeklyEntry: every answer
// → lesson, question type, and WHY it was wrong from the option picked — utils/mistakeKind).
const User = require('../models/User');
const Attempt = require('../models/Attempt');
const WeeklyEntry = require('../models/WeeklyEntry');
const WeeklyEvent = require('../models/WeeklyEvent');
const Question = require('../models/Question');
const TeacherWeekReport = require('../models/TeacherWeekReport');
const monthRecords = require('./monthRecords');
const { mistakeKind } = require('./mistakeKind');

const IST = 5.5 * 3600e3, DAY = 864e5, KEEP_WEEKS = 12;
let QT = null;
const qtypes = () => QT || (QT = require('./qtypes.json'));
const typeName = tags => { const m = qtypes(); for (const t of tags || []) { const n = m[t] || m['f:' + t]; if (n) return (/2 प्रश्न/.test(n) ? n.split(' — ')[0] : n).replace(/\s*\([^)]*2 प्रश्न\)$/, '').trim(); } return ''; };

// IST Monday 00:00 of the week that holds `d`
function weekStart(d = new Date()) {
  const t = new Date(d.getTime() + IST); const dow = (t.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate() - dow) - IST);
}
const weekKey = start => new Date(start.getTime() + IST).toISOString().slice(0, 10);
const istDay = d => new Date(new Date(d).getTime() + IST).toISOString().slice(0, 10);

async function buildForTeacher(teacher, start) {
  const end = new Date(start.getTime() + 7 * DAY);
  const codes = [...new Set((teacher.assigned_students || []).filter(Boolean))];
  const people = codes.length ? await User.find({ role: 'student', student_code: { $in: codes } }, 'student_code name assigned_batches').lean() : [];
  const S = new Map(people.map(p => [p.student_code, { code: p.student_code, name: p.name || '', batches: p.assigned_batches || [], tests: 0, days: new Set(), right: 0, total: 0, lessons: {}, types: {}, mistakes: {} }]));
  const add = (o, k, ok, n = 1) => { if (!k) return; const v = o[k] || (o[k] = [0, 0]); v[0] += ok; v[1] += n; };
  if (S.size) {
    // practice tests
    const atts = await Attempt.find({ student_code: { $in: [...S.keys()] }, submitted_at: { $gte: start, $lt: end } }, 'student_code subject chapter total_questions correct_answers submitted_at').lean();
    for (const a of atts) {
      const s = S.get(a.student_code); if (!s || !(a.total_questions > 0)) continue;
      s.tests++; s.days.add(istDay(a.submitted_at)); s.right += a.correct_answers || 0; s.total += a.total_questions;
      if (a.chapter) add(s.lessons, `${a.subject || ''}|${a.chapter}`, a.correct_answers || 0, a.total_questions);
    }
    // 📦 the Digital Teacher's tests from the day packets (2026-12-04): lesson right / total and the kinds gone wrong
    for (const r of await monthRecords.rows([...S.keys()], start, end)) {
      const s = S.get(r.student_code); if (!s || !(r.total_questions > 0)) continue;
      s.tests++; s.days.add(r.day); s.right += r.correct_answers; s.total += r.total_questions;
      if (r.chapter) add(s.lessons, `${r.subject}|${r.chapter}`, r.correct_answers, r.total_questions);
      for (const [kind, wrong, of] of r.weak || []) if (r.chapter && kind && of) add(s.types, `${r.subject}|${r.chapter}|${kind}`, Math.max(0, of - wrong), of);
    }
    // रोजचे पेपर / महा-Test: every answer
    const ents = await WeeklyEntry.find({ student_code: { $in: [...S.keys()] }, submitted_at: { $gte: start, $lt: end } }, 'event_id student_code answers submitted_at').lean();
    if (ents.length) {
      const evs = await WeeklyEvent.find({ _id: { $in: [...new Set(ents.map(e => e.event_id))] } }, 'subject questions.q_id questions.question questions.options questions.answer questions.chapter questions.subject').lean();
      const evMap = new Map(evs.map(e => [String(e._id), e]));
      const qids = [...new Set(evs.flatMap(e => (e.questions || []).map(q => q.q_id)))];
      const tagMap = new Map((await Question.find({ q_id: { $in: qids } }, 'q_id tags').lean()).map(q => [q.q_id, q.tags || []]));
      for (const e of ents) {
        const s = S.get(e.student_code), ev = evMap.get(e.event_id); if (!s || !ev) continue;
        s.tests++; s.days.add(istDay(e.submitted_at));
        const given = new Map((e.answers || []).map(a => [a.q_id, a.given]));
        for (const q of ev.questions || []) {
          const g = given.get(q.q_id), ok = g && g === q.answer ? 1 : 0, sub = q.subject || ev.subject || '';
          s.right += ok; s.total += 1;
          if (q.chapter) add(s.lessons, `${sub}|${q.chapter}`, ok);
          const tn = typeName(tagMap.get(q.q_id));
          if (tn && q.chapter) add(s.types, `${sub}|${q.chapter}|${tn}`, ok);
          if (g && !ok) { const k = mistakeKind(q, g); if (k) s.mistakes[k] = (s.mistakes[k] || 0) + 1; }
        }
      }
    }
  }
  const students = [...S.values()].map(s => ({ ...s, days: s.days.size }));
  const week = weekKey(start);
  await TeacherWeekReport.updateOne({ teacher_code: teacher.teacher_code, week }, { $set: { from: start, to: end, made_at: new Date(), students } }, { upsert: true });
  // keep the last 12 weeks only
  const old = await TeacherWeekReport.find({ teacher_code: teacher.teacher_code }, 'week').sort({ week: -1 }).skip(KEEP_WEEKS).lean();
  if (old.length) await TeacherWeekReport.deleteMany({ _id: { $in: old.map(o => o._id) } });
  return { week, students: students.length, tests: students.reduce((a, s) => a + s.tests, 0) };
}

// every active teacher with students, for the week holding `when` (and `back` weeks before it)
async function buildAll({ when = new Date(), back = 0, teacherCode = '' } = {}) {
  const q = { role: 'teacher', status: 'active', 'assigned_students.0': { $exists: true }, ...(teacherCode ? { teacher_code: teacherCode } : {}) };
  const teachers = await User.find(q, 'teacher_code assigned_students').lean();
  const out = [];
  for (let b = back; b >= 0; b--) {
    const start = new Date(weekStart(when).getTime() - b * 7 * DAY);
    for (const t of teachers) { try { out.push({ teacher: t.teacher_code, ...(await buildForTeacher(t, start)) }); } catch (e) { out.push({ teacher: t.teacher_code, error: e.message }); } }
  }
  return out;
}

async function reportsFor(teacherCode, weeks = KEEP_WEEKS) {
  return TeacherWeekReport.find({ teacher_code: teacherCode }, { _id: 0, teacher_code: 0 }).sort({ week: -1 }).limit(Math.min(KEEP_WEEKS, Math.max(1, weeks))).lean();
}

module.exports = { buildForTeacher, buildAll, reportsFor, weekStart, weekKey };
