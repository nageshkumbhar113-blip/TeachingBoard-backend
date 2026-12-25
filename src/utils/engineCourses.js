// 🎓 Engine courses (owner 2026-12-05): the 4थी / 7वी शिष्यवृत्ती courses are made once from the engine and keep a fixed key
// (Batch.engine_key) — the app, the free days and the papers read the key, never the course's name. The Admin only
// handles price, offers, cover and on/off. Courses without a key are still recognised by their name (older courses).
const COURSES = [
  { key: 'sch4-mr', exam: '4', lang: 'mr', name: '4थी शिष्यवृत्ती परीक्षा (मराठी माध्यम)', standard: '4th', medium: 'Marathi', group: 'school' },
  { key: 'sch4-semi', exam: '4', lang: 'semi', name: '4थी शिष्यवृत्ती परीक्षा (सेमी इंग्रजी माध्यम)', standard: '4th', medium: 'Semi-English', group: 'school' },
  { key: 'sch4-en', exam: '4', lang: 'en', name: '4th Scholarship Exam (English Medium)', standard: '4th', medium: 'English', group: 'school' },
  { key: 'sch7-mr', exam: '7', lang: 'mr', name: '7वी शिष्यवृत्ती परीक्षा (मराठी माध्यम)', standard: '7th', medium: 'Marathi', group: 'school' },
  { key: 'sch7-semi', exam: '7', lang: 'semi', name: '7वी शिष्यवृत्ती परीक्षा (सेमी इंग्रजी माध्यम)', standard: '7th', medium: 'Semi-English', group: 'school' },
  { key: 'sch7-en', exam: '7', lang: 'en', name: '7th Scholarship Exam (English Medium)', standard: '7th', medium: 'English', group: 'school' },
  // 🎓 8वी NMMS (owner 2026-12-25: the old server class out, the engine course in its place). link = the class that was
  // already there: it gets the key, so its students, PINs, plan days, payments, links and ads stay as they are.
  { key: 'nmms8-mr', exam: 'nmms8', lang: 'mr', name: '8वी NMMS परीक्षा (मराठी माध्यम)', link: '8th NMMS EXAM 26-27 BATCH', standard: '8th', medium: 'Marathi', group: 'school' },
  { key: 'nmms8-semi', exam: 'nmms8', lang: 'semi', name: '8वी NMMS परीक्षा (सेमी इंग्रजी माध्यम)', standard: '8th', medium: 'Semi-English', group: 'school' },
  // English medium: open this line only after the next Student AAB (11.2.x does not know the subject 'History and Civics')
  // { key: 'nmms8-en', exam: 'nmms8', lang: 'en', name: '8th NMMS Exam (English Medium)', standard: '8th', medium: 'English', group: 'school' },
  { key: 'tet1-mr', exam: 'tet1', lang: 'mr', name: 'MAHATET पेपर 1 (1ली–5वी, मराठी माध्यम)', standard: 'TET', medium: 'Marathi', group: 'exam' },
  { key: 'tet1-en', exam: 'tet1', lang: 'en', name: 'MAHATET Paper 1 (Classes 1–5, English Medium)', standard: 'TET', medium: 'English', group: 'exam' },
  { key: 'tet2ms-mr', exam: 'tet2ms', lang: 'mr', name: 'MAHATET पेपर 2 गणित-विज्ञान (6वी–8वी, मराठी माध्यम)', standard: 'TET', medium: 'Marathi', group: 'exam' },
  { key: 'tet2ms-en', exam: 'tet2ms', lang: 'en', name: 'MAHATET Paper 2 Maths-Science (Classes 6–8, English Medium)', standard: 'TET', medium: 'English', group: 'exam' },
  { key: 'tet2ss-mr', exam: 'tet2ss', lang: 'mr', name: 'MAHATET पेपर 2 सामाजिक शास्त्रे (6वी–8वी, मराठी माध्यम)', standard: 'TET', medium: 'Marathi', group: 'exam' },
  { key: 'tet2ss-en', exam: 'tet2ss', lang: 'en', name: 'MAHATET Paper 2 Social Science (Classes 6–8, English Medium)', standard: 'TET', medium: 'English', group: 'exam' },
  // 🪖 AISSEE Class 6 (owner 2026-12-10). NTA bulletin 2027: "between 10 and 12 years as on 31 March 2027 for admission
  // to Class VI" = a child now in class 5 → standard '5th' (the first screen's 5वी chip). Mediums: the bulletin's 13 for
  // Class VI, of which Marathi and English serve this app (the Marathi booklet = Marathi + English; no सेमी medium).
  // School group with the same rules as every school course (plan expiry, locks, Sunday महा-Test). Free days: 5
  // (owner 2026-12-10; every school course now gets 5 — contentAccess FREE_DAYS_ENGINE default 5).
  // Own start prices (owner 2026-12-10): 250 / 500 / 849 / 1250.
  { key: 'aissee6-mr', exam: 'aissee6', lang: 'mr', name: 'AISSEE सैनिक स्कूल प्रवेश परीक्षा (6वी प्रवेश, मराठी माध्यम)', standard: '5th', medium: 'Marathi', group: 'school', free_days: 3, prices: { monthly_price: 250, quarterly_price: 500, halfyearly_price: 849, yearly_price: 1250 } },
  { key: 'aissee6-en', exam: 'aissee6', lang: 'en', name: 'AISSEE Sainik School Entrance Exam (Class 6 entry, English Medium)', standard: '5th', medium: 'English', group: 'school', free_days: 3, prices: { monthly_price: 250, quarterly_price: 500, halfyearly_price: 849, yearly_price: 1250 } },
  // 🎓 MHT-CET PCM (owner 2026-12-23): English only (the CET paper is in English), an exam course — 2 free days,
  // only 6 months ₹699 and a year ₹999 (0 = plan not offered)
  { key: 'mhtpcm-en', exam: 'mhtpcm', lang: 'en', name: 'MHT-CET PCM (Physics, Chemistry, Maths — English Medium)', standard: '12th', medium: 'English', group: 'exam', free_days: 2, prices: { monthly_price: 0, quarterly_price: 0, halfyearly_price: 699, yearly_price: 999 } },
  { key: 'mhtpcb-en', exam: 'mhtpcb', lang: 'en', name: 'MHT-CET PCB (Physics, Chemistry, Biology — English Medium)', standard: '12th', medium: 'English', group: 'exam', free_days: 2, prices: { monthly_price: 0, quarterly_price: 0, halfyearly_price: 699, yearly_price: 999 } },
];
const KEYS = COURSES.map(c => c.key);
// 🎒 / 🎯 the app's two sections (owner 2026-12-09): every course line above carries its group — 'school' (4थी, 7वी, …:
// a child uses it, the parents and the teacher see it) or 'exam' (MAHATET, later TAIT, police …: an adult who signs up
// alone, no parent / teacher parts, 2 free days, the Sunday महा-Test on the phone). Every feature asks groupOf / groupOfName,
// never a course name, so a new exam = one line in COURSES. A class with no engine key (8th NMMS …) is 'school'.
const GROUPS = ['school', 'exam'];
const groupOf = key => COURSES.find(c => c.key === key)?.group || 'school';
function groupOfName(name) { const n = String(name || '').trim(), k = keyOf(n) || COURSES.find(c => c.name === n)?.key; return k ? groupOf(k) : 'school'; }
// "लवकरच" courses (owner 2026-12-09): the interest poll in each section — the owner edits these two lists. key = the
// course key it will get in COURSES later (the phone never shows an item whose key is already a course, and tells the
// people who asked for it once it comes).
const COMING_SOON = {
  school: [
    { id: 'jnv6', key: 'jnv6', mr: 'नवोदय JNVST (6वी प्रवेश)', en: 'Navodaya JNVST (Class 6)' },
    { id: 'jnv9', key: 'jnv9', mr: 'नवोदय (9वी प्रवेश)', en: 'Navodaya (Class 9)' },
    // 'aissee' (6वी / 9वी) became the course aissee6 + this item for Class 9 (2026-12-10); the phone maps old 'aissee' votes to aissee6
    { id: 'aissee9', key: 'aissee9', mr: 'सैनिक स्कूल AISSEE (9वी प्रवेश)', en: 'Sainik School AISSEE (Class 9)' },
    { id: 'rms', key: 'rms', mr: 'राष्ट्रीय मिलिटरी स्कूल (RMS)', en: 'Rashtriya Military School (RMS)' },
    { id: 'rimc', key: 'rimc', mr: 'RIMC डेहराडून', en: 'RIMC Dehradun' },
  ],
  // the competitive list is shown in groups (sub): भरती / MPSC / UPSC / शिक्षक; top: true = marked ⭐ first in its group
  exam: [
    { id: 'police', key: 'police', sub: 'भरती', mr: 'पोलीस भरती', en: 'Police Bharti' },
    { id: 'talathi', key: 'talathi', sub: 'भरती', mr: 'तलाठी भरती', en: 'Talathi Bharti' },
    { id: 'zp', key: 'zp', sub: 'भरती', mr: 'जिल्हा परिषद भरती', en: 'Zilla Parishad Bharti' },
    { id: 'arogya', key: 'arogya', sub: 'भरती', mr: 'आरोग्य भरती', en: 'Health Dept. Bharti' },
    { id: 'mpscrajya', key: 'mpscrajya', sub: 'MPSC', top: true, mr: 'MPSC राज्यसेवा (पूर्व CSAT)', en: 'MPSC State Services (Prelims CSAT)' },
    { id: 'mpscb', key: 'mpscb', sub: 'MPSC', top: true, mr: 'MPSC गट ब संयुक्त (PSI / STI / ASO)', en: 'MPSC Group B Combined (PSI / STI / ASO)' },
    { id: 'mpscc', key: 'mpscc', sub: 'MPSC', mr: 'MPSC गट क संयुक्त (Excise SI, Tax Assistant, Clerk-Typist, Technical Assistant, Industry Inspector)', en: 'MPSC Group C Combined (Excise SI, Tax Assistant, Clerk-Typist, Technical Assistant, Industry Inspector)' },
    { id: 'mpsctech', key: 'mpsctech', sub: 'MPSC', mr: 'MPSC Technical Service', en: 'MPSC Technical Service' },
    { id: 'vansewa', key: 'vansewa', sub: 'MPSC', mr: 'वनसेवा (Forest)', en: 'Forest Service' },
    { id: 'rtoamvi', key: 'rtoamvi', sub: 'MPSC', mr: 'RTO AMVI', en: 'RTO AMVI' },
    { id: 'upsccsat', key: 'upsccsat', sub: 'UPSC', mr: 'UPSC CSAT', en: 'UPSC CSAT' },
    { id: 'tait', key: 'tait', sub: 'शिक्षक', mr: 'TAIT (शिक्षक अभियोग्यता)', en: 'TAIT (Teacher Aptitude)' },
    { id: 'ctet', key: 'ctet', sub: 'शिक्षक', mr: 'CTET', en: 'CTET' },
  ],
};
// the course keys that exist (a "लवकरच" item whose key is here is a course now) — first part of the key: tet1-mr → tet1
// the groups of the competitive list, in this order (label in English for English medium)
const SOON_SUBS = [{ id: 'भरती', en: 'Recruitment' }, { id: 'MPSC', en: 'MPSC' }, { id: 'UPSC', en: 'UPSC' }, { id: 'शिक्षक', en: 'Teacher exams' }];
const KEY_BASES = [...new Set(COURSES.map(c => c.key.split('-')[0]))];
const comingSoon = () => ({ ...Object.fromEntries(GROUPS.map(g => [g, COMING_SOON[g].filter(x => !KEY_BASES.includes(x.key)).map(x => ({ ...x, group: g }))])), subs: SOON_SUBS });
// the price a new engine course starts with (owner 2026-12-06: the owner sets the real price later in Pricing)
const START_PRICES = { monthly_price: 199, quarterly_price: 399, halfyearly_price: 699, yearly_price: 499 };
// 🎯 an exam-group course starts as a "Test Series" (owner sets the real prices in Pricing): 1 / 3 / 6 months / a year.
// Its plans run their full days (no 30 April cap: an exam course has no school year — StudentSubscription.computeExpiry).
const EXAM_START_PRICES = { monthly_price: 199, quarterly_price: 399, halfyearly_price: 699, yearly_price: 999 };   // owner 2026-12-09
const startPrices = key => ({ ...(groupOf(key) === 'exam' ? EXAM_START_PRICES : START_PRICES), ...(courseOf(key)?.prices || {}) });   // a course line may carry its own start prices (AISSEE)
let _map = new Map();   // course name → key (from the database)
async function refresh() {
  try {
    const Batch = require('../models/Batch');
    const rows = await Batch.find({ engine_key: { $in: KEYS } }, 'name engine_key').lean();
    _map = new Map(rows.map(r => [r.name, r.engine_key]));
  } catch (e) { console.warn('engine courses refresh', e.message); }
  return _map;
}
function start() { refresh(); setInterval(refresh, 5 * 60e3).unref?.(); }

// 🎓 the server makes the engine courses by itself (owner 2026-12-06: "the engine makes the courses, the Admin only
// edits"). src/data/engine-courses.json is written from the engine by tools/engine-pack/courses.cjs (every pack build).
// On start: a course that is missing is made (or a class with exactly its name gets the key), with the starting price,
// and its old server data is cleaned once (old questions / tests / notes; an old same-key class with no student goes);
// every course gets the engine's new subjects / lessons (never removes or renames what the Admin changed), its kinds
// and website samples. Making it again never makes a second course: one key = one course.
async function ensureCourses() {
  let data; try { data = require('../data/engine-courses.json'); } catch { return { skipped: 'no engine-courses.json' }; }
  const Batch = require('../models/Batch'), out = [];
  for (const d of data.courses || []) {
    const c = courseOf(d.key); if (!c || !Array.isArray(d.subjects) || !d.subjects.length) continue;
    try {
      let batch = await Batch.findOne({ engine_key: c.key }), fresh = false;
      if (!batch) {
        batch = await Batch.findOne({ name: { $in: [c.name, c.link].filter(Boolean) }, $or: [{ engine_key: '' }, { engine_key: { $exists: false } }] });
        if (!batch) batch = new Batch({ name: c.name, icon: '🎓', kind: 'exam', standard: c.standard, medium: c.medium, board: 'Maharashtra', pricing_type: 'paid', ...startPrices(c.key) });
        batch.engine_key = c.key; fresh = true;
      }
      if (!batch.kind) batch.kind = 'exam';
      if (!require('./plans').PLANS.some(p => Number(batch[p.field]) > 0)) Object.assign(batch, startPrices(c.key));
      let added = 0;
      for (const s of d.subjects) {
        const al = (s.aliases || []).map(x => String(x).toLowerCase());
        let sd = batch.subjects.find(x => x.name === s.name) || batch.subjects.find(x => al.includes(String(x.name).toLowerCase()));
        if (!sd) { batch.subjects.push({ name: s.name, chapters: [] }); sd = batch.subjects[batch.subjects.length - 1]; added++; }
        for (const ch of s.chapters || []) if (!sd.chapters.some(x => x.name === ch)) { sd.chapters.push({ name: ch, order: sd.chapters.length }); added++; }
      }
      if (d.kinds > 0) batch.engine_kinds = d.kinds;
      if (Array.isArray(d.samples) && d.samples.length) batch.engine_samples = d.samples;
      await batch.save(); await refresh();
      let cleaned = null;
      if (fresh) cleaned = await require('../controllers/batchController').engineClean({ key: c.key, subjects: d.subjects, samples: d.samples, kinds: d.kinds }).catch(e => ({ error: e.message }));
      out.push({ key: c.key, name: batch.name, made: fresh, added, cleaned: cleaned && !cleaned.error ? Object.values(cleaned.deleted || {}).reduce((a, b) => a + b, 0) : cleaned?.error || 0 });
    } catch (e) { out.push({ key: c.key, error: e.message }); }
  }
  try { require('../controllers/guestController').resetFreeTestCounts(); require('./courseFacts').resetCourseFacts?.(); } catch { /* fine */ }
  if (out.some(x => x.made || x.added || x.error)) console.log('🎓 engine courses:', JSON.stringify(out));
  return { courses: out };
}
// the key of a course: its own key, else (older courses) guessed from the name like before
function keyOf(name) {
  const n = String(name || '');
  if (_map.has(n)) return _map.get(n);
  if (!/शिष्यवृत्ती|scholarship/i.test(n)) return '';
  const ex = /(^|[^0-9])4\s*(थी|th)|चौथी/i.test(n) ? '4' : /(^|[^0-9])7\s*(वी|th)|सातवी/i.test(n) ? '7' : '';
  if (!ex) return '';
  return `sch${ex}-${/semi|सेमी/i.test(n) ? 'semi' : /english/i.test(n) ? 'en' : 'mr'}`;
}
const courseOf = key => COURSES.find(c => c.key === key) || null;
// an engine course's tests: every lesson has Test 1–4 (made on the phone) — counted from its lessons
const LESSON_TESTS = 4;
const engineTests = batch => (batch?.subjects || []).reduce((n, s) => n + (s.chapters || []).length, 0) * LESSON_TESTS;
// a student of an engine course: the phone makes its own reminders (cardNotify) — the server's daily pushes skip them
const isEngineStudent = u => !!keyOf((u?.assigned_batches || [])[0] || '');
// the engine course that a name means: an old name (an old link, an old lead, "( मराठी माध्यम )") → the linked
// course's name; any other name is returned as it is. Sync — reads the cached map.
function linkedName(key) { for (const [n, k] of _map) if (k === key) return n; return ''; }
function resolveName(name) {
  const n = String(name || '').trim();
  if (!n || _map.has(n)) return n;
  const k = keyOf(n);
  return (k && linkedName(k)) || n;
}
// { course name: key } for the app (only the courses that really carry a key)
const mapObject = () => Object.fromEntries(_map);
// { key: group } for the app (every course line, also the ones not made yet)
const groupsObject = () => Object.fromEntries(COURSES.map(c => [c.key, c.group || 'school']));
module.exports = { ensureCourses, COURSES, KEYS, START_PRICES, EXAM_START_PRICES, startPrices, GROUPS, groupOf, groupOfName, groupsObject, COMING_SOON, comingSoon, refresh, start, keyOf, courseOf, mapObject, linkedName, resolveName, isEngineStudent, engineTests, LESSON_TESTS };
