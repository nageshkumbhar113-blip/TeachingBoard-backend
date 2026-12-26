// The WhatsApp bot (Cloudflare Worker) asks Render for a child's facts and asks Render to do things
// (save the parent's number, register a महा-Test, send an app push). Every call carries X-Bot-Key.
// Admin › CRM gets a short-lived token here to call the Worker directly.
const GuestLead = require('../models/GuestLead');
const Batch = require('../models/Batch');
const Attempt = require('../models/Attempt');
const StudentSubscription = require('../models/StudentSubscription');
const WeeklyEvent = require('../models/WeeklyEvent');
const WeeklyEntry = require('../models/WeeklyEntry');
const Quiz = require('../models/Quiz');
const User = require('../models/User');
const asyncHandler = require('../utils/asyncHandler');
const AppError = require('../utils/AppError');
const BOT = require('../utils/waBot');
const { sendToUser, sendToMany } = require('../utils/fcm');

const GID = /^[0-9A-F]{10}$/;
function requireBotKey(req, _res, next) {
  if (!BOT.keyOk(req)) return next(new AppError('Not allowed', 401));
  next();
}

// everything waFlow.js's `sync` event understands about one child
async function syncOf(gid) {
  const g = require('./guestController');
  const lead = await GuestLead.findOne({ gid }).lean();
  if (!lead) return null;
  if (lead.batch) lead.batch = require('../utils/engineCourses').resolveName(lead.batch);   // an old engine-course name
  const code = `GUEST-${gid}`;
  const [batch, free, first, last, batches, totalTests] = await Promise.all([
    lead.batch ? Batch.findOne({ name: lead.batch }, 'name monthly_price yearly_price subjects.name subjects.chapters.name').lean() : null,
    g.freeTestCounts().catch(() => ({})),
    Attempt.findOne({ student_code: lead.converted_code ? { $in: [code, lead.converted_code] } : code }, 'submitted_at').sort({ submitted_at: 1 }).lean(),
    Attempt.findOne({ student_code: lead.converted_code ? { $in: [code, lead.converted_code] } : code }, 'marks_obtained max_marks score total_questions').sort({ submitted_at: -1 }).lean(),
    Batch.find({ is_active: { $ne: false } }, 'name').sort({ name: 1 }).lean(),
    // an engine course: unlimited tests (no count — the series lines say "♾️ Unlimited tests")
    lead.batch && !require('../utils/engineCourses').keyOf(lead.batch) ? Quiz.countDocuments({ batch: lead.batch, status: 'published' }).catch(() => 0) : 0,
  ]);
  const acc = lead.converted_code ? await User.findOne({ role: 'student', student_code: lead.converted_code }, 'role free_tier expiry_date device_id device_token last_login_at').lean() : null;
  // paid = a Razorpay payment, or an account with full access (Admin activated it: not free tier, not expired) —
  // such a child must never get "free test" / offer messages
  const paid = lead.converted_code ? !!((await StudentSubscription.exists({ student_code: lead.converted_code, payment_verified: true, is_trial: false }))
    || (acc && require('../utils/contentAccess').hasFullAccess(acc))) : false;
  // the class's next महा-Test and whether this child is registered
  const now = new Date();
  const next = lead.batch ? await WeeklyEvent.findOne({ batch: lead.batch, kind: { $ne: 'daily' }, is_trial: { $ne: true }, status: { $ne: 'skipped' }, ends_at: { $gt: now } }).sort({ starts_at: 1 }).select('_id starts_at').lean() : null;
  const mtReg = next ? !!(await WeeklyEntry.exists({ event_id: String(next._id), student_code: lead.converted_code || code })) : false;
  return {
    name: lead.name || undefined,
    cls: lead.batch || '',
    freeTotal: free[lead.batch] || 0,
    totalTests: totalTests || 0,
    // a Regular class: free chapters ("धडे") instead of free tests
    kind: batch ? require('../utils/courseKind').kindOf(await Batch.findOne({ name: lead.batch }, 'name standard kind').lean()) : '',
    freeLessons: lead.batch ? (await require('../utils/contentAccess').listFreeChapters().catch(() => [])).filter(f => String(f.batch).trim().toLowerCase() === String(lead.batch).trim().toLowerCase()).length : 0,
    courses: batches.map(b => b.name),
    prices: { monthly: batch?.monthly_price || 0, yearly: batch?.yearly_price || 0 },
    // for the bot's first message: the subjects, and whether the course has previous years' papers
    subjects: (batch?.subjects || []).map(s => s.name),
    prevPapers: (batch?.subjects || []).some(s => /previous|paper|प्रश्नपत्रिका|मागील/i.test(s.name) || (s.chapters || []).some(c => /previous|paper|प्रश्नपत्रिका/i.test(c.name))),
    // 🎯 the Test Series (name parents see + the facts lines) — utils/seriesInfo.js
    series: lead.batch ? await require('../utils/seriesInfo').seriesInfo(lead.batch).then(s => (s ? { name: s.name, kind: s.kind, lines: s.lines, short: s.short, price: s.price } : null)).catch(() => null) : null,
    mtNext: next ? next.starts_at : null,
    mtReg,
    // 📞 the call desk card (NKs Team, 2026-11-26): the plan the family is on, the phone the account is tied to,
    // when the app was last opened, where the family came from
    desk: await (async () => {
      const sub = lead.converted_code ? await StudentSubscription.findOne({ student_code: lead.converted_code, payment_verified: true, is_trial: false }, 'amount period expiry_date created_at').sort({ created_at: -1 }).lean() : null;
      return {
        plan: sub ? { period: sub.period || '', amount: sub.amount || 0, till: sub.expiry_date || acc?.expiry_date || null, at: sub.created_at || null } : null,
        bound: !!acc?.device_id, lastLogin: acc?.last_login_at || null, freeTier: acc ? !!acc.free_tier : null,
        source: lead.source || '', ref: String(lead.ref || '').slice(0, 40), linkBatch: lead.link_batch || '',
      };
    })().catch(() => null),
    paid,
    app: !!(lead.device_token || acc?.device_id || acc?.last_login_at),
    pushOn: !!(lead.device_token || acc?.device_token),
    acct: lead.converted_code ? { code: lead.converted_code, pin: lead.auto_pin || '' } : null,
    testsDone: lead.tests || 0,
    firstTestAt: first?.submitted_at || lead.offer?.issued_at || null,
    offerEnd: lead.offer?.expires_at || null,
    teamOffer: lead.team_offer?.expires_at ? { pct: lead.team_offer.percent, end: new Date(lead.team_offer.expires_at).toISOString(), by: lead.team_offer.by || '' } : null,
    // the offer as the server keeps it (team first, then the test offer's promised steps); [] = none / stopped
    srvOffer: _srvOffer(lead),
    offerCfg: require('../utils/offerConfig').publicView(),
    last: last ? { score: last.max_marks ? last.marks_obtained : last.score, total: last.max_marks || last.total_questions, title: lead.last_test || '' } : null,
  };
}

function _srvOffer(lead) {
  const OC = require('../utils/offerConfig');
  const now = Date.now();
  const team = OC.teamNow(lead, now);
  const o = lead.offer;
  const testOn = o?.expires_at && !o.stopped_at && !(OC.current().stop_all_at && new Date(o.issued_at) < new Date(OC.current().stop_all_at));
  const steps = [
    ...(team ? [{ pct: team.percent, end: team.ends.toISOString(), stage: 'team' }] : []),
    ...(testOn ? OC.testSteps(o).map((s, i) => ({ pct: s.percent, end: s.ends.toISOString(), stage: i + 1 })) : []),
  ];
  return { steps, name: testOn ? o.name || '' : '' };
}

// ── a family that wrote to the bot first ──
const _slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24);
const _adNames = new Map();   // Meta ad id → our ad name (Admin › Ads names every Meta ad with our ad id)
async function _adName(adId) {
  if (!/^\d{5,25}$/.test(String(adId || ''))) return '';
  if (_adNames.has(adId)) return _adNames.get(adId);
  let name = '';
  try { const META = require('../utils/meta'); if (META.configured().ok) name = String((await META.graph(adId, { fields: 'name' }))?.name || ''); } catch (err) { console.warn('[wa bot] ad name', err.message); }
  name = name.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 40);
  _adNames.set(adId, name);
  return name;
}
// the class: our ad's name starts with the class's slug ("8th-nmms-exam-26-27-batc-…"); else a class named in the
// ad's text / the parent's message ("8th NMMS"); else none (the bot asks)
async function _guessBatch(adName, text) {
  const all = await Batch.find({ is_active: { $ne: false } }, 'name').lean();
  if (adName) {
    const hit = all.map(b => ({ b, s: _slug(b.name) })).filter(x => x.s && adName.startsWith(x.s + '-')).sort((a, c) => c.s.length - a.s.length)[0];
    if (hit) return hit.b.name;
  }
  const words = String(text || '').toLowerCase().match(/[a-z0-9ऀ-ॿ]+/g) || [];
  if (!words.length) return '';
  // every word of the class's short form (e.g. "8th" + "nmms") must be in the text; the most specific wins
  const scored = all.map(b => {
    const key = String(b.name).toLowerCase().match(/[a-z0-9ऀ-ॿ]+/g) || [];
    const core = key.filter(w => !/^(exam|batch|\d\d-\d\d|\d{2})$/.test(w)).slice(0, 3);
    return { b, n: core.length && core.every(w => words.includes(w)) ? core.length : 0 };
  }).filter(x => x.n).sort((a, c) => c.n - a.n);
  return scored.length === 1 || (scored[0] && scored[0].n > (scored[1]?.n || 0)) ? scored[0].b.name : '';
}
async function _newLead(gid, b) {
  const g = require('./guestController');
  const mobile = g.normalizeMobile(b.mobile);
  if (!mobile) throw new AppError('mobile?', 400);
  // this number already came from the website (or an earlier chat): the same family
  const known = await GuestLead.findOne({ $or: [{ gid }, { parent_mobile: mobile }] }).sort({ created_at: -1 });
  let lead = known, adGroup = '', ourAd = false;
  // 👩‍🏫 "TEACHER <student code>" — a student's Digital Teacher sent this teacher to the bot (owner 2026-12-03)
  const fromStudent = (String(b.text || '').toUpperCase().match(/^\s*TEACHER\s+([A-Z0-9]{3,12})\b/) || [])[1] || '';
  if (!lead) {
    const ad = String(b.ad_id || '');
    const adName = ad ? await _adName(ad) : '';
    // an ad for several courses (MHT-CET / MAHATET / शालेय): the bot asks which one — never a class guessed from the ad's text
    const ADG = require('../utils/adGroups'), grp = ADG.byAdName(adName) || ADG.byText(b.text);
    adGroup = grp ? grp.key : ''; ourAd = !!adName;
    const batch = grp ? '' : await _guessBatch(adName, [b.text, b.headline, b.ad_body].filter(Boolean).join(' '));
    lead = new GuestLead({
      gid, source: ad ? 'ad' : 'whatsapp',
      // a click-to-WhatsApp ad: our ad's name (+ "-wa"), else Meta's own ad id
      ref: fromStudent ? ('t-stu-' + fromStudent).slice(0, 40) : ad ? (adName ? (adName.endsWith('-wa') ? adName : adName + '-wa') : 'wa-' + ad).slice(0, 40) : '',
      batch, parent_mobile: mobile, consent_at: new Date(), steps: ['opened', 'lead'],
    });
    await lead.save();
  } else if (!lead.parent_mobile) {
    lead.parent_mobile = mobile; lead.consent_at = new Date();
    if (!lead.steps.includes('lead')) lead.steps.push('lead');
    await lead.save();
  }
  // a known number that now writes "TEACHER <code>": that student is linked when the teacher account is made
  if (fromStudent && !/^t-/.test(String(lead.ref || ''))) { lead.ref = ('t-stu-' + fromStudent).slice(0, 40); await lead.save(); }
  // 👩‍🏫 our teacher ads are named "t-…": the bot starts the teacher's flow, not the parent's
  const teacherAd = /^t-/.test(String(lead.ref || ''));
  return { gid: lead.gid, ...(await syncOf(lead.gid)), mobile, ...(teacherAd ? { teacher: true } : {}), ...(adGroup ? { adGroup } : {}), ...(ourAd ? { ourAd: true } : {}) };
}

// POST /api/guest/bot/usage { gids: [...] } — how much each family's child uses the app: the last day seen
// (a test, a login, or the app's own usage day), the tests in the account, minutes in the last 7 days
const usage = asyncHandler(async (req, res) => {
  const gids = (Array.isArray(req.body?.gids) ? req.body.gids : []).map(g => String(g).toUpperCase()).filter(g => GID.test(g)).slice(0, 300);
  if (!gids.length) return res.json({ success: true, data: {} });
  const leads = await GuestLead.find({ gid: { $in: gids } }, 'gid converted_code').lean();
  const codeOf = new Map(leads.map(l => [l.gid, l.converted_code || `GUEST-${l.gid}`]));
  const codes = [...new Set([...codeOf.values()])];
  const UsageDay = require('../models/UsageDay');
  const since7 = new Date(Date.now() + 5.5 * 3600e3 - 7 * 864e5).toISOString().slice(0, 10);
  const [tests, users, days] = await Promise.all([
    Attempt.aggregate([{ $match: { student_code: { $in: codes } } }, { $group: { _id: '$student_code', n: { $sum: 1 }, last: { $max: '$submitted_at' } } }]),
    User.find({ role: 'student', student_code: { $in: codes } }, 'student_code last_login_at free_stats').lean(),
    UsageDay.aggregate([{ $match: { role: 'student', code: { $in: codes } } }, { $group: { _id: '$code', last: { $max: '$date' }, min7: { $sum: { $cond: [{ $gte: ['$date', since7] }, '$minutes', 0] } } } }]),
  ]);
  const T = new Map(tests.map(t => [t._id, t])), U = new Map(users.map(u => [u.student_code, u])), D = new Map(days.map(d => [d._id, d]));
  const M = await require('../utils/monthRecords').stats(codes).catch(() => new Map());   // a paid child's engine tests (day packets)
  const out = {};
  for (const [gid, code] of codeOf) {
    const t = T.get(code), u = U.get(code), d = D.get(code);
    const fs = u?.free_stats;   // a free child's engine tests (only counted on the phone)
    const last = Math.max(t?.last ? new Date(t.last).getTime() : 0, u?.last_login_at ? new Date(u.last_login_at).getTime() : 0, d?.last ? Date.parse(d.last + 'T12:00:00+05:30') : 0, fs?.last ? new Date(fs.last).getTime() : 0);
    const mt = M.get(code);
    out[gid] = { last: Math.max(last || 0, mt?.last ? new Date(mt.last).getTime() : 0) || null, tests: (t?.n || 0) + (fs?.n || 0) + (mt?.tests || 0), min7: d?.min7 || 0 };
  }
  res.json({ success: true, data: out });
});

// GET /api/guest/bot/lead/:gid
const lead = asyncHandler(async (req, res) => {
  const gid = String(req.params.gid || '').toUpperCase();
  if (!GID.test(gid)) throw new AppError('gid?', 400);
  const data = await syncOf(gid);
  if (!data) throw new AppError('Lead not found', 404);
  res.json({ success: true, data });
});

// POST /api/guest/bot/action { gid, action, mobile?, name?, text?, buttons? }
const action = asyncHandler(async (req, res) => {
  const g = require('./guestController');
  const gid = String(req.body?.gid || '').toUpperCase();
  const act = String(req.body?.action || '');
  if (!GID.test(gid)) throw new AppError('gid?', 400);
  // a parent wrote to the bot from a number it does not know (a click-to-WhatsApp ad, or just "hi"): a lead with
  // that number (they wrote first = the consent). Same number already here from the website → that lead.
  if (act === 'new_lead') {
    const data = await _newLead(gid, req.body || {});
    // made later from the bot's job queue (Render was asleep): the bot gets the facts (class, courses…) now
    if (req.body?.queued) BOT.notify(data.gid, 'sync', {}, { sync: data });
    return res.json({ success: true, data });
  }
  if (act === 'teacher_account') {
    // 👩‍🏫 Teacher Guide (owner 2026-11-26): a teacher on WhatsApp → a real teacher account (on until the Admin switches it
    // off) + a demo student for 3 days (utils/teacherDemo.js). The codes go back to the bot as a 'tdemo' event.
    const D = require('../utils/teacherDemo');
    const b = req.body || {};
    try {
      const r = await D.book({ name: b.name, mobile: b.mobile, school: b.school || b.name, course: b.course, ad: b.ad, gid });
      BOT.notify(gid, 'tdemo', { account: r.exists ? { exists: true, tCode: r.teacher_code, sCode: r.student_code || '' }
        : { tCode: r.teacher.code, tPin: r.teacher.pin || '', sCode: r.student.code, sPin: r.student.pin || '', course: r.course, until: r.until } });
    } catch (err) { BOT.notify(gid, 'tdemo', { accountError: err.message || 'Account बनलं नाही' }); }
    return res.json({ success: true });
  }
  if (act === 'team_push') {
    // 🆕 a new family (wa-worker desk.js teamNewPush): a push on every active team member's phone. Late (Render was
    // asleep for hours) → not sent: the 15-minute call is long gone, the home screen shows them anyway
    if (Date.now() - Number(req.body?.at || 0) > 2 * 3600e3) return res.json({ success: true, skipped: 'old' });
    const TeamMember = require('../models/TeamMember');
    const ms = await TeamMember.find({ active: { $ne: false }, device_token: { $nin: [null, ''] } }, 'member_id device_token').lean();
    const tokens = [...new Set(ms.map(m => m.device_token))];
    if (!tokens.length) return res.json({ success: true, data: { sent: 0 } });
    const r = await sendToMany(tokens, String(req.body?.title || '🆕 नवीन पालक').slice(0, 80), String(req.body?.text || '').slice(0, 180),
      { kind: 'team_new', gid: String(req.body?.one || '') }).catch(err => { console.warn('[team push]', err.message); return null; });
    // a phone that uninstalled the app: its token is dead — forget it
    const dead = (r?.responses || []).map((x, i) => (!x.success && /not-registered|invalid-registration/.test(x.error?.code || '')) ? tokens[i] : null).filter(Boolean);
    if (dead.length) await TeamMember.updateMany({ device_token: { $in: dead } }, { $set: { device_token: null } });
    return res.json({ success: true, data: { sent: tokens.length - dead.length } });
  }
  const lead = await GuestLead.findOne({ gid });
  if (!lead) return res.json({ success: true, skipped: 'no lead' });   // nothing to do; don't make the Worker retry

  if (act === 'lead') {
    // the parent wrote to the bot themselves: that is the number (and the consent) — the same as the form
    const mobile = g.normalizeMobile(req.body?.mobile);
    if (mobile && !lead.parent_mobile) { lead.parent_mobile = mobile; lead.consent_at = new Date(); }
    if (!lead.steps.includes('lead')) lead.steps.push('lead');
    await lead.save();
    g.noteLead(gid);
    return res.json({ success: true });
  }
  if (act === 'name') {
    const name = String(req.body?.name || '').trim().slice(0, 30);
    if (name && !lead.name) { lead.name = name; await lead.save(); }
    // name + number from WhatsApp: the free account (code + PIN, free tests only) as on the website
    if (lead.parent_mobile && lead.batch && !lead.converted_code) {
      const acct = await g.autoAccount(lead).catch(err => { console.warn('[wa bot] account', err.message); return null; });
      if (acct) BOT.notify(gid, 'sync', {}, { sync: await syncOf(gid) });
    }
    return res.json({ success: true });
  }
  if (act === 'batch') {
    // the parent chose the class on WhatsApp
    const want = String(req.body?.batch || '').trim();
    const b = want ? await Batch.findOne({ name: want, is_active: { $ne: false } }, 'name').lean() : null;
    if (b && !lead.batch) { lead.batch = b.name; await lead.save(); }
    return res.json({ success: true, data: await syncOf(gid) });
  }
  if (act === 'mt_register') {
    const ev = lead.batch ? await WeeklyEvent.findOne({ batch: lead.batch, kind: { $ne: 'daily' }, is_trial: { $ne: true }, status: { $ne: 'skipped' }, ends_at: { $gt: new Date() } }).sort({ starts_at: 1 }).lean() : null;
    if (!ev) return res.json({ success: true, skipped: 'no महा-Test' });
    const code = lead.converted_code || `GUEST-${gid}`;
    // registered from WhatsApp: the name stays hidden on the toppers list until they choose otherwise in the app
    if (!lead.toppers_consent_at) { lead.toppers_consent_at = new Date(); lead.hide_in_toppers = true; await lead.save(); }
    await WeeklyEntry.updateOne({ event_id: String(ev._id), student_code: code },
      { $setOnInsert: { name: lead.name || 'Student', is_guest: !lead.converted_code, registered_at: new Date() } }, { upsert: true });
    require('./weeklyController').clearPublicCache();
    return res.json({ success: true });
  }
  if (act === 'push') {
    // the phone now belongs to a student account with full access: no free-test / offer push from the bot
    const owner = lead.device_token ? await User.findOne({ role: 'student', device_token: lead.device_token }, 'role free_tier expiry_date').lean() : null;
    if (owner && require('../utils/contentAccess').hasFullAccess(owner)) return res.json({ success: true, skipped: 'paid student' });
    if (lead.device_token) await sendToUser(lead.device_token, 'NKs EduOrbit', String(req.body?.text || '').slice(0, 180), { kind: 'wa_bot', buttons: JSON.stringify(req.body?.buttons || []) }).catch(err => console.warn('[wa bot] push', err.message));
    return res.json({ success: true });
  }
  if (act === 'app_msg') return res.json({ success: true, skipped: 'app banner needs the next app version' });
  throw new AppError('Unknown action', 400);
});

// POST /api/guest/bot/wa-login { nonce, mobile } — "LOGIN <nonce>" from WhatsApp (forgot PIN): the parent's number checks the account
const waLogin = asyncHandler(async (req, res) => {
  const nonce = String(req.body?.nonce || '').toLowerCase();
  if (!/^[0-9a-f]{24}$/.test(nonce)) throw new AppError('nonce?', 400);
  res.json({ success: true, data: await require('./helpController').waLoginFromBot(nonce, req.body?.mobile) });
});

// GET /api/guest/bot-config — public: the bot's WhatsApp number when the bot is on ('' = website keeps its forms)
const config = (_req, res) => {
  const n = String(process.env.WA_BOT_NUMBER || '').replace(/\D/g, '');
  res.json({ success: true, data: { number: BOT.on() && /^91\d{10}$/.test(n) ? n : '' } });
};

// GET /api/guest/admin/bot-token — Admin › CRM: where the Worker is + a 12-hour token
const adminToken = asyncHandler(async (req, res) => {
  if (!BOT.on()) return res.json({ success: true, data: { ready: false } });
  res.json({ success: true, data: { ready: true, url: process.env.WA_WORKER_URL.replace(/\/$/, ''), token: BOT.adminToken(12, req.staff || null), staff: req.staff || null } });
});

// GET /api/guest/bot/course-info — the whole catalogue for the bot's AI answers: every active class with its
// subjects, chapters (free ones marked), test counts, prices and Admin's description. Cached by the Worker (6 h).
// GET /api/guest/bot/paid-mobiles — the bot's nightly team packet (owner 2026-12-04): the numbers of every family
// with a paid plan running (app accounts too), so a paid family is never on the team's call list. One call a night.
const paidMobiles = asyncHandler(async (_req, res) => {
  const codes = await StudentSubscription.distinct('student_code', { payment_verified: true, is_trial: { $ne: true }, expiry_date: { $gt: new Date() } });
  const [users, leads] = await Promise.all([
    User.find({ role: 'student', student_code: { $in: codes } }, 'mobile parent_mobile').lean(),
    GuestLead.find({ converted_code: { $in: codes } }, 'parent_mobile').lean(),
  ]);
  const set = new Set();
  const add = m => { const d = String(m || '').replace(/\D/g, '').slice(-10); if (/^[6-9]\d{9}$/.test(d)) set.add(d); };
  for (const u of users) { add(u.mobile); add(u.parent_mobile); }
  for (const l of leads) add(l.parent_mobile);
  res.json({ success: true, data: { mobiles: [...set], n: set.size } });
});

const courseInfo = asyncHandler(async (_req, res) => {
  const batches = await Batch.find({ is_active: { $ne: false } }, 'name board medium standard description monthly_price yearly_price subjects').lean();
  const free = await require('./guestController').freeTestCounts().catch(() => ({}));
  const counts = {};
  for (const r of await Quiz.aggregate([{ $match: { status: 'published' } }, { $group: { _id: '$batch', n: { $sum: 1 } } }]).catch(() => [])) counts[r._id] = r.n;
  res.json({ success: true, data: batches.map(b => ({
    name: b.name, board: b.board || '', medium: b.medium || '', standard: b.standard || '', about: String(b.description || '').slice(0, 600),
    monthly: b.monthly_price || 0, yearly: b.yearly_price || 0, free_tests: free[b.name] || 0,
    tests: require('../utils/engineCourses').keyOf(b.name) ? 0 : counts[b.name] || 0, unlimited: !!require('../utils/engineCourses').keyOf(b.name),   // an engine course: unlimited
    subjects: (b.subjects || []).map(sb => ({ name: sb.name, chapters: (sb.chapters || []).slice().sort((x, y) => (x.order || 0) - (y.order || 0)).map(c => (c.is_free ? '🆓 ' : '') + c.name).slice(0, 40) })),
  })) });
});

module.exports = { requireBotKey, lead, action, adminToken, syncOf, config, waLogin, usage, courseInfo, paidMobiles };
