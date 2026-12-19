// 👔 /api/jobs — hiring from the newspaper ad (owner 2026-12-19): nkseduorbit.in/job tells the work in detail,
// only those who want it Register (questions + a 30-second voice; no resume file — Admin makes the resume from the answers).
// Files: Cloudinary "authenticated" (private — opened only through a signed link made for the admin);
// without Cloudinary (local test) they stay in Mongo. One application per mobile + role (a new one replaces the old).
const express = require('express');
const { v2: cloudinary } = require('cloudinary');
const { mongoose } = require('../config/db');
const { requireAdmin } = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/rateLimiter');
const asyncHandler = require('../utils/asyncHandler');
const AppError = require('../utils/AppError');

cloudinary.config({ cloud_name: process.env.CLOUDINARY_CLOUD_NAME, api_key: process.env.CLOUDINARY_API_KEY, api_secret: process.env.CLOUDINARY_API_SECRET, secure: true });
const CLOUD = () => !!(process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET);

const ROLES = ['calling', 'field'];
const STATUS = ['new', 'talked', 'interview', 'selected', 'no'];
const fileSchema = new mongoose.Schema({ kind: String, mime: String, size: Number, public_id: String, rtype: String, data: Buffer }, { _id: false });
const JobApplication = mongoose.models.JobApplication || mongoose.model('JobApplication', new mongoose.Schema({
  role: { type: String, enum: ROLES, required: true },
  name: { type: String, required: true }, mobile: { type: String, required: true, index: true },
  answers: { type: Object, default: {} },        // the Register questions, as asked on the page
  files: { type: [fileSchema], default: [] },    // the 30-second voice
  status: { type: String, enum: STATUS, default: 'new', index: true },
  note: { type: String, default: '' },
  ip: String, ua: String,
  expireAt: { type: Date, default: null },       // "❌ नाही" + 180 days → the record and its voice are deleted (sweep below)
}, { timestamps: true }));

const clean = (x, n = 200) => String(x ?? '').replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const ipOf = req => (String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.ip || '').slice(0, 64);
async function keepFile(kind, dataUrl) {
  const m = /^data:([\w/+.-]+)(?:;[^,]*)?;base64,(.+)$/.exec(String(dataUrl || ''));
  if (!m) throw new AppError('आवाज record झाला नाही — पुन्हा record करा', 400);
  const mime = m[1].toLowerCase(), buf = Buffer.from(m[2], 'base64');
  if (!/^audio\//.test(mime)) throw new AppError('आवाजाची file चालत नाही', 400);
  if (buf.length > 1.5e6) throw new AppError('आवाज 30 सेकंदांपेक्षा मोठा आहे', 400);
  if (!CLOUD()) return { kind, mime, size: buf.length, data: buf };
  const rtype = 'video';   // Cloudinary keeps audio under "video"
  const r = await cloudinary.uploader.upload(`data:${mime};base64,${m[2]}`, { resource_type: rtype, type: 'authenticated', folder: 'teachingboard/jobs' });
  return { kind, mime, size: buf.length, public_id: r.public_id, rtype };
}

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
  if (!b.voice) throw new AppError('30 सेकंद स्वतःबद्दल बोलून record करा', 400);
  const files = [await keepFile('voice', b.voice)];
  const old = await JobApplication.findOne({ mobile, role });
  if (old && CLOUD()) for (const f of old.files || []) if (f.public_id) cloudinary.uploader.destroy(f.public_id, { resource_type: f.rtype, type: 'authenticated' }).catch(() => {});
  await JobApplication.findOneAndUpdate({ mobile, role }, { $set: { name, answers, files, status: 'new', ip: ipOf(req), ua: clean(req.headers['user-agent'], 160), expireAt: null } }, { upsert: true, new: true });
  res.json({ success: true });
}));

// "❌ नाही" for 180 days → the record and its voice go (Cloudinary too); run whenever the admin opens the list
async function sweep() {
  const old = await JobApplication.find({ status: 'no', expireAt: { $lte: new Date() } }, { files: 1 }).limit(200).lean();
  for (const a of old) {
    for (const f of a.files || []) if (f.public_id && CLOUD()) await cloudinary.uploader.destroy(f.public_id, { resource_type: f.rtype, type: 'authenticated', invalidate: true }).catch(() => {});
    await JobApplication.deleteOne({ _id: a._id });
  }
}

// ── Admin › 👔 भरती ──
const view = a => ({ id: a._id, role: a.role, name: a.name, mobile: a.mobile, answers: a.answers || {}, status: a.status, note: a.note || '', at: a.createdAt, updated: a.updatedAt,
  files: (a.files || []).map(f => ({ kind: f.kind, mime: f.mime, size: f.size })) });
router.get('/admin/list', requireAdmin, asyncHandler(async (_req, res) => {
  await sweep().catch(() => {});
  const list = await JobApplication.find({}, { 'files.data': 0 }).sort({ createdAt: -1 }).limit(1000).lean();
  res.json({ success: true, data: list.map(view) });
}));
router.patch('/admin/:id', requireAdmin, asyncHandler(async (req, res) => {
  const set = {}, b = req.body || {};
  if (b.status !== undefined) { if (!STATUS.includes(b.status)) throw new AppError('bad status', 400); set.status = b.status; set.expireAt = b.status === 'no' ? new Date(Date.now() + 180 * 864e5) : null; }
  if (b.note !== undefined) set.note = clean(b.note, 1000);
  const a = await JobApplication.findByIdAndUpdate(req.params.id, { $set: set }, { new: true, projection: { 'files.data': 0 } }).lean();
  if (!a) throw new AppError('अर्ज सापडला नाही', 404);
  res.json({ success: true, data: view(a) });
}));
// a file: a short-lived signed Cloudinary link, or the bytes themselves (local)
router.get('/admin/:id/file/:kind', requireAdmin, asyncHandler(async (req, res) => {
  const a = await JobApplication.findById(req.params.id).lean(); const f = a && (a.files || []).find(x => x.kind === req.params.kind);
  if (!f) throw new AppError('file नाही', 404);
  if (f.public_id) return res.json({ success: true, url: cloudinary.utils.private_download_url(f.public_id, f.rtype === 'raw' ? '' : (f.mime.split('/')[1] || '').replace('jpeg', 'jpg').replace(/;.*/, ''), { resource_type: f.rtype, type: 'authenticated', expires_at: Math.floor(Date.now() / 1000) + 600 }) });
  res.json({ success: true, url: `data:${f.mime};base64,${Buffer.from(f.data.buffer || f.data).toString('base64')}` });
}));

module.exports = router;
