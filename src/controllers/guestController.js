const { randomBytes } = require('crypto');
const Batch = require('../models/Batch');
const Attempt = require('../models/Attempt');
const GuestLead = require('../models/GuestLead');
const asyncHandler = require('../utils/asyncHandler');
const AppError = require('../utils/AppError');
const { createGuestToken } = require('../utils/token');
const { rankOnTest } = require('../utils/testRank');
const { randomUUID } = require('crypto');
const User = require('../models/User');
const StudentSubscription = require('../models/StudentSubscription');
const razorpay = require('../utils/razorpay');
const { isWeakPin } = require('../utils/pin');
const Quiz = require('../models/Quiz');
const { isQuizLocked } = require('../utils/contentAccess');
const CommissionEntry = require('../models/CommissionEntry');
const Note = require('../models/Note');
const META = require('../utils/meta');
const GADS = require('../utils/googleAds');
const SLSQuestion = require('../models/SLSQuestion');
const BOT = require('../utils/waBot');
const { isChapterIdFree, makeChapterId } = require('../utils/contentAccess');

// Free part without login (docs/PLAN_guest_funnel.md). A guest gets a signed
// token for the one batch they picked; middleware/auth.js turns it into a
// free-tier student that can only read free content and submit tests.

// 🎁 first-payment offers: the admin runs them (Admin › Sync › 🎁 सूट settings — on/off, %, hours, name, repeat,
// end date, stop all); the rules live in utils/offerConfig.js. A given offer keeps its own promised steps.
const OC = require('../utils/offerConfig');
const _teamOfferNow = (lead, now = Date.now()) => OC.teamNow(lead, now);
// the offer right now: { percent, ends, stage, name } or null — the team's offer first (it is given on purpose)
const _offerNow = (lead, now = Date.now()) => OC.offerNow(lead, now);
// a new test offer for this family now (once per the admin's repeat rule; a sibling on the same parent number
// shares the family's offer), or nothing when the admin has it off
async function _giveOffer(lead) {
  const now = new Date();
  if (!OC.mayGive(lead.offer, now)) return false;
  if (lead.parent_mobile) {
    const others = await GuestLead.find({ parent_mobile: lead.parent_mobile, gid: { $ne: lead.gid }, 'offer.issued_at': { $ne: null } }).sort({ 'offer.issued_at': -1 }).limit(5).lean();
    const kept = others.find(x => !OC.mayGive(x.offer, now));
    if (kept) { lead.offer = kept.offer; await lead.save(); return true; }
  }
  lead.offer = OC.newOffer(now);
  await lead.save();
  return true;
}
// 'ad' = a Facebook / Instagram ad's link (ref = the ad's id, Admin › Sync › Ads)
const SOURCES = new Set(['admin', 'friend', 'teacher', 'student', 'shop', 'ad', 'web']);
const EVENT_STEPS = new Set(['browsed', 'link_sent', 'engaged', 'shared_friend', 'shared_parent', 'offer_seen', 'checkout', 'wa_bot', 'lesson', 'app_click']);

const _clean = (v, max = 60) => String(v || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, max);
const _istMonth = (d = new Date()) => new Date(d.getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 7);
const _gidOf = req => String(req.user?.id || '').replace(/^guest:/, '');

function _newGid() {
  return randomBytes(5).toString('hex').toUpperCase();   // GUEST-XXXXXXXXXX
}

// 10-digit Indian mobile from whatever the phone / contacts gave us
// ("+91 98…", "098…", spaces, dashes). '' when it is not a plausible number.
function normalizeMobile(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  if (!/^[6-9]\d{9}$/.test(d)) return '';
  if (/^(\d)\1{9}$/.test(d)) return '';                         // 9999999999
  if (['6789012345', '9876543210', '7894561230'].includes(d)) return '';
  return d;
}

function _profile(lead) {
  return {
    guest: true,
    gid: lead.gid,
    name: lead.name,
    student_code: `GUEST-${lead.gid}`,
    assigned_batches: lead.batch ? [lead.batch] : [],
    access_level: 'free',
    has_parent_mobile: !!lead.parent_mobile,
  };
}

function _offerView(lead) {
  const o = lead?.offer;
  const team = _teamOfferNow(lead);
  if (team) return { percent: team.percent, expires_at: team.ends, active: true, stage: 'team', name: '', month: o?.month || '', steps: [{ percent: team.percent, ends: team.ends }] };
  if (!o || !o.expires_at) return null;
  const now = _offerNow(lead);
  const steps = o.stopped_at || (OC.current().stop_all_at && new Date(o.issued_at) < new Date(OC.current().stop_all_at)) ? [] : OC.testSteps(o);
  // percent / expires_at / active = the step running now (what the pages show and the checkout uses);
  // steps = the whole rule, shown on the pay page; name = the admin's name for it ("दिवाळी offer")
  return {
    percent: now ? now.percent : o.percent,
    expires_at: now ? now.ends : o.expires_at,
    active: !!now,
    stage: now ? now.stage : 0,
    name: o.name || '',
    month: o.month,
    steps,
  };
}

async function _lead(req) {
  const gid = _gidOf(req);
  const lead = gid ? await GuestLead.findOne({ gid }) : null;
  if (!lead) throw new AppError('Guest session not found', 401);
  return lead;
}

// The guest endpoints (other than batches / session) need a guest token.
function requireGuest(req, res, next) {
  if (!req.user?.guest) return res.status(401).json({ success: false, message: 'Guest session required' });
  next();
}

// How many published tests of each class a free visitor can open (cached 5 min) — for
// Admin's per-class free-link message ("✅ 12 Free Tests").
let _freeCount = null, _freeCountAt = 0;
async function _freeTestCounts() {
  if (_freeCount && Date.now() - _freeCountAt < 5 * 60 * 1000) return _freeCount;
  const visitor = { role: 'student', status: 'active', free_tier: true, expiry_date: null };
  const quizzes = await Quiz.find({ status: 'published' }, 'batch subject chapter paper_mode sections.source_batch sections.subject sections.chapter').lean();
  const out = {};
  for (const q of quizzes) if (!(await isQuizLocked(visitor, q))) out[q.batch] = (out[q.batch] || 0) + 1;
  // engine courses: every lesson's Test 1–4 on the phone (open during the free days)
  const EC = require('../utils/engineCourses');
  for (const b of await Batch.find({ is_active: { $ne: false } }, 'name subjects.chapters.name').lean()) if (EC.keyOf(b.name)) out[b.name] = EC.engineTests(b);
  _freeCount = out; _freeCountAt = Date.now();
  return out;
}

// GET /api/guest/batches — the batch picker (no token needed).
exports.listBatches = asyncHandler(async (_req, res) => {
  const batches = await Batch.find({ is_active: { $ne: false } }, 'name icon cover_image board medium standard kind subjects.name').lean();
  const free = await _freeTestCounts().catch(() => ({}));
  res.json({
    success: true,
    data: batches.map(b => ({
      name: b.name,
      icon: b.icon || '📚',
      cover_image: b.cover_image || '',
      kind: require('../utils/courseKind').kindOf(b),
      board: b.board || '',
      medium: b.medium || '',
      standard: b.standard || '',
      subjects: (b.subjects || []).map(s => s.name),
      free_tests: free[b.name] || 0,
      engine_key: require('../utils/engineCourses').keyOf(b.name) || undefined,
      engine_group: require('../utils/engineCourses').groupOfName(b.name),
    })),
  });
});

// POST /api/guest/session { batch, name?, src?, ref? }
// New guest, or (with a guest token) the same guest choosing another batch /
// giving their name. Returns a fresh token for that batch.
exports.createSession = asyncHandler(async (req, res) => {
  let lead = req.user?.guest ? await GuestLead.findOne({ gid: _gidOf(req) }) : null;
  // App installed from the website ("continue in the app"): the Play referrer
  // carries the visitor's id, so the same lead (and their tests) continues.
  // (Also after the free account exists: the website keeps the visitor; the app asks for the code + PIN.)
  const resumeGid = String(req.body?.resume_gid || '').trim().toUpperCase();
  if (!lead && /^[0-9A-F]{10}$/.test(resumeGid)) {
    lead = await GuestLead.findOne({ gid: resumeGid });
    if (!lead) throw new AppError('Guest session not found', 404);
    // continued in the app (Play referrer) — not the child's own link opened in a browser; an older app sends no
    // flag, its Android WebView says "; wv)"
    if (req.body?.app === true || /;\s*wv\)/.test(String(req.get('user-agent') || ''))) BOT.notify(resumeGid, 'sync', {}, { sync: { app: true } });
  }

  // an old engine-course name (old link / old lead) → the engine course (owner 2026-12-06)
  const batchName = require('../utils/engineCourses').resolveName(_clean(req.body?.batch, 120) || lead?.batch || '');
  const batch = batchName ? await Batch.findOne({ name: batchName, is_active: { $ne: false } }, 'name').lean() : null;
  if (!batch) throw new AppError('Please choose a valid class', 400);

  if (!lead) {
    let src = _clean(req.body?.src, 20);
    // the Free Test button on our own exam pages (&ad=web-<exam>) is not an ad: its own source
    if (src === 'ad' && /^web-/i.test(String(req.body?.ref || ''))) src = 'web';
    lead = new GuestLead({
      gid: _newGid(),
      source: SOURCES.has(src) ? src : '',
      ref: src === 'ad' || src === 'web' ? _clean(req.body?.ref, 40).toLowerCase().replace(/[^a-z0-9-]/g, '') : _clean(req.body?.ref, 40).toUpperCase(),
      link_batch: require('../utils/engineCourses').resolveName(_clean(req.body?.link_batch, 120)) === batch.name ? batch.name : '',
      steps: ['opened'],
      // from a Facebook / Instagram ad link (?src=meta&ad=…&fbclid=…): Meta's click id
      ...(src === 'ad' && req.body?.fbclid ? { fbc: META.fbcOf(req.body.fbclid), ua: String(req.get('user-agent') || '').slice(0, 300) } : {}),
      // from a Google / YouTube ad link (?src=yt&ad=yt-…&gclid=…): Google's click id
      ...(src === 'ad' ? GADS.clickOf(req.body) : {}),
    });
  }
  lead.batch = batch.name;
  const name = _clean(req.body?.name, 40);
  if (name) lead.name = name;
  lead.last_seen_at = new Date();
  await lead.save();
  // the number came first (WhatsApp ad / bot) and the child now typed the name: the free account (code + PIN) —
  // the bot sends it to the parent
  if (name && lead.parent_mobile && !lead.converted_code) {
    const acct = await autoAccount(lead).catch(err => { console.warn('[guest] account', err.message); return null; });
    if (acct && BOT.on()) BOT.notify(lead.gid, 'sync', {}, { sync: await require('./botController').syncOf(lead.gid).catch(() => ({ name: lead.name, acct })) });
  }

  res.status(201).json({
    success: true,
    token: createGuestToken({ gid: lead.gid, name: lead.name, batch: lead.batch }),
    profile: _profile(lead),
    offer: _offerView(lead),
  });
});

// POST /api/guest/event { step } — funnel step reached (each counted once per guest).
exports.recordEvent = asyncHandler(async (req, res) => {
  const step = _clean(req.body?.step, 30);
  if (!EVENT_STEPS.has(step)) throw new AppError('Unknown step', 400);
  await GuestLead.updateOne({ gid: _gidOf(req) }, { $addToSet: { steps: step }, $set: { last_seen_at: new Date() } });
  res.json({ success: true });
});

// POST /api/guest/engine-test { title, score, total } — a visitor's engine test (the phone sends only the first few)
exports.engineTest = asyncHandler(async (req, res) => {
  const total = Math.max(1, Math.min(400, Number(req.body?.total) || 1)), score = Math.max(0, Math.min(total, Number(req.body?.score) || 0));
  await noteGuestAttempt('GUEST-' + _gidOf(req), _clean(req.body?.title, 120) || 'Test', (score / total) * 100, score, total);
  res.json({ success: true });
});

// POST /api/guest/contact { parent_mobile, consent: true }
exports.saveContact = asyncHandler(async (req, res) => {
  const mobile = normalizeMobile(req.body?.parent_mobile);
  if (!mobile) throw new AppError('कृपया योग्य 10 अंकी mobile नंबर द्या', 400);
  if (req.body?.consent !== true) throw new AppError('पालकांची संमती आवश्यक आहे', 400);
  const lead = await _lead(req);
  lead.parent_mobile = mobile;
  lead.consent_at = new Date();
  if (!lead.steps.includes('lead')) lead.steps.push('lead');
  lead.last_seen_at = new Date();
  await lead.save();
  _adLead(lead.gid).catch(err => console.warn('[ad lead] contact', err.message));
  // the free account (code + PIN: free tests only) — shown on the result, sent by the bot inside its free window
  const account = await autoAccount(lead).catch(err => { console.warn('[auto account]', err.message); return null; });
  // owner 2026-12-14: this number + class is a family that already PAID (the child came back on a new phone / as a
  // guest) → the app opens that same account's login instead of the free tests. The PIN of a paid account is
  // never handed out for a typed number: the family types it, or opens it through WhatsApp.
  if (account?.code && (await _paidCodes([account.code])).has(account.code)) { account.paid = true; account.pin = ''; }
  // typed on the website (not WhatsApp): the bot sends nothing; the family waits in Admin › CRM's call list
  BOT.notify(lead.gid, 'form_number', {}, { mobile, sync: { name: lead.name || undefined, acct: account ? { code: account.code, pin: account.pin || undefined } : undefined } });
  res.json({ success: true, profile: _profile(lead), account });
});

// POST /api/guest/device-token { device_token } — app only, for the evening reminder.
exports.saveDeviceToken = asyncHandler(async (req, res) => {
  const token = String(req.body?.device_token || '').trim().slice(0, 400);
  if (!token) throw new AppError('device_token is required', 400);
  await GuestLead.updateOne({ gid: _gidOf(req) }, { $set: { device_token: token } });
  BOT.notify(_gidOf(req), 'sync', {}, { sync: { app: true, pushOn: true } });   // the app can now carry the daily test by push
  res.json({ success: true });
});

// GET /api/guest/rank/:quizId — live rank of this guest on a test.
exports.getRank = asyncHandler(async (req, res) => {
  const quizId = _clean(req.params.quizId, 80);
  if (!quizId) throw new AppError('quizId is required', 400);
  res.json({ success: true, data: await rankOnTest(quizId, req.user.student_code) });
});

// POST /api/guest/offer — after finishing a test: the admin's first-payment offer (Admin › 🎁 सूट settings),
// at most once per the admin's repeat rule (per guest, and per parent mobile). Repeated calls return the same
// offer (active or expired) — never a new one before the rule allows. Nothing when the admin has it off.
exports.claimOffer = asyncHandler(async (req, res) => {
  const lead = await _lead(req);
  if (!OC.mayGive(lead.offer)) return res.json({ success: true, offer: _offerView(lead) });
  const tested = (lead.steps || []).includes('lesson') || await Attempt.exists({ student_code: req.user.student_code });
  if (!tested) throw new AppError('Finish a test first', 400);
  await _giveOffer(lead);
  res.json({ success: true, offer: _offerView(lead) });
});

// POST /api/guest/admin/ad-voice { text, voice: 'manohar'|'aarohi', rate: -40..50 } → audio/mpeg (Ad Studio voice-over)
exports.adminAdVoice = asyncHandler(async (req, res) => {
  let buf;
  try { buf = await require('../utils/adVoice').speak(req.body?.text, req.body?.voice, req.body?.rate); }
  catch (err) { throw new AppError(err.message || 'आवाज बनला नाही', err.status || 502); }
  res.set({ 'Content-Type': 'audio/mpeg', 'Content-Length': buf.length, 'Cache-Control': 'private, max-age=3600' });
  res.send(buf);
});

// GET /api/guest/offer-config — the rule as pages, the app, the team app and the bot show it
exports.offerConfig = asyncHandler(async (_req, res) => {
  res.set('Cache-Control', 'public, max-age=60');
  res.json({ success: true, data: OC.publicView() });
});
// GET / PUT /api/guest/admin/offer-config — Admin › Sync › 🎁 सूट settings ({ stop_all, new_campaign } = the buttons)
exports.adminOfferConfig = asyncHandler(async (_req, res) => {
  const c = await OC.refresh();
  const running = await GuestLead.countDocuments({ $or: [{ 'offer.expires_at': { $gt: new Date(Date.now() - 7 * 864e5) } }, { 'team_offer.expires_at': { $gt: new Date() } }] });
  res.json({ success: true, data: { ...OC.DEFAULTS, ...c, _id: undefined, key: undefined, public: OC.publicView(c), recent_families: running } });
});
exports.adminSaveOfferConfig = asyncHandler(async (req, res) => {
  let c;
  try { c = await OC.save(req.body || {}, req.user?.name || 'Admin'); } catch (err) { throw new AppError(err.message, err.status || 400); }
  res.json({ success: true, data: { ...c, _id: undefined, key: undefined, public: OC.publicView(c) } });
});
// POST /api/guest/admin/stop-offer { gid } — CRM / NKs Team "🛑 सूट थांबवा": this family's running offer (test and
// team, on every lead of the same parent number) stops now. The family can get one again only by the repeat rule.
exports.adminStopOffer = asyncHandler(async (req, res) => {
  const gid = String(req.body?.gid || '').trim().toUpperCase();
  const lead = /^[0-9A-F]{10}$/.test(gid) ? await GuestLead.findOne({ gid }).lean() : null;
  if (!lead) throw new AppError('Lead सापडला नाही', 404);
  const now = new Date();
  const q = lead.parent_mobile ? { $or: [{ gid }, { parent_mobile: lead.parent_mobile }] } : { gid };
  const leads = await GuestLead.find(q).select('gid offer team_offer').lean();
  for (const l of leads) {
    const set = {};
    if (l.offer?.expires_at && !l.offer.stopped_at) set['offer.stopped_at'] = now;
    if (l.team_offer?.expires_at && !l.team_offer.stopped_at) set['team_offer.stopped_at'] = now;
    if (Object.keys(set).length) await GuestLead.updateOne({ gid: l.gid }, { $set: set });
    BOT.notify(l.gid, 'sync', {}, { sync: { srvOffer: { steps: [], name: '' } } });
  }
  res.json({ success: true, data: { families: leads.length, by: req.staff?.name || 'Admin' } });
});

function _offerActive(lead) {
  return !!_offerNow(lead);
}

async function _leadByTokenOrGid(req) {
  const gid = req.user?.guest ? _gidOf(req) : String(req.body?.gid || req.params?.gid || '').trim().toUpperCase();
  if (!/^[0-9A-F]{10}$/.test(gid)) throw new AppError('Link अपूर्ण आहे', 404);
  const lead = await GuestLead.findOne({ gid });
  if (!lead) throw new AppError('Link अपूर्ण आहे', 404);
  return lead;
}

// GET /api/guest/public/:gid — the parent's pay page (opened from the child's
// WhatsApp message, on the parent's phone, so no token): child's first name,
// latest result, the offer and the prices. Nothing else about the child.
const _paySeen = new Map();   // gid → last time told (one note per 20 min)
exports.publicSummary = asyncHandler(async (req, res) => {
  const lead = await _leadByTokenOrGid(req);
  // the parent opened the pay page (parent-pay.html asks with ?v=pay): the team calls them first
  if (req.query?.v === 'pay' && lead.gid && Date.now() - (_paySeen.get(lead.gid) || 0) > 20 * 60e3) {
    _paySeen.set(lead.gid, Date.now());
    if (!lead.steps.includes('offer_seen')) GuestLead.updateOne({ gid: lead.gid }, { $addToSet: { steps: 'offer_seen' } }).catch(() => {});
    BOT.notify(lead.gid, 'pay_seen', {});
  }
  const batch = lead.batch ? await Batch.findOne({ name: lead.batch }, 'name ' + require('../utils/plans').PRICE_FIELDS).lean() : null;
  let paid = lead.converted_code ? (await _paidCodes([lead.converted_code])).has(lead.converted_code) : false;
  // owner 2026-12-03: paid with another link / phone or made by the team → the same parent's number finds it
  let code = lead.converted_code || '';
  if (!paid && lead.parent_mobile) {
    // any way the number was saved (+91 / 0 / plain); two paid children on one number → the one in this class
    const same = await User.find({ role: 'student', mobile: { $in: require('../utils/familyGuard').mobVariants(lead.parent_mobile) }, status: { $ne: 'blocked' } }).select('student_code assigned_batches').lean();
    const paidSet = await _paidCodes(same.map(u => u.student_code));
    let hits = same.filter(u => paidSet.has(u.student_code));
    if (hits.length > 1 && lead.batch) hits = hits.filter(u => (u.assigned_batches || []).includes(lead.batch));
    if (hits.length === 1) { paid = true; code = hits[0].student_code; }
  }
  const students = await _studentCount();
  res.json({
    success: true,
    data: {
      name: lead.name,
      batch: lead.batch,
      tests: lead.tests,
      best_pct: lead.best_pct,
      last_test: lead.last_test,
      parent_mobile_known: !!lead.parent_mobile,
      converted: !!lead.converted_code,
      auto_account: !!lead.auto_pin,   // made with the parent's number: its PIN came on the result / WhatsApp
      // The code is useless without the PIN the parent chose; the app needs it
      // to log in once the payment (done in the browser) is through.
      student_code: code,
      paid,
      offer: _offerView(lead),
      prices: require('../utils/plans').pricesOf(batch),
      // 🎯 the Test Series in parents' words (utils/seriesInfo.js — the same lines the bot and the app show)
      series: await require('../utils/seriesInfo').seriesInfo(lead.batch).then(s => (s ? { name: s.name, kind: s.kind, lines: s.lines } : null)).catch(() => null),
      // Real social proof for the pay page: registered students, rounded down.
      students_count: students,
    },
  });
});

let _countCache = { at: 0, n: 0 };
async function _studentCount() {
  if (Date.now() - _countCache.at < 10 * 60 * 1000) return _countCache.n;
  const n = await User.countDocuments({ role: 'student' }).catch(() => 0);
  _countCache = { at: Date.now(), n: n >= 10 ? Math.floor(n / 10) * 10 : n };
  return _countCache.n;
}

// The student account for a free visitor: free tier (free tests and chapters only) until a payment clears.
// Used by the pay page's checkout and, with a random PIN, as soon as the parent's number arrives (autoAccount).
// Moves the visitor's tests into it and keeps the Refer & Earn links.
async function _makeAccount(lead, name, mobile, pin) {
  const batch = await Batch.findOne({ name: lead.batch, is_active: { $ne: false } }, 'name').lean();
  if (!batch) throw new AppError('हा class आता उपलब्ध नाही', 400);

  let teacherCode = '';
  if ((lead.source === 'teacher' || lead.source === 'shop') && lead.ref) {
    const t = await User.findOne({ role: 'teacher', teacher_code: lead.ref }).select('teacher_code partner_type mobile').lean();
    // a shop's own number never counts for the shop
    if (t && !(t.partner_type === 'shop' && t.mobile === mobile)) teacherCode = t.teacher_code;
  }
  // Came from a student's own share link (?free=1&ref=CODE): that student's
  // Refer & Earn friend — same rule as registration (not the same mobile).
  let friendCode = '', friendGid = '';
  if (lead.source === 'student' && lead.ref) {
    const f = await User.findOne({ role: 'student', student_code: lead.ref }).select('student_code mobile').lean();
    if (f && f.mobile !== mobile) friendCode = f.student_code;
  }
  // a friend's result link (?quiz=…&ref=<the sharer's gid>): the sharer's Refer & Earn — now if they
  // already have an account, else when they get one (the same number never counts)
  if (lead.source === 'friend' && /^[0-9A-F]{10}$/.test(lead.ref) && lead.ref !== lead.gid) {
    const r = await GuestLead.findOne({ gid: lead.ref }, 'converted_code parent_mobile').lean();
    const f = r?.converted_code ? await User.findOne({ role: 'student', student_code: r.converted_code }).select('student_code mobile').lean() : null;
    if (f) { if (f.mobile !== mobile) friendCode = f.student_code; }
    else if (r && r.parent_mobile !== mobile) friendGid = lead.ref;
  }

  const prefix = name.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3) || 'STU';
  let code, tries = 0;
  // 3 digits first; many free accounts share a prefix (STU for a Marathi name), so then 5 digits
  do {
    code = prefix + (tries < 10 ? String(Math.floor(100 + Math.random() * 900)) : String(Math.floor(10000 + Math.random() * 90000)));
    tries++;
  } while (tries < 30 && await User.exists({ student_code: code }));

  const student = await User.create({
    user_id: `student-${randomUUID()}`,
    name,
    role: 'student',
    student_code: code,
    mobile,
    status: 'active',
    free_tier: true,
    assigned_batches: [batch.name],
    approved_at: new Date(),
    approved_by: 'auto',
    request_source: 'self',
    referred_by_teacher: teacherCode,
    referred_by_student: friendCode,
    referred_by_gid: friendGid,
    pin_hash: User.hashPin(pin),
  });
  if (teacherCode) await User.updateOne({ role: 'teacher', teacher_code: teacherCode }, { $addToSet: { assigned_students: code } });

  // Everything done as a guest now belongs to the account.
  await Attempt.updateMany({ student_code: `GUEST-${lead.gid}` }, { $set: { student_code: code, student_name: name } });
  lead.converted_code = code;
  lead.converted_at = new Date();
  // friends who came from this visitor's share link before this account existed
  await User.updateMany({ role: 'student', referred_by_gid: lead.gid, referred_by_student: '', mobile: { $ne: mobile } }, { $set: { referred_by_student: code } });
  if (!lead.parent_mobile) lead.parent_mobile = mobile;
  return student;
}

// A random PIN that is not an easy one (1234, 1111, 1212…)
function _randomPin() {
  for (let i = 0; i < 50; i++) { const p = String(Math.floor(1000 + Math.random() * 9000)); if (!isWeakPin(p)) return p; }
  return '4825';
}

// The free account as soon as the parent's number comes (owner's choice 2026-11-08): a code and a random PIN,
// free tests only — the full course only through the pay page. The same child already registered on this number
// (same name) keeps that account (its PIN stays the parent's own). Returns { code, pin } (pin '' = their own PIN).
// One account per child: the same number already has a free account for this class (another visit — WhatsApp, the
// website, the app — or one made before the name came, "Student") → that one is used again, with its PIN. A different
// name in the same class (a sibling) or another class gets its own account. Calls for the same number wait for each
// other, so two at once never make two accounts.
const _acctLocks = new Map();
const _nm = v => String(v || '').toLowerCase().replace(/[^a-zऀ-ॿ]/g, '');
// opts.pin: the parent's own PIN (the pay page) instead of a random one; opts.name: the name typed there
async function autoAccount(lead, opts = {}) {
  if (!lead.parent_mobile || !lead.batch) return null;
  if (lead.converted_code) return { code: lead.converted_code, pin: lead.auto_pin || '' };
  const key = lead.parent_mobile;
  const prev = _acctLocks.get(key) || Promise.resolve();
  const run = prev.catch(() => {}).then(() => _autoAccount(lead, opts));
  const tail = run.catch(() => {});
  _acctLocks.set(key, tail);
  tail.then(() => { if (_acctLocks.get(key) === tail) _acctLocks.delete(key); });
  return run;
}
async function _autoAccount(lead, opts = {}) {
  // another call for this family may have finished while this one waited
  const fresh = await GuestLead.findOne({ gid: lead.gid }, 'converted_code auto_pin').lean();
  if (fresh?.converted_code) { lead.converted_code = fresh.converted_code; lead.auto_pin = fresh.auto_pin || lead.auto_pin; return { code: fresh.converted_code, pin: fresh.auto_pin || '' }; }
  const name = _clean(opts.name || lead.name, 40) || 'Student';
  const same = await User.find({ role: 'student', mobile: { $in: require('../utils/familyGuard').mobVariants(lead.parent_mobile) }, demo_of_teacher: { $in: [null, ''] } }).select('name student_code assigned_batches approved_by').sort({ created_at: -1 }).lean();
  const want = _nm(opts.name || lead.name);
  const unnamed = s => !_nm(s.name) || _nm(s.name) === 'student';
  const inClass = s => (s.assigned_batches || []).includes(lead.batch);
  const dupe = (want && same.find(s => _nm(s.name) === want))                       // the same child by name
    || (!want && same.find(inClass))                                                 // no name yet: this class's account
    || same.find(s => inClass(s) && unnamed(s))                                      // made before the name came
    || same.find(inClass);                                                           // 📱 one number + one class = one account (owner 2026-11-30)
  if (dupe) {
    // its PIN: the one sent to this family before (from the visit that made it)
    const other = await GuestLead.findOne({ converted_code: dupe.student_code, auto_pin: { $nin: [null, ''] } }, 'auto_pin').lean();
    lead.converted_code = dupe.student_code; lead.converted_at = new Date();
    if (other?.auto_pin) lead.auto_pin = other.auto_pin;
    if (want && unnamed(dupe)) {
      await User.updateOne({ role: 'student', student_code: dupe.student_code }, { $set: { name } });
      await Attempt.updateMany({ student_code: dupe.student_code }, { $set: { student_name: name } });
    }
    await Attempt.updateMany({ student_code: `GUEST-${lead.gid}` }, { $set: { student_code: dupe.student_code, student_name: want && unnamed(dupe) ? name : dupe.name } });
    await lead.save();
    return { code: dupe.student_code, pin: lead.auto_pin || '', reused: true };
  }
  const own = /^\d{4}$/.test(opts.pin || '') ? opts.pin : '';
  const pin = own || _randomPin();
  await _makeAccount(lead, name, lead.parent_mobile, pin);
  if (!own) lead.auto_pin = pin;
  await lead.save();
  return { code: lead.converted_code, pin };
}
exports.autoAccount = autoAccount;

// POST /api/guest/admin/lead-pin { gid, fresh? } — Admin › CRM "🔑 Code + PIN": the free account's code and PIN
// (made now if it does not exist yet); fresh = a new PIN (the old one stops working).
exports.adminLeadPin = asyncHandler(async (req, res) => {
  const gid = String(req.body?.gid || '').trim().toUpperCase();
  const lead = /^[0-9A-F]{10}$/.test(gid) ? await GuestLead.findOne({ gid }) : null;
  if (!lead) throw new AppError('Lead सापडला नाही', 404);
  if (!lead.parent_mobile) throw new AppError('या lead चा नंबर नाही', 400);
  let acc = await autoAccount(lead);
  if (!acc) throw new AppError('Class नाही — account बनवता आलं नाही', 400);
  if (req.body?.fresh || !acc.pin) {
    const u = await User.findOne({ role: 'student', student_code: acc.code });
    if (!u) throw new AppError('Account सापडलं नाही', 404);
    const paid = (await _paidCodes([acc.code])).has(acc.code);
    // the account already has the parent's own PIN: the same code goes out with "तुमचा आधीचाच PIN" — a new PIN
    // only on "🔄 नवीन PIN" (one account, one PIN; the parent's login keeps working)
    if (!req.body?.fresh) return res.json({ success: true, data: { code: acc.code, pin: '', own: true, paid, name: u.name } });
    if (req.staff && (paid || require('../utils/contentAccess').hasFullAccess(u))) throw new AppError('Paid विद्यार्थ्याचा PIN फक्त Admin बदलू शकतो (किंवा पालक "📲 WhatsApp ने login")', 403);
    const pin = _randomPin();
    u.pin_hash = User.hashPin(pin); await u.save();
    lead.auto_pin = pin; await lead.save();
    acc = { code: acc.code, pin };
  }
  BOT.notify(lead.gid, 'sync', {}, { sync: { acct: acc } });
  res.json({ success: true, data: { ...acc, name: lead.name || '' } });
});

// POST /api/guest/admin/team-offer { gid, percent: 30|50 } — NKs Team app / Admin: the parent is ready to pay, so the
// team gives 30 % or 50 % off the first payment for 3 hours (owner 2026-11-16). Only when no other offer is running and
// the child has never paid. The pay link (parent-pay.html?g=) and the app's own payment both use it.
exports.adminTeamOffer = asyncHandler(async (req, res) => {
  const gid = String(req.body?.gid || '').trim().toUpperCase();
  const percent = Number(req.body?.percent);
  const cfg = OC.current();
  if (!cfg.team_enabled) throw new AppError('Team सूट सध्या Admin ने बंद ठेवली आहे', 400);
  if (!(cfg.team_percents || []).includes(percent)) throw new AppError(`सूट ${(cfg.team_percents || []).map(x => x + '%').join(' किंवा ')} निवडा`, 400);
  const lead = /^[0-9A-F]{10}$/.test(gid) ? await GuestLead.findOne({ gid }) : null;
  if (!lead) throw new AppError('Lead सापडला नाही', 404);
  if (!lead.batch) throw new AppError('या family चा class नाही — आधी class ठरवा', 400);
  const running = _offerNow(lead);
  if (running) throw new AppError(`आधीच ${running.percent}% सूट चालू आहे (${new Date(running.ends).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', day: 'numeric', month: 'short' })} पर्यंत)`, 400);
  const codes = [lead.converted_code].filter(Boolean);
  if (lead.parent_mobile) for (const l of await GuestLead.find({ parent_mobile: lead.parent_mobile, converted_code: { $ne: '' } }).select('converted_code').lean()) codes.push(l.converted_code);
  if (codes.length && await StudentSubscription.exists({ student_code: { $in: [...new Set(codes)] }, payment_verified: true, is_trial: false })) {
    throw new AppError('या family ने आधीच pay केलं आहे — सूट फक्त पहिल्या payment वर', 400);
  }
  const now = new Date();
  lead.team_offer = { percent, issued_at: now, expires_at: new Date(now.getTime() + cfg.team_hours * 3600 * 1000), by: req.staff?.name || 'Admin', count: (lead.team_offer?.count || 0) + 1, stopped_at: null };
  await lead.save();
  BOT.notify(lead.gid, 'sync', {}, { sync: { teamOffer: { pct: percent, end: lead.team_offer.expires_at.toISOString(), by: lead.team_offer.by } } });
  res.json({ success: true, data: { gid: lead.gid, percent, hours: cfg.team_hours, expires_at: lead.team_offer.expires_at, pay_url: `https://nkseduorbit.in/parent-pay.html?g=${lead.gid}` } });
});

// POST /api/guest/admin/lead-paid { gid, period: 'monthly'|'yearly', amount? } — Admin › CRM "✅ Paid (हाताने)":
// the parent paid outside our pay page (Razorpay payment link / UPI / cash). The free account (made now if missing)
// gets the full course for the period, the payment is recorded (Admin's "Pay केलं" counts it, the offer stops) and
// the bot hears "paid" (CRM ✅ Paid, the 🎉 message with the code + PIN).
exports.adminLeadPaid = asyncHandler(async (req, res) => {
  const gid = String(req.body?.gid || '').trim().toUpperCase();
  const period = require('../utils/plans').isPeriod(req.body?.period) ? req.body.period : 'monthly';
  const amount = Math.max(0, Math.round(Number(req.body?.amount) || 0));
  const lead = /^[0-9A-F]{10}$/.test(gid) ? await GuestLead.findOne({ gid }) : null;
  if (!lead) throw new AppError('Lead सापडला नाही', 404);
  if (!lead.batch) throw new AppError('या family चा class नाही — आधी class ठरवा', 400);
  if (!lead.parent_mobile) throw new AppError('या family चा नंबर नाही', 400);
  const acct = await autoAccount(lead);
  if (!acct) throw new AppError('Account बनवता आलं नाही', 400);
  const student = await User.findOne({ role: 'student', student_code: acct.code });
  if (!student) throw new AppError('Account सापडलं नाही', 404);
  const base = student.expiry_date && student.expiry_date > new Date() && student.free_tier !== true ? student.expiry_date : new Date();
  const expiry = StudentSubscription.computeExpiry(period, base, 1, lead.batch);
  const id = 'manual_' + Date.now();
  await StudentSubscription.create({
    student_user_id: student.user_id, student_code: student.student_code, batch: lead.batch, period, amount, currency: 'INR',
    razorpay_order_id: id, razorpay_payment_id: id, status: 'active', payment_verified: true, is_trial: false,
    start_date: new Date(), end_date: expiry, discount_source: 'manual',
  });
  await require('./paymentController').activateStudentForBatch(student, lead.batch, expiry);   // + the bot's "paid"
  BOT.notify(lead.gid, 'sync', {}, { sync: { paid: true } });
  res.json({ success: true, data: { code: acct.code, pin: lead.auto_pin || acct.pin || '', expiry, name: lead.name || student.name } });
});

// POST /api/guest/admin/app-students-backfill — once: free students who registered in the app themselves (Play
// Store, not through the website / WhatsApp) and gave a parent's number → families in the CRM ("📲 App · free"),
// linked to their account. Nobody gets a message. Paid students and those already in the CRM are left alone.
// the family (GuestLead) for a free student who registered in the app themselves — once; also told to the bot's CRM
async function _leadForAppStudent(u) {
  const mobile = normalizeMobile(u.mobile);
  if (!mobile) return null;
  const lead = await GuestLead.create({
    gid: _newGid(), name: u.name || '', batch: (u.assigned_batches || [])[0] || '', source: 'app', ref: '',
    parent_mobile: mobile, consent_at: u.created_at || new Date(), steps: ['opened', 'lead'],
    converted_code: u.student_code, converted_at: u.created_at || new Date(),
  });
  BOT.notify(lead.gid, 'form_number', {}, { mobile, sync: await require('./botController').syncOf(lead.gid).catch(() => ({ name: lead.name })) });
  return lead;
}
// 🎯 one ad for every exam course (owner 2026-12-15, Ads studio 'सगळे MAHATET courses'): an adult registers in the app
// from the ad, so there is no guest visit — the registration itself is the ad's row (opened + lead = registered), the
// course chosen splits it (by_ad_course) and a later payment counts through converted_code. No bot message.
exports.leadForAdRegistration = async (u, ad) => {
  const ref = String(ad || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 40);
  if (!ref || !u?.student_code) return null;
  return GuestLead.create({
    gid: _newGid(), name: u.name || '', batch: (u.assigned_batches || [])[0] || '', source: 'ad', ref,
    parent_mobile: normalizeMobile(u.mobile) || '', consent_at: new Date(), steps: ['opened', 'lead'],
    converted_code: u.student_code, converted_at: new Date(),
  });
};
exports.adminAppStudentsBackfill = asyncHandler(async (_req, res) => {
  const users = await User.find({ role: 'student', free_tier: true, mobile: { $ne: '' } }, 'student_code name mobile assigned_batches created_at expiry_date role free_tier').lean();
  const linked = new Set((await GuestLead.find({ converted_code: { $in: users.map(u => u.student_code) } }, 'converted_code').lean()).map(l => l.converted_code));
  let added = 0;
  for (const u of users) {
    if (linked.has(u.student_code)) continue;
    const mobile = normalizeMobile(u.mobile);
    if (!mobile) continue;
    const lead = await GuestLead.create({
      gid: _newGid(), name: u.name || '', batch: (u.assigned_batches || [])[0] || '', source: 'app', ref: '',
      parent_mobile: mobile, consent_at: u.created_at || new Date(), steps: ['opened', 'lead'],
      converted_code: u.student_code, converted_at: u.created_at || new Date(),
    });
    BOT.notify(lead.gid, 'form_number', { backfill: true }, { mobile, sync: await require('./botController').syncOf(lead.gid).catch(() => ({ name: lead.name })) });
    added++;
  }
  res.json({ success: true, data: { added, seen: users.length } });
});

// GET /api/guest/admin/mt-list — Admin › CRM "🏆 महा-Test": the families registered for the coming महा-Tests (the
// next 8 days), with the parent's number — the bot may not write to them first (no free window), so the team sends
// the reminder from its own WhatsApp / SMS. Students with full access are left out (the app reminds them).
exports.adminMtList = asyncHandler(async (_req, res) => {
  const WeeklyEvent = require('../models/WeeklyEvent'), WeeklyEntry = require('../models/WeeklyEntry');
  const now = new Date();
  const events = await WeeklyEvent.find({ kind: { $ne: 'daily' }, is_trial: { $ne: true }, status: { $ne: 'skipped' }, ends_at: { $gt: now }, starts_at: { $lt: new Date(now.getTime() + 8 * 864e5) } })
    .sort({ starts_at: 1 }).select('_id batch title starts_at ends_at').lean();
  const out = [];
  for (const ev of events) {
    const entries = await WeeklyEntry.find({ event_id: String(ev._id) }, 'student_code name submitted_at team_reminders registered_at').lean();
    const guestGids = entries.map(e => /^GUEST-/.test(e.student_code) ? e.student_code.slice(6) : null).filter(Boolean);
    const codes = entries.map(e => e.student_code).filter(c => !/^GUEST-/.test(c));
    const leads = await GuestLead.find({ $or: [{ gid: { $in: guestGids } }, { converted_code: { $in: codes } }] }, 'gid name batch parent_mobile converted_code').lean();
    const users = codes.length ? await User.find({ role: 'student', student_code: { $in: codes } }, 'role student_code free_tier expiry_date').lean() : [];
    const full = new Set(users.filter(u => require('../utils/contentAccess').hasFullAccess(u)).map(u => u.student_code));
    const rows = [];
    for (const e of entries) {
      const lead = /^GUEST-/.test(e.student_code) ? leads.find(l => l.gid === e.student_code.slice(6)) : leads.find(l => l.converted_code === e.student_code);
      if (!lead || !lead.parent_mobile || full.has(e.student_code)) continue;
      rows.push({ gid: lead.gid, name: lead.name || e.name || '', cls: lead.batch || ev.batch, mobile: lead.parent_mobile, student_code: e.student_code,
        submitted: !!e.submitted_at, reminders: (e.team_reminders || []).map(d => new Date(d).getTime()), registered_at: e.registered_at });
    }
    out.push({ event_id: String(ev._id), batch: ev.batch, title: ev.title || 'महा-Test', starts_at: ev.starts_at, ends_at: ev.ends_at, registered: entries.length, rows });
  }
  res.json({ success: true, data: out });
});

// POST /api/guest/admin/mt-reminded { event_id, student_code } — the team opened WhatsApp / SMS with the reminder
exports.adminMtReminded = asyncHandler(async (req, res) => {
  const WeeklyEntry = require('../models/WeeklyEntry');
  const event_id = String(req.body?.event_id || ''), student_code = String(req.body?.student_code || '').slice(0, 40);
  if (!/^[0-9a-f]{24}$/.test(event_id) || !student_code) throw new AppError('event / code?', 400);
  const r = await WeeklyEntry.updateOne({ event_id, student_code }, { $push: { team_reminders: new Date() } });
  res.json({ success: true, data: { updated: r.modifiedCount || 0 } });
});

// POST /api/guest/admin/leads-add { rows: [{ mobile, name?, batch?, place?, note? }], label?, consent: true, source: 'manual'|'import' }
// Admin › CRM "➕ नवीन पालक" (one row) and "📤 Import" (up to 500): each number becomes a lead in the CRM (no message
// is sent to anyone). A number already known is never made twice: only what it lacks (name, class, place) is filled.
exports.adminLeadsAdd = asyncHandler(async (req, res) => {
  if (req.body?.consent !== true) throw new AppError('पालकांच्या परवानगीची खूण हवी', 400);
  const rows = Array.isArray(req.body?.rows) ? req.body.rows.slice(0, 500) : [];
  if (!rows.length) throw new AppError('एकही नंबर नाही', 400);
  const source = req.body?.source === 'import' ? 'import' : 'manual';
  if (req.staff && (source === 'import' || rows.length > 5)) throw new AppError('Import फक्त Admin करू शकतो', 403);
  const label = _clean(req.body?.label, 60);
  const batches = await Batch.find({ is_active: { $ne: false } }, 'name').lean();
  const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9\u0900-\u097f]/g, '');
  // the class as typed → a real class ("8th" → "8th NMMS EXAM 26-27 BATCH"); '' when nothing fits
  const classOf = typed => {
    const t = norm(typed); if (!t) return '';
    return (batches.find(b => norm(b.name) === t) || batches.find(b => norm(b.name).startsWith(t)) || batches.find(b => norm(b.name).includes(t)) || {}).name || '';
  };
  const out = { added: 0, updated: 0, same: 0, bad: [], gids: [] };
  const seen = new Set();
  for (const [i, r] of rows.entries()) {
    const mobile = normalizeMobile(r?.mobile);
    if (!mobile) { out.bad.push({ row: i + 1, mobile: String(r?.mobile || '').slice(0, 20), why: 'नंबर चुकीचा' }); continue; }
    if (seen.has(mobile)) { out.same++; continue; }
    seen.add(mobile);
    const name = _clean(r?.name, 40), batch = classOf(r?.batch), place = _clean(r?.place, 80), note = _clean(r?.note, 200);
    let lead = await GuestLead.findOne({ parent_mobile: mobile }).sort({ created_at: -1 });
    if (lead) {
      let changed = false;
      if (name && !lead.name) { lead.name = name; changed = true; }
      if (batch && !lead.batch) { lead.batch = batch; changed = true; }
      if (place && !lead.place) { lead.place = place; changed = true; }
      if (changed) { await lead.save(); out.updated++; } else out.same++;
    } else {
      lead = await GuestLead.create({ gid: _newGid(), source, ref: label.toLowerCase().replace(/[^a-z0-9\u0900-\u097f-]+/g, '-').slice(0, 40), name, batch, place,
        parent_mobile: mobile, consent_at: new Date(), steps: ['lead'] });
      out.added++;
    }
    out.gids.push(lead.gid);
    BOT.notify(lead.gid, 'form_number', { [source]: true, label, note, place, by: req.staff?.name || '' }, { mobile, sync: { name: lead.name || undefined, cls: lead.batch || undefined } });
    if (out.gids.length % 10 === 0) await new Promise(r2 => setTimeout(r2, 300));   // the Worker makes one lead at a time
  }
  res.json({ success: true, data: out });
});

// POST /api/guest/admin/bot-backfill — Admin › CRM "🔄 जुने leads आणा": every visitor with a parent's number goes
// to the bot's CRM once (the CRM started later than the website). No message is sent to anyone.
exports.adminBotBackfill = asyncHandler(async (_req, res) => {
  if (!BOT.on()) throw new AppError('Bot जोडलेला नाही', 400);
  const leads = await GuestLead.find({ parent_mobile: { $nin: ['', null] } }, 'gid parent_mobile name').sort({ created_at: -1 }).limit(1000).lean();
  let n = 0;
  for (const l of leads) {
    BOT.notify(l.gid, 'form_number', { backfill: true }, { mobile: l.parent_mobile, sync: { name: l.name || undefined } });
    n++;
    if (n % 10 === 0) await new Promise(r => setTimeout(r, 400));   // gently: the Worker makes one lead at a time
  }
  res.json({ success: true, data: { sent: n } });
});

// POST /api/guest/checkout { gid?, name, parent_mobile, pin, period }
// Creates the student account (free tier until the payment clears), moves the
// guest's tests into it, and opens a Razorpay order. The first-payment offer
// (50 %, while its 24 hours last) applies to a monthly plan only. Payment is
// then verified by the existing /payment/verify(-public) endpoints.
exports.checkout = asyncHandler(async (req, res) => {
  const lead = await _leadByTokenOrGid(req);
  const period = String(req.body?.period || '').trim();
  if (!require('../utils/plans').isPeriod(period)) throw new AppError('Plan निवडा', 400);
  const pin = String(req.body?.pin || '').trim();
  if (!lead.converted_code && !/^\d{4}$/.test(pin)) throw new AppError('PIN 4 अंकी असावा', 400);

  let student, reused = false;
  if (lead.converted_code) {
    // The account already exists (made with the parent's number, or a second try): it is paid for without its PIN.
    // Paying only ever opens the course for this child, and the page never shows the PIN (owner, 2026-11-08).
    student = await User.findOne({ role: 'student', student_code: lead.converted_code });
    if (!student) throw new AppError('Account सापडलं नाही — आमच्याशी संपर्क करा', 404);
  } else {
    const name = _clean(req.body?.name || lead.name, 40);
    if (!name) throw new AppError('विद्यार्थ्याचं नाव लिहा', 400);
    if (isWeakPin(pin)) throw new AppError('PIN सोपा आहे — 1234, 1111 असा नको', 400);
    const mobile = normalizeMobile(req.body?.parent_mobile || lead.parent_mobile);
    if (!mobile) throw new AppError('पालकांचा योग्य 10 अंकी mobile नंबर द्या', 400);
    if (!lead.parent_mobile) lead.parent_mobile = mobile;
    if (!lead.name) lead.name = name;
    // the same child already has an account on this number → pay for that one (one child, one code)
    const acc = await autoAccount(lead, { name, pin });
    student = acc && await User.findOne({ role: 'student', student_code: acc.code });
    if (!student) throw new AppError('Account बनवता आलं नाही — पुन्हा प्रयत्न करा', 500);
    reused = !!acc.reused;
  }

  // the same child's older account (maybe another class): the class paid for is this family's
  const batchDoc = await Batch.findOne({ name: (reused && lead.batch) || student.assigned_batches[0] || lead.batch });
  if (!batchDoc) throw new AppError('Batch not found', 404);
  const price = require('../utils/plans').priceOf(batchDoc, period);
  if (!price || price <= 0) throw new AppError(`या class ची ${require('../utils/plans').planOf(period)?.mr || period} ची किंमत अजून ठरलेली नाही`, 400);

  const priorPaid = await StudentSubscription.exists({ student_user_id: student.user_id, payment_verified: true, is_trial: false });
  // Owner's choice 2026-11-01: the offer is on the first payment, monthly or yearly.
  const useOffer = _offerActive(lead) && !priorPaid;
  const percent = useOffer ? _offerNow(lead).percent : 0;
  const amount = Math.round(price * (1 - percent / 100));

  if (!lead.steps.includes('checkout')) lead.steps.push('checkout');
  BOT.notify(lead.gid, 'pay_seen', { checkout: true });   // pressed Pay: if it does not finish, the team calls first
  lead.last_seen_at = new Date();
  await lead.save();

  // one order at a time (2026-12-04): the same order again within 30 minutes; paid just now → no new order
  const again = await require('./paymentController').sameOrderAgain(student, batchDoc.name, period, amount);
  if (again?.paid) throw new AppError('या class चे पैसे आत्ताच भरले आहेत ✅', 409);
  if (again) return res.status(201).json({ success: true, student_code: student.student_code, name: student.name, order_id: again.order_id, amount: amount * 100, currency: 'INR', key_id: razorpay.getKeyId(), batch: batchDoc.name, period, original_price: price, discount_percent: percent, reused });
  const order = await razorpay.createOrder({
    amount: amount * 100,
    currency: 'INR',
    receipt: `tb_${student.student_code}_${Date.now()}`,
    notes: { student_code: student.student_code, student_user_id: student.user_id, batch: batchDoc.name, period, source: 'guest' },
  });
  await StudentSubscription.create({
    student_user_id: student.user_id,
    student_code: student.student_code,
    batch: batchDoc.name,
    period,
    amount,
    currency: 'INR',
    razorpay_order_id: order.id,
    status: 'created',
    is_trial: false,
    discount_applied_percent: percent,
    discount_source: useOffer ? ({ 2: 'test_offer_2', team: 'team_offer' }[_offerNow(lead).stage] || 'test_offer') : '',
  });

  res.status(201).json({
    success: true,
    student_code: student.student_code,
    name: student.name,
    order_id: order.id,
    amount: order.amount,
    currency: order.currency || 'INR',
    key_id: razorpay.getKeyId(),
    batch: batchDoc.name,
    period,
    original_price: price,
    discount_percent: percent,
    reused,   // this child's account already existed: its own PIN stays
  });
});

// ── Exam countdown ───────────────────────────────────────────────────────────
const ExamDate = require('../models/ExamDate');

// GET /api/guest/exams?batch= — the next real exam for that class (or for all).
exports.nextExam = asyncHandler(async (req, res) => {
  const batch = _clean(req.query.batch, 120);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const exam = await ExamDate.findOne({ date: { $gte: today }, batch: { $in: ['', batch] } }).sort({ date: 1 }).lean();
  res.json({ success: true, data: exam ? { title: exam.title, date: exam.date, batch: exam.batch } : null });
});

exports.adminListExams = asyncHandler(async (_req, res) => {
  res.json({ success: true, data: await ExamDate.find({}).sort({ date: 1 }).lean() });
});

exports.adminAddExam = asyncHandler(async (req, res) => {
  const title = _clean(req.body?.title, 60);
  const date = new Date(req.body?.date);
  if (!title) throw new AppError('परीक्षेचं नाव लिहा', 400);
  if (Number.isNaN(date.getTime())) throw new AppError('तारीख चुकीची आहे', 400);
  const exam = await ExamDate.create({ title, date, batch: _clean(req.body?.batch, 120) });
  res.status(201).json({ success: true, data: exam });
});

exports.adminDeleteExam = asyncHandler(async (req, res) => {
  if (!/^[0-9a-f]{24}$/i.test(String(req.params.id))) throw new AppError('Not found', 404);
  await ExamDate.deleteOne({ _id: req.params.id });
  res.json({ success: true });
});

// ── Admin ────────────────────────────────────────────────────────────────────

const FUNNEL_STEPS = ['opened', 'browsed', 'link_sent', 'engaged', 'tested', 'shared_friend', 'shared_parent', 'lead', 'offer_seen', 'checkout', 'paid'];

async function _paidCodes(codes) {
  if (!codes.length) return new Set();
  const paid = await StudentSubscription.distinct('student_code', { student_code: { $in: codes }, payment_verified: true, is_trial: false });
  return new Set(paid);
}

// GET /api/guest/admin/leads?status=all|unpaid|paid|with_mobile&days=30
exports.adminLeads = asyncHandler(async (req, res) => {
  const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 365);
  const status = String(req.query.status || 'all');
  const filter = { created_at: { $gte: new Date(Date.now() - days * 864e5) } };
  if (status === 'with_mobile') filter.parent_mobile = { $ne: '' };
  const leads = await GuestLead.find(filter).sort({ last_seen_at: -1 }).limit(1000).lean();
  const paid = await _paidCodes(leads.map(l => l.converted_code).filter(Boolean));
  let data = leads.map(l => ({
    gid: l.gid,
    name: l.name,
    batch: l.batch,
    source: l.source,
    ref: l.ref,
    parent_mobile: l.parent_mobile,
    tests: l.tests,
    best_pct: l.best_pct,
    last_test: l.last_test,
    steps: l.steps,
    offer: l.offer?.expires_at ? (o => ({ expires_at: o ? o.ends : l.offer.expires_at, active: !!o, percent: o ? o.percent : 0, stopped: !!l.offer.stopped_at }))(_offerNow(l)) : null,
    student_code: l.converted_code,
    paid: paid.has(l.converted_code),
    created_at: l.created_at,
    last_seen_at: l.last_seen_at,
  }));
  if (status === 'paid') data = data.filter(l => l.paid);
  if (status === 'unpaid') data = data.filter(l => !l.paid);
  // महा-Test: each class's next / last one, and whether this visitor registered / took it (for the admin's WhatsApp)
  try {
    const WK = require('./weeklyController'), WeeklyEntry = require('../models/WeeklyEntry');
    const mt = {};
    for (const b of [...new Set(data.map(l => l.batch).filter(Boolean))]) mt[b] = await WK.mahaTestOf(b);
    const ids = Object.values(mt).flatMap(m => [m.next?.event_id].filter(Boolean));
    const lastIds = (await require('../models/WeeklyEvent').find({ batch: { $in: Object.keys(mt) }, kind: { $ne: 'daily' }, is_trial: { $ne: true }, ends_at: { $lte: new Date() } }).sort({ starts_at: -1 }).limit(30).select('_id batch starts_at').lean());
    const lastOf = {}; for (const e of lastIds) if (!lastOf[e.batch]) lastOf[e.batch] = String(e._id);
    const entries = await WeeklyEntry.find({ event_id: { $in: [...ids, ...Object.values(lastOf)] }, student_code: { $in: data.map(l => `GUEST-${l.gid}`) } }, 'event_id student_code submitted_at score total rank').lean();
    const key = (ev, gid) => `${ev}|GUEST-${gid}`, E = new Map(entries.map(e => [`${e.event_id}|${e.student_code}`, e]));
    for (const l of data) {
      const m = mt[l.batch]; if (!m) continue;
      const n = m.next && E.get(key(m.next.event_id, l.gid)), p = lastOf[l.batch] && E.get(key(lastOf[l.batch], l.gid));
      l.mt = { next: m.next ? { starts_at: m.next.starts_at, duration_minutes: m.next.duration_minutes, question_count: m.next.question_count, registered_count: m.next.registered_count, registered: !!n } : null,
        last: p?.submitted_at ? { score: p.score, total: p.total, rank: p.rank ?? null } : null };
    }
  } catch (err) { console.warn('[leads] maha-test', err.message); }
  res.json({ success: true, count: data.length, data });
});

// GET /api/guest/admin/funnel?days=30 — how many guests reached each step, per source.
exports.adminFunnel = asyncHandler(async (req, res) => {
  const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 365);
  const leads = await GuestLead.find({ created_at: { $gte: new Date(Date.now() - days * 864e5) } }, 'source ref steps converted_code link_batch batch').lean();
  const paid = await _paidCodes(leads.map(l => l.converted_code).filter(Boolean));
  const blank = () => Object.fromEntries(FUNNEL_STEPS.map(s => [s, 0]));
  const total = blank();
  const bySource = {}, byLink = {}, byAd = {}, byAdCourse = {};
  for (const l of leads) {
    const steps = new Set(l.steps || []);
    if (paid.has(l.converted_code)) steps.add('paid');
    const src = l.source || 'direct';
    bySource[src] = bySource[src] || blank();
    if (l.link_batch) byLink[l.link_batch] = byLink[l.link_batch] || blank();
    const ad = src === 'ad' && l.ref ? String(l.ref).toLowerCase() : '';
    if (ad) byAd[ad] = byAd[ad] || blank();
    // one ad for several courses (owner 2026-12-15: one school video): the course the parent picked, per ad
    const crs = ad ? (l.batch || '—') : '';
    if (ad) { byAdCourse[ad] = byAdCourse[ad] || {}; byAdCourse[ad][crs] = byAdCourse[ad][crs] || blank(); }
    for (const s of steps) {
      if (s in total) { total[s]++; bySource[src][s]++; if (l.link_batch) byLink[l.link_batch][s]++; if (ad) { byAd[ad][s]++; byAdCourse[ad][crs][s]++; } }
    }
  }
  // by_link: visitors who came through a per-class link (Admin › Free link › class)
  // by_ad: visitors per Facebook / Instagram ad (Admin › Sync › Ads leaderboard)
  res.json({ success: true, days, steps: FUNNEL_STEPS, total, by_source: bySource, by_link: byLink, by_ad: byAd, by_ad_course: byAdCourse, by_teacher_ad: await _teacherAds(days) });
});

// Teachers / YouTubers who registered from an ad: registered → approved → students they
// brought → students who paid (a commission entry), per ad.
async function _teacherAds(days) {
  const ts = await User.find({ role: 'teacher', signup_ad: { $nin: ['', null] }, created_at: { $gte: new Date(Date.now() - days * 864e5) } }, 'user_id teacher_code signup_ad status').lean();
  if (!ts.length) return {};
  const codes = ts.map(t => t.teacher_code).filter(Boolean);
  const [studs, paid] = await Promise.all([
    User.aggregate([{ $match: { role: 'student', referred_by_teacher: { $in: codes } } }, { $group: { _id: '$referred_by_teacher', n: { $sum: 1 } } }]),
    CommissionEntry.aggregate([{ $match: { type: 'commission', status: 'active', partner_user_id: { $in: ts.map(t => t.user_id) } } }, { $group: { _id: '$partner_user_id', s: { $addToSet: '$student_code' } } }]),
  ]);
  const sBy = new Map(studs.map(r => [r._id, r.n])), pBy = new Map(paid.map(r => [r._id, r.s.length]));
  const out = {};
  for (const t of ts) {
    const r = out[t.signup_ad] = out[t.signup_ad] || { registered: 0, approved: 0, students: 0, paid: 0 };
    r.registered++;
    if (t.status === 'active') r.approved++;
    r.students += sBy.get(t.teacher_code) || 0;
    r.paid += pBy.get(t.user_id) || 0;
  }
  return out;
}

// GET /api/guest/admin/ad-content?batch=… — what a regular class really has, subject by
// subject, for its Facebook / Instagram ads (Admin › Sync › Ads): chapters, notes, exercise
// answers, how many chapters are fully covered, one real chapter (the free one when it has
// content) and one real exercise question + answer for the demo screens.
exports.adminAdContent = asyncHandler(async (req, res) => {
  const name = _clean(req.query.batch, 120);
  const batch = await Batch.findOne({ name }, 'name subjects').lean();
  if (!batch) throw new AppError('Class not found', 404);
  const norm = s => String(s || '').trim().toLowerCase().replace(/\s+/g, '-');
  const [notes, ex] = await Promise.all([
    Note.aggregate([{ $match: { batch: batch.name, status: { $ne: 'archived' } } }, { $group: { _id: { s: '$subject', c: '$chapter' }, n: { $sum: 1 }, title: { $first: '$title' } } }]),
    SLSQuestion.aggregate([{ $match: { batchId: batch.name, status: 'published' } }, { $group: { _id: { s: '$subjectId', c: '$chapterId' }, n: { $sum: 1 } } }]),
  ]);
  const subjects = [];
  for (const s of batch.subjects || []) {
    const chapters = (s.chapters || []).slice().sort((a, b) => (a.order || 0) - (b.order || 0));
    const nOf = c => notes.filter(r => norm(r._id.s) === norm(s.name) && norm(r._id.c) === norm(c.name));
    const eOf = c => ex.filter(r => norm(r._id.s) === norm(s.name) && r._id.c === makeChapterId(batch.name, s.name, c.name));
    const rows = await Promise.all(chapters.map(async c => ({
      name: c.name,
      notes: nOf(c).reduce((t, r) => t + r.n, 0),
      note_title: nOf(c)[0]?.title || '',
      answers: eOf(c).reduce((t, r) => t + r.n, 0),
      free: await isChapterIdFree(makeChapterId(batch.name, s.name, c.name)).catch(() => false),
    })));
    if (!rows.length) continue;
    // the demo chapter: the free one with notes and answers, else any with both, else any with something
    const pick = rows.find(r => r.free && r.notes && r.answers) || rows.find(r => r.notes && r.answers) || rows.find(r => r.notes || r.answers) || null;
    let sample = null;
    if (pick?.answers) {
      const q = await SLSQuestion.findOne({ batchId: batch.name, chapterId: makeChapterId(batch.name, s.name, pick.name), status: 'published' })
        .sort({ exerciseNo: 1, created_at: 1 }).select('exerciseNo questionText answerText').lean();
      if (q) sample = {
        exercise_no: q.exerciseNo || '',
        question: String(q.questionText?.marathi || q.questionText?.english || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160),
        answer: String(q.answerText?.marathi || q.answerText?.english || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 260),
      };
    }
    subjects.push({
      subject: s.name,
      chapters: rows.length,
      notes: rows.reduce((t, r) => t + r.notes, 0),
      answers: rows.reduce((t, r) => t + r.answers, 0),
      chapters_with_notes: rows.filter(r => r.notes).length,
      chapters_with_answers: rows.filter(r => r.answers).length,
      demo_chapter: pick ? { name: pick.name, note_title: pick.note_title, free: pick.free } : null,
      sample,
    });
  }
  // competitive classes: real questions from the class's free tests, and the exam the class is
  // linked to in Admin › Site / Exams (name, benefit, the ad's loss line, the next date)
  const SITE = require('./siteController');
  const [mcqs, sx] = await Promise.all([SITE.sampleMcqs(batch.name, 12).catch(() => []), SITE.examForBatch(batch.name).catch(() => null)]);
  const today = new Date().setHours(0, 0, 0, 0);
  const next = (sx?.dates || []).filter(d => d.date && new Date(d.date).getTime() >= today).sort((a, b) => new Date(a.date) - new Date(b.date))[0] || null;
  const exam = sx ? { slug: sx.slug, name: sx.name, name_en: sx.name_en, group: sx.group, benefit: sx.benefit, ad_loss_mr: sx.ad_loss_mr, ad_loss_en: sx.ad_loss_en,
    next_date: next ? { label: next.label, date: next.date } : null } : null;
  res.json({ success: true, batch: batch.name, subjects, mcqs, exam });
});

// GET /api/guest/admin/meta?days=30 — Meta (Facebook / Instagram) ads: is it connected, the ad
// account, and each ad's spend / impressions / link clicks keyed by the ad's name (= our ad id).
// Read-only. The token stays on the server; ?check=1 only checks the connection.
exports.adminMeta = asyncHandler(async (req, res) => {
  const cfg = META.configured();
  if (!cfg.ok) return res.json({ success: true, connected: false, config: cfg });
  const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 90);
  try {
    if (req.query.fresh === '1') META._resetCache();
    // 📡 just every ad's state right now (one light Meta call, never cached): upload / review / running / why
    if (req.query.status === '1') return res.json({ success: true, connected: true, account_id: String(process.env.META_AD_ACCOUNT_ID || '').replace(/^act_/, ''), ads: await META.adsState(), at: new Date().toISOString() });
    const since = new Date(Date.now() - days * 864e5);
    const [account, ins, leads, paid] = await Promise.all([
      META.account(), req.query.check === '1' ? null : META.insights(days),
      GuestLead.countDocuments({ capi_lead_at: { $gte: since } }), 0,
    ]);
    res.json({ success: true, connected: true, config: { ...cfg, dataset: META.datasetReady() }, account, capi: { leads, paid }, ...(ins || {}) });
  } catch (err) {
    res.json({ success: true, connected: false, config: cfg, error: err.message });
  }
});

// POST /api/guest/admin/meta/upload?kind=video|image&name=… (raw bytes) — the ad's video /
// thumbnail, passed straight on to the Meta ad account (nothing kept on this server).
exports.adminMetaUpload = asyncHandler(async (req, res) => {
  if (!META.configured().ok) throw new AppError('Meta जोडलेलं नाही', 400);
  const buf = req.body;
  if (!Buffer.isBuffer(buf) || buf.length < 1000) throw new AppError('File रिकामी आहे', 400);
  const name = _clean(req.query.name, 60).replace(/[^a-z0-9-]/gi, '') || 'eduorbit-ad';
  try {
    const out = req.query.kind === 'image' ? await META.uploadImage(buf) : await META.uploadVideo(buf, name);
    res.json({ success: true, ...out });
  } catch (err) { throw new AppError(err.message, err.status || 400); }
});

// GET /api/guest/admin/meta/adsets — 🎯 every live ad set: area, ages, who (teachers' interests / job titles)
exports.adminMetaAdsets = asyncHandler(async (_req, res) => {
  if (!META.configured().ok) throw new AppError('Meta जोडलेलं नाही', 400);
  try { res.json({ success: true, data: await META.adsetsTargeting() }); } catch (err) { throw new AppError(err.message, err.status || 400); }
});

// GET /api/guest/admin/meta/videos — 📚 the videos the admin uploaded straight into Meta (Ads Manager › Media library)
exports.adminMetaVideos = asyncHandler(async (_req, res) => {
  if (!META.configured().ok) throw new AppError('Meta जोडलेलं नाही', 400);
  try { res.json({ success: true, data: await META.listVideos() }); } catch (err) { throw new AppError(err.message, err.status || 400); }
});

// POST /api/guest/admin/meta/action { action: 'pause' | 'resume', ad_id } | { action: 'budget', adset_id }
// — the leaderboard's buttons. Budget: +20% at most per press; never pauses the last running ad of an ad set.
exports.adminMetaAction = asyncHandler(async (req, res) => {
  if (!META.configured().ok) throw new AppError('Meta जोडलेलं नाही', 400);
  const b = req.body || {};
  try {
    let out;
    if (b.action === 'pause' || b.action === 'resume') { out = await META.setAdStatus(String(b.ad_id || ''), b.action === 'pause' ? 'PAUSED' : 'ACTIVE'); require('../utils/adsAwake').soon(); }
    else if (b.action === 'budget') out = await META.raiseBudget(String(b.adset_id || ''), 20);
    else if (b.action === 'set_budget') out = await META.setBudget(String(b.adset_id || ''), b.amount, { big: b.big === true });
    else if (b.action === 'retarget') out = await META.retarget(String(b.adset_id || ''), String(b.geo || ''));
    else if (b.action === 'delete_ad') out = await META.deleteObject(String(b.ad_id || ''), 'ad');
    else if (b.action === 'teacher_targeting') out = await META.fixTeacherTargeting(String(b.adset_id || ''));   // 👩‍🏫 Admin › Ads › 🎯
    else if (b.action === 'delete_adset') out = await META.deleteObject(String(b.adset_id || ''), 'adset');
    else if (b.action === 'replace_video') out = await META.replaceVideo({ ad_id: String(b.ad_id || ''), video_id: String(b.video_id || ''), image_hash: String(b.image_hash || ''), message: String(b.message || '').slice(0, 2000), headline: String(b.headline || '').slice(0, 120), cta: b.cta, link: String(b.link || '').slice(0, 500) });
    else throw new AppError('Unknown action', 400);
    res.json({ success: true, ...out });
  } catch (err) { const e = new AppError(err.message, err.status || 400); if (err.code === 'big') e.details = { big: true }; throw e; }
});

// GET /api/guest/admin/google?days=30 — Google Ads (YouTube ads): connected?, the account, and each
// ad's spend / views / clicks keyed by our ad id (yt-…). The tokens stay on the server.
const AdsConfig = require('../models/AdsConfig');
const GST = 0.18;   // Google India: a prepayment includes 18% GST; the rest is ad money
async function _googleMoney() {
  const c = await AdsConfig.findOne({ key: 'main' }, 'google_topups').lean();
  const topups = (c?.google_topups || []).slice().sort((a, b) => a.date.localeCompare(b.date));
  if (!topups.length) return { topups };
  const paid = topups.reduce((t, x) => t + x.amount, 0), since = topups[0].date;
  const spent = await GADS.spendSince(since);
  return { topups, paid, since, spent, est_balance: Math.round((paid / (1 + GST) - spent) * 100) / 100 };
}

exports.adminGoogle = asyncHandler(async (req, res) => {
  const cfg = GADS.configured();
  if (!cfg.ok) return res.json({ success: true, connected: false, config: cfg });
  const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 90);
  try {
    if (req.query.fresh === '1') GADS._resetCache();
    const since = new Date(Date.now() - days * 864e5);
    const [account, ins, leads, money] = await Promise.all([
      GADS.account(), req.query.check === '1' ? null : GADS.insights(days),
      GuestLead.countDocuments({ gads_lead_at: { $gte: since } }),
      _googleMoney().catch(err => ({ error: err.message })),
    ]);
    res.json({ success: true, connected: true, config: cfg, account, leads, money, ...(ins || {}) });
  } catch (err) {
    res.json({ success: true, connected: false, config: cfg, error: err.message });
  }
});

// POST /api/guest/admin/google/topup { amount, date } — money paid into Google Ads (prepay)
// DELETE /api/guest/admin/google/topup/:i — remove a wrong entry
exports.adminGoogleTopup = asyncHandler(async (req, res) => {
  const amount = Math.round(Number(req.body?.amount) * 100) / 100;
  const date = String(req.body?.date || '');
  if (!(amount >= 1 && amount <= 1000000)) throw new AppError('रक्कम ₹1 ते ₹10,00,000 मध्ये हवी', 400);
  const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(new Date(date)) || date > today) throw new AppError('तारीख चुकीची आहे (आजची किंवा मागची हवी)', 400);
  await AdsConfig.updateOne({ key: 'main' }, { $push: { google_topups: { amount, date, at: new Date() } } }, { upsert: true });
  res.json({ success: true });
});
// Admin › Ads › 🎬 माझा video: the saved AI scripts (checked in the browser by adScript.js;
// here only size limits — the text is never run, only parsed as JSON by the admin page)
exports.adminAdScripts = asyncHandler(async (_req, res) => {
  const c = await AdsConfig.findOne({ key: 'main' }, 'video_scripts').lean();
  res.json({ success: true, data: (c?.video_scripts || []).map(v => ({ sid: v.sid, raw: v.raw, at: v.at })) });
});
exports.adminAdScriptSave = asyncHandler(async (req, res) => {
  const raw = String(req.body?.raw || '');
  if (raw.length < 20 || raw.length > 20000) throw new AppError('Script 20 ते 20,000 अक्षरांचा हवा', 400);
  let sid = String(req.body?.sid || '').toLowerCase();
  const c = (await AdsConfig.findOne({ key: 'main' })) || new AdsConfig({ key: 'main' });
  const i = sid ? c.video_scripts.findIndex(v => v.sid === sid) : -1;
  if (i >= 0) { c.video_scripts[i].raw = raw; c.video_scripts[i].at = new Date(); }
  else {
    if (c.video_scripts.length >= 60) throw new AppError('जास्तीत जास्त 60 videos — जुने काढा', 400);
    do { sid = Math.random().toString(36).slice(2, 7); } while (c.video_scripts.some(v => v.sid === sid));
    c.video_scripts.push({ sid, raw, at: new Date() });
  }
  c.markModified('video_scripts');
  await c.save();
  res.json({ success: true, sid });
});
exports.adminAdScriptDelete = asyncHandler(async (req, res) => {
  const sid = String(req.params.sid || '').toLowerCase();
  const r = await AdsConfig.updateOne({ key: 'main' }, { $pull: { video_scripts: { sid } } });
  if (!r.modifiedCount) throw new AppError('Not found', 404);
  res.json({ success: true });
});

exports.adminGoogleTopupDelete = asyncHandler(async (req, res) => {
  const i = parseInt(req.params.i, 10);
  const c = await AdsConfig.findOne({ key: 'main' });
  if (!c || !(i >= 0 && i < c.google_topups.length)) throw new AppError('Not found', 404);
  // the list the admin sees is sorted by date: remove that one
  const sorted = c.google_topups.map((t, k) => ({ t, k })).sort((a, b) => a.t.date.localeCompare(b.t.date));
  c.google_topups.splice(sorted[i].k, 1);
  await c.save();
  res.json({ success: true });
});

// POST /api/guest/admin/google/action { action: 'pause'|'resume', ad } | { action: 'budget', budget }
exports.adminGoogleAction = asyncHandler(async (req, res) => {
  if (!GADS.configured().ok) throw new AppError('Google Ads जोडलेलं नाही', 400);
  const b = req.body || {};
  try {
    let out;
    if (b.action === 'pause' || b.action === 'resume') out = await GADS.setAdStatus(String(b.ad || ''), b.action === 'resume');
    else if (b.action === 'budget') out = await GADS.raiseBudget(String(b.budget || ''));
    else throw new AppError('Unknown action', 400);
    res.json({ success: true, ...out });
  } catch (err) { throw new AppError(err.message, err.status || 400); }
});

// ages for a new ad set: Meta allows 13–65; a pair that makes no sense is ignored
function _ages(min, max) {
  const a = parseInt(min, 10), z = parseInt(max, 10);
  if (!(a >= 13 && z <= 65 && a <= z)) return {};
  return { age_min: a, age_max: z };
}

// POST /api/guest/admin/meta/ad — make the ad (campaign per audience, ad set per class+audience),
// always PAUSED. Re-sending the same ad name does not make a second ad.
exports.adminMetaCreateAd = asyncHandler(async (req, res) => {
  if (!META.configured().ok) throw new AppError('Meta जोडलेलं नाही', 400);
  const b = req.body || {};
  const toWa = b.dest === 'wa';
  // a click-to-WhatsApp ad has its own name (…-wa): the website ad of the same video can run beside it
  const name = (s => toWa && s && !s.endsWith('-wa') ? s + '-wa' : s)(_clean(b.name, 57).toLowerCase().replace(/[^a-z0-9-]/g, ''));
  const adset = _clean(b.adset, 80).toLowerCase().replace(/[^a-z0-9-]/g, '');
  // parents' ads, and (owner 2026-11-26) the teachers' ads — a teacher's number straight into the bot's Teacher Guide
  if (toWa && !(/^parent/.test(String(b.audience || '')) || String(b.audience || '') === 'school')) throw new AppError('WhatsApp ad फक्त पालक / शिक्षकांसाठी', 400);
  const link = String(b.link || '');
  if (!name || !adset) throw new AppError('Ad name missing', 400);
  if (!/^https:\/\/(nkseduorbit\.in|www\.nkseduorbit\.in|teachingboard-frontend\.vercel\.app)\//.test(link)) throw new AppError('Link must be the app link', 400);   // new domain + the old address
  if (!/^\d+$/.test(String(b.video_id || ''))) throw new AppError('Video missing', 400);   // no thumbnail: Meta's own picture of the video
  try {
    const out = await META.createAd({
      name, adset, audience: String(b.audience || ''), daily_budget: Number(b.daily_budget) || 0,
      video_id: String(b.video_id), image_hash: b.image_hash ? String(b.image_hash) : '',
      message: String(b.message || '').slice(0, 2000), headline: String(b.headline || '').slice(0, 120),
      cta: b.cta === 'SIGN_UP' ? 'SIGN_UP' : 'LEARN_MORE', link, dest: toWa ? 'wa' : 'web',
      geo: ['gata', 'marathwada', 'nashik', 'kolhapur'].includes(b.geo) ? b.geo : 'all',
      ..._ages(b.age_min, b.age_max),
    });
    require('../utils/adsAwake').soon();
    res.json({ success: true, ...out });
  } catch (err) { throw new AppError(err.message, err.status || 400); }
});

// Called by attemptController after a guest's test is saved.
// the first-payment offer starts with the family's first test (the same clock the bot uses), once a month
async function _ensureOffer(gid) {
  const lead = await GuestLead.findOne({ gid });
  if (!lead) return;
  await _giveOffer(lead);
}
// a test by a free account (code + PIN, free tier) made from a visitor: count it for that family
async function noteAccountAttempt(studentCode, quizTitle, pct, score, total) {
  const code = String(studentCode || '').trim();
  if (!code || /^GUEST-/.test(code)) return;
  let lead = await GuestLead.findOne({ converted_code: code }, 'gid').sort({ created_at: -1 }).lean();
  const u = await User.findOne({ role: 'student', student_code: code }, 'role free_tier expiry_date name mobile assigned_batches created_at student_code').lean();
  if (!u || require('../utils/contentAccess').hasFullAccess(u)) return;   // paid: not the free part any more
  // a child who registered in the app by themselves (no website / WhatsApp visit): the family now, so the first
  // test starts the same first-payment offer (shown in the app's pay screen) and the team / bot see them
  if (!lead) lead = await _leadForAppStudent(u);
  if (!lead) return;
  return noteGuestAttempt('GUEST-' + lead.gid, quizTitle, pct, score, total);
}
exports.noteAccountAttempt = noteAccountAttempt;

async function noteGuestAttempt(studentCode, quizTitle, pct, score, total) {
  const gid = String(studentCode || '').replace(/^GUEST-/, '');
  if (!gid) return;
  await _ensureOffer(gid).catch(err => console.warn('[guest] offer', err.message));
  await GuestLead.updateOne({ gid }, {
    $inc: { tests: 1 },
    $max: { best_pct: Math.round(pct) },
    $addToSet: { steps: 'tested' },
    $set: { last_test: String(quizTitle || '').slice(0, 120), last_seen_at: new Date() },
  });
  await _adLead(gid);
  // the WhatsApp bot: the child's result goes to the parent (and the first test starts the offer clock)
  if (BOT.on()) {
    const sync = await require('./botController').syncOf(gid).catch(() => null);
    BOT.notify(gid, 'test_done', { score: Math.round(Number(score) || 0), total: Math.round(Number(total) || 0), title: String(quizTitle || '').slice(0, 60), n: sync?.testsDone || undefined }, { sync });
  }
}

// A visitor from a parent / teacher ad became a lead → "Lead" to Meta and Google (once each), on
// whichever comes first: the first free test, or the parent's mobile number (a regular-class visitor
// reads notes and may never take a test). Never for student ads (checked before anything is marked).
async function _adLead(gid) {
  const cand = await GuestLead.findOne({ gid, source: 'ad', fbc: { $ne: '' }, capi_lead_at: null }, 'ref').lean();
  const lead = cand && !META.isStudentAd(cand.ref)
    ? await GuestLead.findOneAndUpdate({ gid, capi_lead_at: null }, { $set: { capi_lead_at: new Date() } }, { new: true }).lean() : null;
  if (lead) {
    META.sendEvent({ name: 'Lead', id: `lead-${gid}`, fbc: lead.fbc, ua: lead.ua })
      .catch(err => console.warn('[meta capi] lead', err.message));
  }
  // the same for a Google / YouTube ad: a "Lead" with Google's click id (once; not for student ads)
  if (GADS.leadReady()) {
    const g = await GuestLead.findOne({ gid, source: 'ad', gads_lead_at: null, $or: [{ gclid: { $ne: '' } }, { gbraid: { $ne: '' } }, { wbraid: { $ne: '' } }] }, 'ref gclid gbraid wbraid').lean();
    if (g && !META.isStudentAd(String(g.ref || '').replace(/^yt-/, ''))) {
      const won = await GuestLead.findOneAndUpdate({ gid, gads_lead_at: null }, { $set: { gads_lead_at: new Date() } }, { new: true }).lean();
      if (won) GADS.sendLead(GADS.clickOf(won)).catch(err => console.warn('[google ads] lead', err.message));
    }
  }
}

// "Purchase" (a payment) is NOT sent to Meta — the admin chose Lead only (2026-11-05). Kept for a
// later decision; nothing calls it.
async function noteAdPurchase(sub) {
  if (!META.datasetReady() || !sub?.student_code || sub.is_trial || !(Number(sub.amount) > 0)) return;   // amount in rupees
  const cand = await GuestLead.findOne({ converted_code: sub.student_code, source: 'ad', fbc: { $ne: '' }, capi_paid_at: null }, 'gid ref').lean();
  if (!cand || META.isStudentAd(cand.ref)) return;
  const lead = await GuestLead.findOneAndUpdate({ gid: cand.gid, capi_paid_at: null }, { $set: { capi_paid_at: new Date() } }, { new: true }).lean();
  if (!lead) return;
  await META.sendEvent({ name: 'Purchase', id: `pay-${sub.razorpay_payment_id || sub._id}`, fbc: lead.fbc, ua: lead.ua, value: Number(sub.amount) });
}

exports.requireGuest = requireGuest;
exports.normalizeMobile = normalizeMobile;
exports.noteGuestAttempt = noteGuestAttempt;
exports.freeTestCounts = _freeTestCounts;
exports.resetFreeTestCounts = () => { _freeCount = null; };   // an engine course was made / cleaned
exports.noteLead = gid => _adLead(gid).catch(err => console.warn('[ad lead] bot', err.message));
exports.noteAdPurchase = (sub) => noteAdPurchase(sub).catch(err => console.warn('[meta capi] purchase', err.message));

exports.offerNow = _offerNow;
exports.TEAM_OFFER_HOURS = 3;   // (old name, kept for callers; the real hours: Admin › 🎁 सूट settings)   // the first-payment offer right now (bot + tests)
