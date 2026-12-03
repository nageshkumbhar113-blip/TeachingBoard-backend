// 📦 reading the day packets (models/StudentMonth) as test rows — for the teachers' reports, the teacher's and the
// parents' views of a child (owner 2026-12-04). Old Attempt records are read as before; these rows are added.
const StudentMonth = require('../models/StudentMonth');
const IST = 5.5 * 3600e3;

const monthKey = d => new Date(new Date(d).getTime() + IST).toISOString().slice(0, 7);
function monthsBetween(from, to) {
  const out = [], a = new Date(new Date(from).getTime() + IST), b = new Date(new Date(to).getTime() + IST);
  let y = a.getUTCFullYear(), m = a.getUTCMonth();
  while (y < b.getUTCFullYear() || (y === b.getUTCFullYear() && m <= b.getUTCMonth())) { out.push(`${y}-${String(m + 1).padStart(2, '0')}`); if (++m > 11) { m = 0; y++; } }
  return out;
}
// a test's name from its short kind: t1..t4 lesson tests, r a new test, k:<kind> kind practice, p<n> paper, w<n> weekly
function testName(lesson, kind, en = false) {
  const k = String(kind || '');
  if (/^t[1-4]$/.test(k)) return `${lesson} · ${en ? 'Test' : 'टेस्ट'} ${k.slice(1)}`;
  if (k === 'r') return `${lesson} · ${en ? 'New test' : 'नवी टेस्ट'}`;
  if (k.startsWith('k:')) return `🎯 ${k.slice(2)} — ${en ? 'practice' : 'सराव'}`;
  if (/^p\d+$/.test(k)) return `📄 ${en ? 'Practice paper' : 'सराव पेपर'} ${k.slice(1)}`;
  if (/^w\d+$/.test(k)) return `🗓️ ${en ? 'Weekly test' : 'साप्ताहिक test'} ${k.slice(1)}`;
  return lesson || k;
}
// every test row of these children between two dates (IST days)
async function rows(codes, from, to) {
  codes = [...new Set((codes || []).filter(Boolean))];
  if (!codes.length) return [];
  const docs = await StudentMonth.find({ student_code: { $in: codes }, month: { $in: monthsBetween(from, to) } }, 'student_code month days').lean();
  const lo = new Date(from).getTime(), hi = new Date(to).getTime(), out = [];
  for (const d of docs) {
    for (const [dd, day] of Object.entries(d.days || {})) {
      const at = new Date(`${d.month}-${dd}T12:00:00+05:30`);   // the day's middle (IST)
      if (at.getTime() < lo || at.getTime() >= hi) continue;
      for (const t of day?.t || []) {
        const [subject, lesson, kind, right, n, marks, max, sec, weak] = t;
        out.push({ student_code: d.student_code, source: 'engine', day: `${d.month}-${dd}`, submitted_at: at, subject: subject || '', chapter: lesson || '', kind: kind || '',
          quiz_title: testName(lesson, kind), total_questions: +n || 0, correct_answers: +right || 0, wrong_answers: Math.max(0, (+n || 0) - (+right || 0)),
          marks_obtained: +marks || 0, max_marks: +max || 0, score: +right || 0, time_taken: +sec || 0, weak: Array.isArray(weak) ? weak : [] });
      }
    }
  }
  return out.sort((a, b) => b.submitted_at - a.submitted_at);
}
// per child: tests, marks, max, the last day
async function stats(codes, months = 3) {
  const to = new Date(), from = new Date(Date.now() - months * 31 * 864e5);
  const m = new Map();
  for (const r of await rows(codes, from, to)) {
    const s = m.get(r.student_code) || { tests: 0, marks: 0, max: 0, last: null };
    s.tests++; s.marks += r.marks_obtained; s.max += r.max_marks; if (!s.last || r.submitted_at > s.last) s.last = r.submitted_at;
    m.set(r.student_code, s);
  }
  return m;
}
module.exports = { rows, stats, testName, monthKey, monthsBetween };
