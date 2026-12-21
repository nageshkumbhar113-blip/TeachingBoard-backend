// 🎬 NKs's default video for each lesson Test 1–4 (owner 2026-12-21, see models/EngineVideo.js).
// Tool (owner's PC, tools/yt-live): sends the videos that have gone public — header x-engine-video-key must equal
// the ENGINE_VIDEO_KEY env value (Render). App: GET the map of one exam + medium (no login: free children see it
// too, and the videos are public on YouTube anyway). Admin: the list, hide / show one.
const EngineVideo = require('../models/EngineVideo');
const asyncHandler = require('../utils/asyncHandler');
const AppError = require('../utils/AppError');

const str = (v, n = 200) => String(v ?? '').trim().slice(0, n);
const YT = /^[A-Za-z0-9_-]{11}$/;
const keyOf = v => [v.exam, v.lang, v.subject, v.lesson, v.no].join('|');

// GET /api/engine-videos?exam=4&lang=mr → { data: { key: video_id } } (public, cached a little)
exports.map = asyncHandler(async (req, res) => {
  const exam = str(req.query.exam, 20), lang = str(req.query.lang, 10);
  if (!exam) throw new AppError('exam required', 400);
  const q = { exam, hidden: false, public_at: { $ne: null, $lte: new Date() } };
  if (lang) q.lang = lang;
  const rows = await EngineVideo.find(q, 'key video_id title').lean();
  res.set('Cache-Control', 'public, max-age=600');
  res.json({ success: true, data: Object.fromEntries(rows.map(r => [r.key, { v: r.video_id, t: r.title }])) });
});

// POST /api/engine-videos/tool  { videos: [{ exam, lang, subject, lesson, no, course, title, video_id, public_at }] }
exports.toolSave = asyncHandler(async (req, res) => {
  const want = String(process.env.ENGINE_VIDEO_KEY || '').trim();
  if (!want) throw new AppError('ENGINE_VIDEO_KEY is not set on the server', 503);
  if (String(req.get('x-engine-video-key') || '').trim() !== want) throw new AppError('bad key', 401);
  const list = Array.isArray(req.body?.videos) ? req.body.videos.slice(0, 500) : [];
  let saved = 0;
  for (const x of list) {
    const v = { exam: str(x.exam, 20), lang: str(x.lang, 10), subject: str(x.subject, 120), lesson: str(x.lesson, 240), no: Number(x.no), course: str(x.course, 30), title: str(x.title, 140), video_id: str(x.video_id, 11) };
    if (!v.exam || !v.lang || !v.subject || !v.lesson || !(v.no >= 1 && v.no <= 4) || !YT.test(v.video_id)) continue;
    const at = x.public_at ? new Date(x.public_at) : null;
    v.public_at = at && !isNaN(at) ? at : null;
    await EngineVideo.updateOne({ key: keyOf(v) }, { $set: { ...v, key: keyOf(v) } }, { upsert: true });
    saved++;
  }
  res.json({ success: true, saved });
});

// GET /api/engine-videos/admin — every video (newest first)
exports.adminList = asyncHandler(async (req, res) => {
  const rows = await EngineVideo.find({}).sort({ public_at: -1, created_at: -1 }).limit(2000).lean();
  res.json({ success: true, data: rows.map(r => ({ key: r.key, course: r.course, exam: r.exam, lang: r.lang, subject: r.subject, lesson: r.lesson, no: r.no, title: r.title, video_id: r.video_id, public_at: r.public_at, hidden: !!r.hidden })) });
});

// POST /api/engine-videos/admin/hide  { key, hidden }
exports.adminHide = asyncHandler(async (req, res) => {
  const key = str(req.body?.key, 400), hidden = req.body?.hidden !== false;
  const r = await EngineVideo.updateOne({ key }, { $set: { hidden } });
  if (!r.matchedCount) throw new AppError('Video सापडला नाही', 404);
  res.json({ success: true, hidden });
});
