// ⚠️ "चूक कळवा" — students report a wrong-looking question while solving a test; the Admin reviews them.
//   POST /api/question-reports            (student)  one report (again for the same question = updated)
//   GET  /api/question-reports/mine       (student)  my reports fixed since and not yet thanked for
//   POST /api/question-reports/mine/told  (student)  the Digital Teacher thanked → do not again
//   GET  /api/question-reports/admin?status=open|ok|fixed   (Admin)  grouped by question
//   POST /api/question-reports/admin/resolve { key, status: ok|fixed|open }   (Admin)
const express = require('express');
const crypto = require('crypto');
const asyncHandler = require('../utils/asyncHandler');
const AppError = require('../utils/AppError');
const { requireAdmin, requireStudent } = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/rateLimiter');
const QuestionReport = require('../models/QuestionReport');

const router = express.Router();
const REASONS = ['same_options', 'wrong_answer', 'wrong_text', 'picture', 'other'];
const str = (v, n) => String(v ?? '').slice(0, n);
const keep = (v, n = 4000) => (/^data:/i.test(String(v || '')) ? '' : str(v, n));   // no pictures made inside the test
const perStudent = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 60, keyFn: req => 'qr:' + (req.user?.student_code || req.ip), message: 'खूप reports — थोड्या वेळाने' });

router.post('/', requireStudent, perStudent, asyncHandler(async (req, res) => {
  const b = req.body || {};
  const code = req.user?.student_code;
  if (!code) throw new AppError('Student login required', 401);
  const reasons = [].concat(b.reasons || []).map(String).filter(r => REASONS.includes(r)).slice(0, 5);
  const note = str(b.note, 300).trim();
  if (!reasons.length && !note) throw new AppError('काय चूक आहे ते निवडा', 400);
  const source = b.source === 'engine' ? 'engine' : 'admin';
  const question = str(b.question, 4000);
  const options = {};
  for (const k of ['A', 'B', 'C', 'D', 'E']) if (b.options?.[k] != null) options[k] = str(b.options[k], 500);
  // the same question → the same key: an engine question by what it says, an Admin question by its id
  const key = source === 'engine'
    ? 'e:' + crypto.createHash('sha1').update(question + '|' + JSON.stringify(options) + '|' + str(b.answer, 20)).digest('hex').slice(0, 20)
    : 'a:' + str(b.quiz_id, 120) + ':' + str(b.q_id, 120);
  const e = b.engine && typeof b.engine === 'object' ? b.engine : null;
  const engine = source === 'engine' && e ? { exam: str(e.exam, 4), lang: str(e.lang, 6), subject: str(e.subject, 60), lesson: str(e.lesson, 120), no: +e.no || 0, level: +e.level || 0, kind: str(e.kind, 20), key: str(e.key, 60) } : null;
  const doc = {
    key, student_code: code, source, reasons, note,
    quiz_id: str(b.quiz_id, 120), quiz_title: str(b.quiz_title, 200), q_id: str(b.q_id, 120), q_index: Number.isInteger(+b.q_index) ? +b.q_index : -1,
    batch: str(b.batch, 120), subject: str(b.subject, 120), chapter: str(b.chapter, 200),
    question, options, answer: str(b.answer, 20), given: str(b.given, 20), explanation: keep(b.explanation), image: keep(b.image, 600), engine,
  };
  await QuestionReport.updateOne({ key, student_code: code }, { $set: { ...doc, status: 'open', resolved_at: null, told_student: false } }, { upsert: true });
  _blk.at = 0;
  res.json({ success: true });
}));

// GET /api/question-reports/blocked — owner 2026-12-03: one student's report takes the question out of every test at once
// (the phone puts another of the same kind in its place); "✅ बरोबरच आहे" in the Admin brings it back
let _blk = { at: 0, keys: [] };
router.get('/blocked', asyncHandler(async (_req, res) => {
  if (Date.now() - _blk.at > 60e3) _blk = { at: Date.now(), keys: await QuestionReport.distinct('key', { status: { $in: ['open', 'fixed'] } }) };
  res.set('Cache-Control', 'public, max-age=60');
  res.json({ success: true, data: _blk.keys });
}));
router.get('/mine', requireStudent, asyncHandler(async (req, res) => {
  const list = await QuestionReport.find({ student_code: req.user?.student_code, status: 'fixed', told_student: false }).select('key question quiz_title subject').limit(10).lean();
  res.json({ success: true, data: list.map(x => ({ key: x.key, question: str(x.question, 120), quiz_title: x.quiz_title, subject: x.subject })) });
}));
router.post('/mine/told', requireStudent, asyncHandler(async (req, res) => {
  const keys = [].concat(req.body?.keys || []).map(k => str(k, 160)).slice(0, 20);
  await QuestionReport.updateMany({ student_code: req.user?.student_code, key: { $in: keys }, status: 'fixed' }, { $set: { told_student: true } });
  res.json({ success: true });
}));

router.get('/admin', requireAdmin, asyncHandler(async (req, res) => {
  const status = ['open', 'ok', 'fixed'].includes(req.query.status) ? req.query.status : 'open';
  const rows = await QuestionReport.find({ status }).sort({ created_at: -1 }).limit(2000).lean();
  const groups = new Map();
  for (const r of rows) {
    let g = groups.get(r.key);
    if (!g) { g = { key: r.key, source: r.source, question: r.question, options: r.options, answer: r.answer, explanation: r.explanation, image: r.image, engine: r.engine, quiz_id: r.quiz_id, quiz_title: r.quiz_title, q_id: r.q_id, q_index: r.q_index, batch: r.batch, subject: r.subject, chapter: r.chapter, count: 0, reasons: {}, notes: [], students: [], first: r.created_at, last: r.created_at, resolved_at: r.resolved_at }; groups.set(r.key, g); }
    g.count++;
    for (const x of r.reasons) g.reasons[x] = (g.reasons[x] || 0) + 1;
    if (r.note) g.notes.push(r.note);
    if (r.given) g.students.push({ code: r.student_code, given: r.given }); else g.students.push({ code: r.student_code });
    if (r.created_at < g.first) g.first = r.created_at;
    if (r.created_at > g.last) g.last = r.created_at;
  }
  const counts = Object.fromEntries(await Promise.all(['open', 'ok', 'fixed'].map(async s => [s, (await QuestionReport.distinct('key', { status: s })).length])));
  res.json({ success: true, data: { status, counts, groups: [...groups.values()].sort((a, b) => b.count - a.count || new Date(b.last) - new Date(a.last)) } });
}));
router.post('/admin/resolve', requireAdmin, asyncHandler(async (req, res) => {
  const key = str(req.body?.key, 160), status = req.body?.status;
  if (!key || !['ok', 'fixed', 'open'].includes(status)) throw new AppError('key / status?', 400);
  const r = await QuestionReport.updateMany({ key }, { $set: { status, resolved_at: status === 'open' ? null : new Date(), ...(status === 'fixed' ? {} : { told_student: false }) } });
  _blk.at = 0;   // the blocked list again at once
  res.json({ success: true, data: { updated: r.modifiedCount } });
}));

module.exports = router;
