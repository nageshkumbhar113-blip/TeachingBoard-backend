// 👔 /api/jobs — hiring from the newspaper ad (owner 2026-12-19): nkseduorbit.in/job tells the work in detail,
// only those who want it Register. Text answers only (owner: no voice, no resume file — Admin makes the resume
// from the answers), kept in Atlas (collection jobapplications, ≈2 KB each). One application per mobile + role
// (a new one replaces the old). role 'field' = the school-visit job: no post open yet, the page takes names to call later.
const express = require('express');
const { mongoose } = require('../config/db');
const { requireAdmin } = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/rateLimiter');
const asyncHandler = require('../utils/asyncHandler');
const AppError = require('../utils/AppError');
const crypto = require('crypto');
const JT = require('../utils/jobTest');
const SITE = process.env.SITE_URL || 'https://nkseduorbit.in';

const ROLES = ['calling', 'field'];
const STATUS = ['new', 'talked', 'interview', 'selected', 'no'];
const JobApplication = mongoose.models.JobApplication || mongoose.model('JobApplication', new mongoose.Schema({
  role: { type: String, enum: ROLES, required: true },
  name: { type: String, required: true }, mobile: { type: String, required: true, index: true },
  answers: { type: Object, default: {} },        // the Register questions, as asked on the page
  status: { type: String, enum: STATUS, default: 'new', index: true },
  note: { type: String, default: '' },
  ip: String, ua: String,
  expireAt: { type: Date, default: null },       // "❌ नाही" + 180 days → the record goes by itself
  // 📝 the first-round test (Calling, owner 2026-12-24): { k: the private link key, startedAt, deadline, answers, savedAt,
  // submittedAt, mcq (auto), grades: { d18…m8 } and roleplay: { voice… } (the Admin's marks) }
  test: { type: Object, default: null },
}, { timestamps: true }));
JobApplication.collection?.createIndex?.({ expireAt: 1 }, { expireAfterSeconds: 0 }).catch(() => {});

const clean = (x, n = 200) => String(x ?? '').replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const ipOf = req => (String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.ip || '').slice(0, 64);

const router = express.Router();
const applyLimiter = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 8, message: 'खूप प्रयत्न झाले — थोड्या वेळाने पुन्हा करा' });

router.post('/apply', applyLimiter, asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (b.website) return res.json({ success: true });   // the hidden field only robots fill
  const role = ROLES.includes(b.role) ? b.role : '';
  const name = clean(b.name, 80), mobile = String(b.mobile || '').replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');
  if (!role) throw new AppError('कोणतं काम ते निवडा', 400);
  if (name.length < 2) throw new AppError('पूर्ण नाव लिहा', 400);
  if (!/^[6-9]\d{9}$/.test(mobile)) throw new AppError('10 अंकी mobile नंबर लिहा', 400);
  const answers = {}; for (const [k, v] of Object.entries(b.answers || {}).slice(0, 30)) answers[clean(k, 40)] = Array.isArray(v) ? v.slice(0, 10).map(x => clean(x, 80)) : clean(v, 600);
  const a = await JobApplication.findOneAndUpdate({ mobile, role }, { $set: { name, answers, status: 'new', ip: ipOf(req), ua: clean(req.headers['user-agent'], 160), expireAt: null } }, { upsert: true, new: true });
  // Calling: the first-round test link at once (a second application keeps the first test — it is given once)
  if (role === 'calling' && !(a.test && a.test.k)) { a.test = { k: crypto.randomBytes(12).toString('hex') }; await JobApplication.updateOne({ _id: a._id }, { $set: { test: a.test } }); }
  res.json({ success: true, test: role === 'calling' ? { id: String(a._id), k: a.test.k } : null });
}));

// ── 📝 the first-round test: once, 20 minutes by the server's clock; every answer saved as it is given (a lost
// internet or a closed page loses nothing: open the same link again within the time and go on) ──
const testLimiter = createRateLimiter({ windowMs: 10 * 60 * 1000, max: 400, message: 'थोड्या वेळाने पुन्हा करा' });
const GRACE = 60e3;   // a save that left just before the end still counts
async function testOf(req) {
  const id = String(req.params.id || ''), k = String((req.body && req.body.k) || req.query.k || '');
  if (!/^[a-f0-9]{24}$/.test(id) || !/^[a-f0-9]{24}$/.test(k)) throw new AppError('Test ची link चुकीची आहे', 404);
  const a = await JobApplication.findById(id);
  if (!a || !a.test || a.test.k !== k) throw new AppError('Test ची link चुकीची आहे', 404);
  return a;
}
const cleanAnswers = x => { const o = {}; for (const [k, v] of Object.entries(x || {}).slice(0, 40)) { if (JT.IDS.mcq.has(k) && ['A', 'B', 'C', 'D'].includes(v)) o[k] = v; else if (JT.IDS.written.has(k)) o[k] = String(v ?? '').slice(0, 1500); } return o; };
async function finish(a) {   // the test ends: the answers saved till now, marked
  const t = { ...a.test, submittedAt: a.test.submittedAt || new Date(), mcq: JT.scoreMcq(a.test.answers) };
  await JobApplication.updateOne({ _id: a._id }, { $set: { test: t } }); a.test = t; return a;
}
const state = a => {
  const t = a.test || {}, now = Date.now();
  // after the test (owner 2026-12-24): selected → the course pages to learn from; round 1 passed → pick a time for the call
  if (t.submittedAt && a.status === 'selected') return { state: 'training', name: a.name, courses: JT.TRAINING };
  if (t.submittedAt && t.r1 === 'pass') return { state: 'slot', name: a.name, slot: t.slot || null };
  if (t.submittedAt) return { state: 'done', name: a.name };
  if (!t.startedAt) return { state: 'new', name: a.name, minutes: JT.MINUTES };
  return { state: 'running', name: a.name, left: Math.max(0, Math.round((new Date(t.deadline) - now) / 1000)), paper: JT.paper(String(a._id)), answers: t.answers || {} };
};
router.get('/test/:id', testLimiter, asyncHandler(async (req, res) => {
  let a = await testOf(req);
  if (a.test.startedAt && !a.test.submittedAt && Date.now() > new Date(a.test.deadline).getTime() + GRACE) a = await finish(a);
  res.json({ success: true, data: state(a) });
}));
router.post('/test/:id/start', testLimiter, asyncHandler(async (req, res) => {
  const a = await testOf(req);
  if (!a.test.startedAt) { const now = new Date(); a.test = { ...a.test, startedAt: now, deadline: new Date(now.getTime() + JT.MINUTES * 60e3), answers: {} }; await JobApplication.updateOne({ _id: a._id }, { $set: { test: a.test } }); }
  res.json({ success: true, data: state(a) });
}));
router.post('/test/:id/save', testLimiter, asyncHandler(async (req, res) => {
  let a = await testOf(req);
  const t = a.test;
  if (!t.startedAt) throw new AppError('Test अजून सुरू केली नाही', 400);
  const late = Date.now() > new Date(t.deadline).getTime() + GRACE;
  if (!t.submittedAt && !late) { a.test = { ...t, answers: { ...(t.answers || {}), ...cleanAnswers(req.body && req.body.answers) }, savedAt: new Date() }; await JobApplication.updateOne({ _id: a._id }, { $set: { test: a.test } }); }
  if (req.body && req.body.submit && !a.test.submittedAt) a = await finish(a);
  else if (late && !a.test.submittedAt) a = await finish(a);
  res.json({ success: true, data: { state: a.test.submittedAt ? 'done' : 'running', left: Math.max(0, Math.round((new Date(a.test.deadline) - Date.now()) / 1000)) } });
}));

// round 1 passed: the candidate picks the time for the phone round (the Admin sees it in 👔 भरती)
router.post('/test/:id/slot', testLimiter, asyncHandler(async (req, res) => {
  const a = await testOf(req);
  if (!(a.test.submittedAt && a.test.r1 === 'pass')) throw new AppError('अजून नाही', 400);
  const b = req.body || {}, day = clean(b.day, 20), time = clean(b.time, 40), note = clean(b.note, 200);
  if (!day || !time) throw new AppError('दिवस आणि वेळ निवडा', 400);
  a.test = { ...a.test, slot: { day, time, note, at: new Date() } };
  await JobApplication.updateOne({ _id: a._id }, { $set: { test: a.test } });
  res.json({ success: true, data: state(a) });
}));

// ── Admin › 👔 भरती ──
const testView = a => { const t = a.test; if (!t) return null;
  const g = t.grades || {}, rp = t.roleplay || {}, sum = ids => ids.reduce((s, id) => s + (+g[id] || 0), 0);
  const written = sum(['d18', 'd19', 'd20']), maturity = sum(['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8']), role = JT.ROLEPLAY.reduce((s, [k]) => s + (+rp[k] || 0), 0);
  return { link: `${SITE}/job-test.html?id=${a._id}&k=${t.k}`, started: t.startedAt || null, submitted: t.submittedAt || null, answers: t.submittedAt ? (t.answers || {}) : null,
    mcq: t.submittedAt ? t.mcq : null, written, online: t.submittedAt ? (t.mcq || 0) + written : null, maturity, roleplay: role, grades: g, rp, r1: t.r1 || null, slot: t.slot || null }; };
const view = a => ({ id: a._id, role: a.role, name: a.name, mobile: a.mobile, answers: a.answers || {}, status: a.status, note: a.note || '', at: a.createdAt, updated: a.updatedAt, test: testView(a) });
router.get('/admin/test-key', requireAdmin, (_req, res) => res.json({ success: true, data: JT.key() }));
router.get('/admin/list', requireAdmin, asyncHandler(async (_req, res) => {
  const list = await JobApplication.find({}, { ip: 0, ua: 0 }).sort({ createdAt: -1 }).limit(2000).lean();
  res.json({ success: true, data: list.map(view) });
}));
router.patch('/admin/:id', requireAdmin, asyncHandler(async (req, res) => {
  const set = {}, b = req.body || {};
  if (b.status !== undefined) { if (!STATUS.includes(b.status)) throw new AppError('bad status', 400); set.status = b.status; set.expireAt = b.status === 'no' ? new Date(Date.now() + 180 * 864e5) : null; }
  if (b.note !== undefined) set.note = clean(b.note, 1000);
  // the Admin's marks of the test (written answers, maturity) and of the phone role-play
  // an older Calling application (before the test, 2026-12-24): the Admin makes its test link
  if (b.makeTest) { const c0 = await JobApplication.findById(req.params.id, { test: 1, role: 1 }).lean(); if (c0 && c0.role === 'calling' && !(c0.test && c0.test.k)) set.test = { k: crypto.randomBytes(12).toString('hex') }; }
  const cur = (b.r1 !== undefined || b.grades || b.roleplay) ? await JobApplication.findById(req.params.id, { test: 1 }).lean() : null;
  if ((b.r1 !== undefined || b.grades || b.roleplay) && !(cur && cur.test)) throw new AppError('Test नाही', 400);
  if (b.r1 !== undefined) { if (![null, 'pass', 'fail'].includes(b.r1)) throw new AppError('bad r1', 400); set['test.r1'] = b.r1; if (b.r1 === 'pass') set.status = 'interview'; }
  if (b.grades || b.roleplay) {
    const cap = (v, m) => Math.max(0, Math.min(m, Math.round((+v || 0) * 2) / 2)), K = JT.key();
    const grades = { ...(cur.test.grades || {}) }; for (const [k, v] of Object.entries(b.grades || {})) if (K.written[k]) grades[k] = cap(v, K.written[k].marks);
    const rp = { ...(cur.test.roleplay || {}) }; for (const [k, v] of Object.entries(b.roleplay || {})) if (JT.ROLEPLAY.some(x => x[0] === k)) rp[k] = cap(v, 5);
    set['test.grades'] = grades; set['test.roleplay'] = rp;
  }
  const a = await JobApplication.findByIdAndUpdate(req.params.id, { $set: set }, { new: true, projection: { ip: 0, ua: 0 } }).lean();
  if (!a) throw new AppError('अर्ज सापडला नाही', 404);
  res.json({ success: true, data: view(a) });
}));

module.exports = router;
