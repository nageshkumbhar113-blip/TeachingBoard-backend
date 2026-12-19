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
  await JobApplication.findOneAndUpdate({ mobile, role }, { $set: { name, answers, status: 'new', ip: ipOf(req), ua: clean(req.headers['user-agent'], 160), expireAt: null } }, { upsert: true, new: true });
  res.json({ success: true });
}));

// ── Admin › 👔 भरती ──
const view = a => ({ id: a._id, role: a.role, name: a.name, mobile: a.mobile, answers: a.answers || {}, status: a.status, note: a.note || '', at: a.createdAt, updated: a.updatedAt });
router.get('/admin/list', requireAdmin, asyncHandler(async (_req, res) => {
  const list = await JobApplication.find({}, { ip: 0, ua: 0 }).sort({ createdAt: -1 }).limit(2000).lean();
  res.json({ success: true, data: list.map(view) });
}));
router.patch('/admin/:id', requireAdmin, asyncHandler(async (req, res) => {
  const set = {}, b = req.body || {};
  if (b.status !== undefined) { if (!STATUS.includes(b.status)) throw new AppError('bad status', 400); set.status = b.status; set.expireAt = b.status === 'no' ? new Date(Date.now() + 180 * 864e5) : null; }
  if (b.note !== undefined) set.note = clean(b.note, 1000);
  const a = await JobApplication.findByIdAndUpdate(req.params.id, { $set: set }, { new: true, projection: { ip: 0, ua: 0 } }).lean();
  if (!a) throw new AppError('अर्ज सापडला नाही', 404);
  res.json({ success: true, data: view(a) });
}));

module.exports = router;
