// 🎓 Engine courses (owner 2026-12-05): the 4थी / 7वी शिष्यवृत्ती courses are made once from the engine and keep a fixed key
// (Batch.engine_key) — the app, the free days and the papers read the key, never the course's name. The Admin only
// handles price, offers, cover and on/off. Courses without a key are still recognised by their name (older courses).
const COURSES = [
  { key: 'sch4-mr', exam: '4', lang: 'mr', name: '4थी शिष्यवृत्ती परीक्षा (मराठी माध्यम)', standard: '4th', medium: 'Marathi' },
  { key: 'sch4-semi', exam: '4', lang: 'semi', name: '4थी शिष्यवृत्ती परीक्षा (सेमी इंग्रजी माध्यम)', standard: '4th', medium: 'Semi-English' },
  { key: 'sch4-en', exam: '4', lang: 'en', name: '4th Scholarship Exam (English Medium)', standard: '4th', medium: 'English' },
  { key: 'sch7-mr', exam: '7', lang: 'mr', name: '7वी शिष्यवृत्ती परीक्षा (मराठी माध्यम)', standard: '7th', medium: 'Marathi' },
  { key: 'sch7-semi', exam: '7', lang: 'semi', name: '7वी शिष्यवृत्ती परीक्षा (सेमी इंग्रजी माध्यम)', standard: '7th', medium: 'Semi-English' },
  { key: 'sch7-en', exam: '7', lang: 'en', name: '7th Scholarship Exam (English Medium)', standard: '7th', medium: 'English' },
];
const KEYS = COURSES.map(c => c.key);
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
// { course name: key } for the app (only the courses that really carry a key)
const mapObject = () => Object.fromEntries(_map);
module.exports = { COURSES, KEYS, refresh, start, keyOf, courseOf, mapObject };
