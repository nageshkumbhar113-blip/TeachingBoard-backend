// End-to-end test of the Telegram funnel bot on this computer: wrangler dev (local D1 + KV) + a fake Telegram Bot API +
// a fake rank worker + the REAL local backend (127.0.0.1:4999, local mongod, started with TG_SHARED_SECRET) for rewards.
// The content is made by tools/engine-pack/tg-week.cjs from the engine pack and uploaded with its --upload (local).
//   node test/run.mjs            (needs: local mongod 27999 + backend 4999 with TG_SHARED_SECRET=test-tg-shared-secret-1234567890)
import { spawn, execFileSync } from 'node:child_process';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), ROOT = path.resolve(DIR, '../..');
const require = createRequire(import.meta.url);
const STATE = path.join(DIR, '.wrangler', 'test-state-' + Date.now());
const PORT = 8790, TGP = 4811, RANKP = 4812, BE = 'http://127.0.0.1:4999';
const SHARED = 'test-tg-shared-secret-1234567890', WH = 'test-webhook-secret', ADMIN = 'test-admin-key';
const W = `http://127.0.0.1:${PORT}`, IST = 19800000, DAY = 864e5, HOUR = 36e5;
const TET = 'MAHATET पेपर 1 (1ली–5वी, मराठी माध्यम)';
const DEV = /[ऀ-ॿ]/;
let pass = 0, fail = 0;
const ok = (c, m, extra = '') => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + m + (c ? '' : '  ' + String(extra).slice(0, 300))); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ── fake Telegram: records every call ──
const calls = [], blocked = new Set(), admins = new Set();
let mid = 0, fid = 0;
const tgSrv = http.createServer(async (req, res) => {
  let raw = Buffer.alloc(0); for await (const c of req) raw = Buffer.concat([raw, c]);
  const m = req.url.match(/^\/bot([^/]+)\/(\w+)$/); res.setHeader('content-type', 'application/json');
  if (!m || m[1] !== 'test-tg-token') { res.statusCode = 401; return res.end('{"ok":false}'); }
  let body = {};
  if (/multipart/.test(req.headers['content-type'] || '')) {
    const fd = await new Request('http://x', { method: 'POST', headers: { 'content-type': req.headers['content-type'] }, body: raw }).formData();
    for (const [k, v] of fd) body[k] = typeof v === 'string' ? v : { file: v.name, size: v.size };
    if (body.reply_markup) body.reply_markup = JSON.parse(body.reply_markup);
  } else body = raw.length ? JSON.parse(raw.toString()) : {};
  const method = m[2]; calls.push({ method, body });
  if (body.chat_id != null && blocked.has(String(body.chat_id))) { res.statusCode = 403; return res.end(JSON.stringify({ ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' })); }
  if (method === 'getChatMember') return res.end(JSON.stringify({ ok: true, result: { status: admins.has(String(body.user_id)) ? 'administrator' : 'member' } }));
  if (method === 'createChatInviteLink') return res.end(JSON.stringify({ ok: true, result: { invite_link: 'https://t.me/+inv' + body.name, name: body.name } }));
  if (method === 'sendPhoto') return res.end(JSON.stringify({ ok: true, result: { message_id: ++mid, photo: [{ file_id: 'small' }, { file_id: 'FILE' + (++fid) }] } }));
  res.end(JSON.stringify({ ok: true, result: { message_id: ++mid } }));
}).listen(TGP);
// ── fake rank worker: the महा-Test top 10 ──
const rankSrv = http.createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ rank: 0, of: 40, top: [{ name: 'प्रिया', district: 'सातारा', score: 141, total: 150 }, { name: 'Amol', district: 'Latur', score: 139, total: 150 }] })); }).listen(RANKP);

// ── time (IST) ──
const istDay = ms => new Date(ms + IST).toISOString().slice(0, 10);
const at = (day, h) => Date.parse(day + 'T00:00:00Z') - IST + h * HOUR;
const addDays = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
const dowOf = day => new Date(day + 'T00:00:00Z').getUTCDay();
const D0 = istDay(Date.now());
const nextDow = (dow, from = D0) => { for (let i = 1; i < 8; i++) { const d = addDays(from, i); if (dowOf(d) === dow) return d; } };
const SAT = nextDow(6), SUN = addDays(SAT, 1), MON = addDays(SAT, 2);

// ── content from the engine pack (the builder) and the worker ──
const OUT = path.join(STATE, 'content');
console.log('building a week of content from the engine pack…');
execFileSync(process.execPath, [path.join(ROOT, 'tools/engine-pack/tg-week.cjs'), '--from', D0, '--days', '8', '--out', OUT], { stdio: 'inherit' });
fs.writeFileSync(path.join(DIR, '.dev.vars'), `TG_TOKEN=test-tg-token\nTG_WEBHOOK_SECRET=${WH}\nTG_SHARED_SECRET=${SHARED}\nADMIN_KEY=${ADMIN}\n`);
const WR = [path.join(ROOT, 'TeachingBoard-backend/wa-worker/node_modules/wrangler/bin/wrangler.js')];
execFileSync(process.execPath, [...WR, 'd1', 'execute', 'nks-tg', '--local', '--persist-to', STATE, '--file=schema.sql'], { cwd: DIR, stdio: 'ignore' });
execFileSync(process.execPath, [path.join(ROOT, 'tools/engine-pack/tg-week.cjs'), '--upload', '--out', OUT, '--persist-to', STATE, '--match', `^(share:|sat:mr|feat:mr:|test:tet1-mr|rank:tet1-(mr|en):)`], { stdio: 'inherit' });
const week = JSON.parse(fs.readFileSync(path.join(OUT, 'week.json'), 'utf8'));
const CH = JSON.stringify({ 'tet1-mr': '@ch_tet1', 'tet1-en': '', 'tet2ms-mr': '', 'tet2ss-mr': '' });
const wr = spawn(process.execPath, [...WR, 'dev', '--local', '--var', 'PUBLIC_URL:', '--port', String(PORT), '--persist-to', STATE, '--var', `TG_API:http://127.0.0.1:${TGP}`, '--var', `BACKEND_URL:${BE}`, '--var', `RANK_URL:http://127.0.0.1:${RANKP}`, '--var', `CHANNELS:${CH}`, '--var', 'TEST_IDS:', '--var', 'REWARD_GRANT:on'], { cwd: DIR, stdio: ['ignore', 'pipe', 'pipe'] });
let wlog = ''; wr.stdout.on('data', d => { wlog += d; }); wr.stderr.on('data', d => { wlog += d; });
const cleanup = () => { try { wr.kill(); } catch { /* gone */ } tgSrv.close(); rankSrv.close(); try { fs.unlinkSync(path.join(DIR, '.dev.vars')); } catch { /* none */ } };
for (let i = 0; i < 60; i++) { try { if ((await fetch(W + '/')).ok) break; } catch { /* not yet */ } await sleep(500); }

// ── helpers ──
let upd = 0;
const hook = (u, secret = WH) => fetch(W + '/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': secret }, body: JSON.stringify({ update_id: ++upd, ...u }) });
const user = (id, name) => ({ id, is_bot: false, first_name: name });
const pm = (id, name, text) => hook({ message: { message_id: ++upd, from: user(id, name), chat: { id, type: 'private' }, date: 0, text } });
const cb = (id, name, data) => hook({ callback_query: { id: 'cq' + (++upd), from: user(id, name), message: { message_id: 1, chat: { id, type: 'private' } }, data } });
const gm = (chat, id, name, text) => hook({ message: { message_id: ++upd, from: user(id, name), chat: { id: chat, type: 'group', title: 'TET Group' }, date: 0, text } });
const tick = now => fetch(W + '/tick', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-admin-key': ADMIN }, body: JSON.stringify({ now }) }).then(r => r.json());
const app = b => fetch(W + '/app', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(async r => ({ s: r.status, j: await r.json() }));
// Telegram.WebApp.initData as Telegram signs it (secret = HMAC("WebAppData", token))
function initData(id, name, at = Math.floor(Date.now() / 1000)) {
  const p = new URLSearchParams({ auth_date: String(at), query_id: 'AAq' + id, user: JSON.stringify({ id, first_name: name, language_code: 'mr' }) });
  const dcs = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update('test-tg-token').digest();
  p.set('hash', crypto.createHmac('sha256', secret).update(dcs).digest('hex'));
  return p.toString();
}
const mini = (p, b) => fetch(W + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(async r => ({ s: r.status, j: await r.json() }));
const sig = (tg, r) => crypto.createHmac('sha256', SHARED).update(`link|${tg}|${r}`).digest('hex').slice(0, 16);
const to = chat => calls.filter(c => String(c.body.chat_id) === String(chat));
const textOf = c => c.body.text || c.body.caption || '';
const since = n => calls.slice(n);
const last = chat => to(chat).slice(-1)[0];
const btns = c => (c?.body?.reply_markup?.inline_keyboard || []).flat();
const refFrom = url => new URLSearchParams(decodeURIComponent(new URL(url).searchParams.get('referrer') || ''));

const mongoose = require(path.join(ROOT, 'TeachingBoard-backend/node_modules/mongoose'));
await mongoose.connect('mongodb://127.0.0.1:27999/tbfig');
const Users = mongoose.connection.db.collection('users');
const RUN = String(Date.now()).slice(-5), mob = n => '97' + RUN + String(n).padStart(3, '0');
async function register(name, n, tgId, r, k) {
  const res = await fetch(BE + '/api/students/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, mobile: mob(n), pin: '5827', batch: TET, tg_id: tgId == null ? undefined : String(tgId), tg_r: r, tg_k: k }) });
  return res.json();
}
async function direct(name, n, tgId) {   // an account made straight in the local DB (the server's 5-an-hour sign-up limit)
  const code = ('T' + RUN + n).toUpperCase();
  await Users.insertOne({ user_id: 'student-' + crypto.randomUUID(), name, role: 'student', student_code: code, mobile: mob(n), status: 'active', free_tier: true, assigned_batches: [TET], tg_id: String(tgId), created_at: new Date(), updated_at: new Date(), approved_by: 'auto', request_source: 'self' });
  return code;
}
// the reward ids of this test's Telegram ids are used again on every run: clear them in the LOCAL DB first
await mongoose.connection.db.collection("tgrewards").deleteMany({ rid: { $regex: "^(join|paid|five|top)_" } });
const stu = code => Users.findOne({ student_code: code });
const near = (d, ms, tol = 5 * 60e3) => d && Math.abs(new Date(d).getTime() - ms) < tol;

try {
  ok((await (await fetch(BE + '/api/tg/reward', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json()).message === 'bad key', 'backend: /api/tg/reward refuses a call without the key');
  ok((await hook({ message: { from: user(1, 'x'), chat: { id: 1, type: 'private' }, text: '/start' } }, 'wrong')).status === 401, 'webhook refuses a wrong secret');

  // ── A: /start → a short welcome + the paper → the Mini App button (no answers list any more) ──
  let n0 = calls.length;
  await pm(1001, 'Asha', '/start');
  const aMsgs = since(n0).filter(c => String(c.body.chat_id) === '1001');
  const pick = btns(aMsgs[0]).map(b => b.callback_data);
  ok(aMsgs.length === 1 && /20 गुणांची/.test(textOf(aMsgs[0])) && !/उत्तर:/.test(textOf(aMsgs[0])), '/start: one short welcome, no answers list');
  ok(pick.length === 6 && pick.includes('p:tet1-mr') && pick.includes('p:tet2ss-en'), 'paper picker lists the registry exam courses (6, generic)', pick.join(','));
  await cb(1001, 'Asha', 'p:tet1-mr');
  const wa = btns(last(1001)).find(b => b.web_app);
  ok(wa && wa.web_app.url === W + '/t?c=tet1-mr' && /20 गुणांची मोफत चाचणी/.test(wa.text), 'after the paper: the "📝 20 गुणांची मोफत चाचणी" Mini App button (web_app)', JSON.stringify(wa));
  // the page and its paper (static, no Render)
  const page = await fetch(W + '/t').then(r => r.text());
  ok(/telegram-web-app\.js/.test(page) && /name="tg-api"/.test(page) && /\/t\/submit/.test(page), 'GET /t serves the test page (Mini App + plain web)');
  const pj = await fetch(W + '/t/paper?c=tet1-mr').then(r => r.json());
  const P = week.papers['tet1-mr'][D0];
  ok(pj.qs?.length === 20 && pj.qs.every((q, i) => q.q === P[i].q && q.o.length === 4 && q.why && !('k' in q)) && pj.day === D0, "GET /t/paper: today's 20 engine questions with 4 options, the key and the reason");
  ok(week.courses.every(c => Object.values(week.papers[c.key]).every(p => p.length === 20 && p.every(q => q.o.length === 4 && q.o.every(Boolean) && q.a >= 0 && q.a < 4 && q.why.length > 25 && !/this is wrong|हे चुकीचे आहे/.test(q.why)))), 'builder: every paper of every course — 20 questions, 4 options, key, a real reason');
  ok(Object.entries(week.papers).filter(([k]) => k.endsWith('-en')).every(([, d]) => !DEV.test(JSON.stringify(d))), 'builder: English-medium papers have no Devanagari');
  // the signed identity (Telegram.WebApp.initData)
  ok((await mini('/t/me', { initData: initData(1001, 'Asha').replace(/hash=\w+/, 'hash=' + '0'.repeat(64)) })).s === 401, 'Mini App: a forged initData is refused');
  ok((await mini('/t/me', { initData: initData(1001, 'Asha', Math.floor(Date.now() / 1000) - 2 * 86400) })).s === 401, 'Mini App: an old initData (2 days) is refused');
  const me0 = await mini('/t/me', { initData: initData(1001, 'Asha') });
  ok(me0.s === 200 && me0.j.course === 'tet1-mr' && me0.j.today === null && me0.j.name === 'Asha', '/t/me: the signed user, her paper, no test yet', JSON.stringify(me0.j).slice(0, 160));
  // submit: 5 right, 15 wrong — a made-up "score" in the body is ignored (marked again in the worker)
  const L4 = ['A', 'B', 'C', 'D'], ansA = P.map((q, i) => L4[i < 5 ? q.a : (q.a + 1) % 4]).join('');
  n0 = calls.length;
  const sa = await mini('/t/submit', { initData: initData(1001, 'Asha'), c: 'tet1-mr', ans: ansA, sec: 754, score: 20 });
  ok(sa.s === 200 && sa.j.score === 5 && sa.j.total === 20 && sa.j.rank === 1 && sa.j.of === 1 && sa.j.parts.length === 5, 'submit: marked in the worker (5/20, the body\'s score ignored), rank #1 / 1, part-wise', JSON.stringify(sa.j).slice(0, 200));
  ok(sa.j.weak && sa.j.parts.find(p => p.right < p.of), 'submit: the weak part (subject — lesson)', sa.j.weak);
  const ra = refFrom(sa.j.play);
  ok(/play\.google\.com/.test(sa.j.play) && ra.get('utm_source') === 'telegram' && ra.get('course') === 'tet1-mr' && ra.get('tg') === '1001' && ra.get('r') === '' && ra.get('k') === sig('1001', '') && sa.j.days === 2, 'result: the signed Play link (utm_source=telegram&course&tg&r&k), 2 days');
  const card = since(n0).find(c => c.method === 'sendPhoto' && String(c.body.chat_id) === '1001');
  ok(card && card.body.photo?.file === 'rank-tet1-mr-5.jpg' && /Asha/.test(textOf(card)) && /5\/20/.test(textOf(card)) && /आज #1 \/ 1/.test(textOf(card)) && /12:34/.test(textOf(card)) && /कमकुवत भाग/.test(textOf(card)), 'the bot sends the rank card (KV template rank:tet1-mr:5 + name, score, time, rank, weak part)', textOf(card));
  ok(card && btns(card).some(b => b.switch_inline_query === '') && btns(card).some(b => b.url === sa.j.play && /2 दिवस मोफत/.test(b.text)) && btns(card).some(b => b.web_app), 'rank card buttons: 📤 share (inline), 📲 app (signed link, 2 days), 📖 answers');
  ok(/रोज सकाळी नवी 20 गुणांची चाचणी/.test(textOf(last(1001))), 'after the first test: the daily-test reminder offer');
  await cb(1001, 'Asha', 'do:1');
  ok(/रोज सकाळी 8/.test(textOf(last(1001))), 'daily questions: opt-in');
  n0 = calls.length;
  const again = await mini('/t/submit', { initData: initData(1001, 'Asha'), c: 'tet1-mr', ans: P.map(q => L4[q.a]).join(''), sec: 100 });
  ok(again.j.again === true && again.j.score === 5 && !since(n0).some(c => c.method === 'sendPhoto'), 'one test a day: a second submit gives the first result, no new card');
  const me1 = await mini('/t/me', { initData: initData(1001, 'Asha') });
  ok(me1.j.today?.score === 5 && me1.j.today.ans === ansA, '/t/me the same day: the old result (with the answers for the review)');

  // A registers in the app (signed link, nobody brought her) → 2 days, tg_id kept
  const ar = await register('Asha Tg', 1, 1001, '', sig('1001', ''));
  const A = ar.student_code; ok(!!A, 'A registers in the app', JSON.stringify(ar));
  const aDoc = await stu(A);
  ok(aDoc.tg_id === '1001' && !aDoc.free_extra_until, 'backend keeps the signed Telegram id; no extra day without a referrer');
  ok((await app({ event: 'install', tg: '1001', r: '', k: 'bad', code: A })).s === 403, 'app report with a forged signature is refused');
  const ai = await app({ event: 'install', tg: '1001', r: '', k: sig('1001', ''), code: A, course: 'tet1-mr' });
  ok(ai.s === 200 && ai.j.ref_code, 'app reports install (phone → worker)', JSON.stringify(ai));
  const aRef = ai.j.ref_code;

  // ── group: A adds the bot ──
  await hook({ my_chat_member: { chat: { id: -5001, type: 'group', title: 'TET Group' }, from: user(1001, 'Asha'), date: 0, old_chat_member: { status: 'left', user: { id: 9 } }, new_chat_member: { status: 'member', user: { id: 9 } } } });
  ok(/settime/.test(textOf(last(-5001))), 'bot added to a group: welcome with /settime');
  await gm(-5001, 1999, 'Other', '/settime 9');
  ok(/admin/.test(textOf(last(-5001))), '/settime by a non-admin is refused');
  await gm(-5001, 1001, 'Asha', '/settime 8');
  ok(/8:00/.test(textOf(last(-5001))), '/settime 8 by the admin');

  // ── B: /start r_<A> (a new id) ──
  n0 = calls.length;
  await pm(1002, 'Bala', '/start r_' + aRef);
  ok(since(n0).some(c => String(c.body.chat_id) === '1002' && /20 गुणांची/.test(textOf(c))), '/start r_<code>: welcome + the paper');
  await cb(1002, 'Bala', 'p:tet1-mr');
  const bs = await mini('/t/submit', { initData: initData(1002, 'Bala'), c: 'tet1-mr', ans: P.map(q => L4[q.a]).join(''), sec: 600 });
  const bDone = to(1002).find(c => c.method === 'sendPhoto');
  const rb = refFrom(bs.j.play);
  ok(bs.j.score === 20 && bs.j.rank === 1 && bs.j.of === 2 && rb.get('r') === aRef && rb.get('k') === sig('1002', aRef) && /3 दिवस/.test(textOf(bDone)), 'referred friend: 20/20 → today #1 / 2; link carries r=<A>; "3 दिवस"', textOf(bDone).slice(0, 200));
  ok((await mini('/t/me', { initData: initData(1001, 'Asha') })).j.today.rank === 2, "A's rank moves to #2 / 2 (one count query)");
  const br = await register('Bala Tg', 2, 1002, aRef, sig('1002', aRef)); const B = br.student_code; if (!B) console.log("B register", JSON.stringify(br));
  ok(near((await stu(B)).free_extra_until, Date.now() + 3 * DAY), 'backend: the referred friend gets 3 free days (free_extra_until)');
  // the install report closes the reminder; the first test earns A +2 days
  await app({ event: 'install', tg: '1002', r: aRef, k: sig('1002', aRef), code: B, course: 'tet1-mr' });
  ok(!(await stu(A)).free_extra_until, 'install alone earns nothing');
  n0 = calls.length;
  await app({ event: 'test', tg: '1002', r: aRef, k: sig('1002', aRef), code: B });
  const aAfter = await stu(A);
  ok(near(aAfter.free_extra_until, aDoc.created_at.getTime() + 4 * DAY, 10 * 60e3), 'friend joined + 1 test → A +2 days (2 own + 2)', String(aAfter.free_extra_until));
  ok(since(n0).some(c => String(c.body.chat_id) === '1001' && /\+2 मोफत दिवस/.test(textOf(c))), 'A is told in the bot (+2 मोफत दिवस)');
  await app({ event: 'test', tg: '1002', r: aRef, k: sig('1002', aRef), code: B });
  ok(String((await stu(A)).free_extra_until) === String(aAfter.free_extra_until), 'idempotent: the same test report again adds nothing');
  const dup = await fetch(BE + '/api/tg/reward', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Tg-Key': SHARED }, body: JSON.stringify({ rid: 'join_1002', code: A, kind: 'days', days: 2, why: 'join', friend_code: B, friend_tg: '1002' }) }).then(r => r.json());
  ok(dup.dup === true && String((await stu(A)).free_extra_until) === String(aAfter.free_extra_until), 'idempotent on Render: the same reward id → dup, no new days');

  // ── fake-account guards ──
  await pm(1003, 'Chetan', '/start'); await cb(1003, 'Chetan', 'p:tet1-mr');
  await pm(1003, 'Chetan', '/start r_' + aRef);   // not a new id any more
  const cCode = await direct('Chetan Tg', 3, 1003);
  await app({ event: 'install', tg: '1003', r: '', k: sig('1003', ''), code: cCode });
  await app({ event: 'test', tg: '1003', r: '', k: sig('1003', ''), code: cCode });
  ok(String((await stu(A)).free_extra_until) === String(aAfter.free_extra_until), 'guard: an old Telegram id opening a friend link earns nothing');
  await pm(1004, 'Dev', '/start r_' + aRef);
  ok((await app({ event: 'install', tg: '1004', r: aRef, k: sig('1004', aRef), code: A })).s === 409, "guard: a friend reporting A's own account is refused (one code = one Telegram id)");
  await pm(1005, 'Esha', '/start r_' + aRef);
  const er = await register('Esha NoTg', 5); const E = er.student_code;   // registered without the signed link
  await app({ event: 'install', tg: '1005', r: aRef, k: sig('1005', aRef), code: E });
  await app({ event: 'test', tg: '1005', r: aRef, k: sig('1005', aRef), code: E });
  ok(String((await stu(A)).free_extra_until) === String(aAfter.free_extra_until), 'guard: an account not made from the Telegram link is refused on Render');
  n0 = calls.length; await pm(1001, 'Asha', '/invite');
  const inv = since(n0).find(c => c.method === 'sendPhoto' && String(c.body.chat_id) === '1001');
  ok(inv && /आलेले मित्र: <b>1<\/b>/.test(textOf(inv)) && textOf(inv).includes('t.me/NKsEduOrbitBot?start=r_' + aRef) && inv.body.photo?.file, '/invite: share card (picture) with the link and the reward count (1 friend)', textOf(inv).slice(-200));

  // 5 friends → the next महा-Test free; a friend pays → +1 month
  for (let i = 0; i < 4; i++) {
    const id = 1011 + i; await pm(id, 'F' + i, '/start r_' + aRef);
    const code = await direct('Friend ' + i, 11 + i, id);
    await app({ event: 'install', tg: String(id), r: aRef, k: sig(String(id), aRef), code });
    await app({ event: 'test', tg: String(id), r: aRef, k: sig(String(id), aRef), code });
  }
  ok(((await stu(A)).maha_free_n || 0) === 1, 'every 5 friends → 1 free महा-Test (maha_free_n = 1)', (await stu(A)).maha_free_n);
  const before = (await stu(A)).free_extra_until;
  await app({ event: 'paid', tg: '1011', r: aRef, k: sig('1011', aRef), code: ('T' + RUN + 11).toUpperCase() });
  ok(String((await stu(A)).free_extra_until) === String(before), 'guard: a "paid" report for a friend who has not paid gives nothing');
  await Users.updateOne({ student_code: B }, { $set: { free_tier: false, expiry_date: new Date(Date.now() + 30 * DAY) } });
  await app({ event: 'paid', tg: '1002', r: aRef, k: sig('1002', aRef), code: B });
  ok(near((await stu(A)).free_extra_until, new Date(before).getTime() + 30 * DAY, 10 * 60e3), 'friend bought the Test Series → A +1 month');

  // ── group link: the admin earns the same; a pending reward waits for the admin's app account ──
  await pm(1020, 'Hari', '/start g_-5001');
  const hCode = await direct('Hari', 20, 1020);
  await app({ event: 'install', tg: '1020', r: 'g' + (5001).toString(36), k: sig('1020', 'g' + (5001).toString(36)), code: hCode });
  n0 = calls.length;
  await app({ event: 'test', tg: '1020', r: 'g' + (5001).toString(36), k: sig('1020', 'g' + (5001).toString(36)), code: hCode });
  ok(since(n0).some(c => String(c.body.chat_id) === '1001' && /group मधून/.test(textOf(c)) && !/commission/i.test(textOf(c))), 'g_<group> friend → the group admin gets "मोफत दिवस" (no "commission")');
  await hook({ my_chat_member: { chat: { id: -5002, type: 'supergroup', title: 'Zeta' }, from: user(1030, 'Zed'), date: 0, old_chat_member: { status: 'left', user: { id: 9 } }, new_chat_member: { status: 'administrator', user: { id: 9 } } } });
  await pm(1031, 'Ira', '/start g_-5002');
  const iCode = await direct('Ira', 31, 1031), rg2 = 'g' + (5002).toString(36);
  await app({ event: 'install', tg: '1031', r: rg2, k: sig('1031', rg2), code: iCode });
  await app({ event: 'test', tg: '1031', r: rg2, k: sig('1031', rg2), code: iCode });
  await pm(1030, 'Zed', '/start'); await cb(1030, 'Zed', 'p:tet1-mr');
  const zCode = await direct('Zed', 30, 1030);
  await app({ event: 'install', tg: '1030', r: '', k: sig('1030', ''), code: zCode });
  ok(near((await stu(zCode)).free_extra_until, Date.now() + 4 * DAY, 10 * 60e3), 'a reward waits (pending) until the admin has an app account, then it is given');

  // ── inline share ──
  n0 = calls.length;
  await hook({ inline_query: { id: 'iq1', from: user(1001, 'Asha'), query: '', offset: '' } });
  const ans = since(n0).find(c => c.method === 'answerInlineQuery');
  const r0 = ans?.body.results?.[0];
  ok(r0 && r0.type === 'photo' && r0.photo_file_id && /मी MAHATET पेपर 1 · मराठी च्या मोफत चाचणीत <b>5\/20<\/b>/.test(r0.caption) && r0.caption.includes('start=r_' + aRef) && r0.reply_markup.inline_keyboard[0][0].text === '📝 चाचणी द्या' && r0.reply_markup.inline_keyboard[0][0].url.includes('r_' + aRef) && r0.title === 'माझा score मित्राला पाठवा', 'inline share: my score as a challenge — the rank card picture (rank:tet1-mr:5), r_ link, "📝 चाचणी द्या"', JSON.stringify(r0).slice(0, 260));
  n0 = calls.length; await hook({ inline_query: { id: 'iq2', from: user(1040, 'Kiran'), query: '', offset: '' } });
  const r1 = since(n0).find(c => c.method === 'answerInlineQuery')?.body.results?.[0];
  ok(r1 && r1.type === 'photo' && (r1.photo_file_id || /\/card\/share%3Amr\.jpg$/.test(r1.photo_url)) && /20 गुणांची मोफत चाचणी/.test(r1.caption), 'inline share with no test yet: the share card picture + the 20-mark-test caption', JSON.stringify(r1).slice(0, 200));

  const cr = await fetch(W + '/card/' + encodeURIComponent('rank:tet1-mr:5') + '.jpg');
  ok(cr.status === 200 && cr.headers.get('content-type') === 'image/jpeg' && (await fetch(W + '/card/x:..%2F.jpg')).status === 404, 'GET /card/<key>.jpg serves a KV card (for photo_url); other keys refused');
  // ── English medium: no Marathi anywhere ──
  await pm(1050, 'John', '/start c_tet1-en');
  const PE = week.papers['tet1-en'][D0];
  const je = await mini('/t/submit', { initData: initData(1050, 'John'), c: 'tet1-en', ans: PE.map((q, i) => L4[i % 2 ? q.a : (q.a + 1) % 4]).join(''), sec: 900 });
  ok(je.j.score === 10 && !DEV.test(JSON.stringify(je.j)), 'English: 10/20, the result has no Devanagari', JSON.stringify(je.j).slice(0, 160));
  await cb(1050, 'John', 'do:1');
  const en = to(1050);
  ok(en.length >= 4 && en.some(c => c.method === 'sendPhoto' && /Today #1 \/ 1/.test(textOf(c))) && en.every(c => !DEV.test(textOf(c) + JSON.stringify(c.body.reply_markup || {}))), `English medium: ${en.length} bot messages incl. the rank card, no Devanagari`, en.map(textOf).find(t => DEV.test(t)));

  // ── stop, 403 ──
  await pm(1002, 'Bala', 'थांबवा');
  ok(/एकही संदेश/.test(textOf(last(1002))), '"थांबवा" stops all messages');
  await pm(1040, 'Kiran', '/start'); await cb(1040, 'Kiran', 'p:tet1-mr');
  blocked.add('1040');
  await app({ event: 'maha', tg: '1001', r: '', k: sig('1001', ''), code: A, week: SUN.replace(/-/g, ''), score: 120, total: 150, rank: 3, of: 40 });

  // ── cron with time travel ──
  const D1 = addDays(D0, 1);
  n0 = calls.length; let t = await tick(at(D1, 8) + 60e3);
  let s = since(n0);
  const gp = s.find(c => String(c.body.chat_id) === '-5001' && c.method === 'sendPhoto');
  ok(gp && gp.body.photo?.file === 'test-tet1-mr.jpg' && /आजची 20 गुणांची मोफत चाचणी/.test(textOf(gp)) && textOf(gp).includes('@NKsEduOrbitBot') && btns(gp)[0]?.url === 'https://t.me/NKsEduOrbitBot?start=g_-5001', 'group card at 8 am: the test card picture, "आजची 20 गुणांची मोफत चाचणी", its own g_ link', JSON.stringify(t));
  ok(!week.papers['tet1-mr'][D1].some(q => textOf(gp).includes(q.q.slice(0, 20)) || textOf(gp).includes(q.why.slice(0, 15))), 'group card has no questions and no answers');
  const invc = s.find(c => c.method === 'createChatInviteLink');
  ok(invc && invc.body.chat_id === '@ch_tet1' && invc.body.name === 'g-5001' && btns(gp).some(b => b.url === 'https://t.me/+invg-5001'), "group card: the group's own channel invite link (createChatInviteLink, name g<chat>)");
  for (const nm of ['g-5001', 'g-5001', '']) await hook({ chat_member: { chat: { id: -100777, type: 'channel', title: 'MAHATET पेपर 1' }, from: user(2000 + upd, 'X'), date: 0, old_chat_member: { status: 'left', user: user(2000 + upd, 'X') }, new_chat_member: { status: 'member', user: user(2000 + upd, 'X') }, ...(nm ? { invite_link: { invite_link: 'https://t.me/+inv' + nm, name: nm } } : {}) } });
  const chp = s.filter(c => c.body.chat_id === '@ch_tet1' && c.method !== 'createChatInviteLink');
  ok(!s.some(c => c.method === 'sendPoll') && chp.length === 1 && chp[0].method === 'sendPhoto' && (chp[0].body.photo?.file === 'test-tet1-mr.jpg' || /^FILE/.test(chp[0].body.photo)) && /आजची 20 गुणांची मोफत चाचणी/.test(textOf(chp[0])) && btns(chp[0])[0]?.text === '📝 आजची चाचणी द्या', 'channel 8 am: one daily test card, no polls', chp.map(c => c.method + ':' + textOf(c).slice(0, 40)).join(' | '));
  ok(s.some(c => c.body.chat_id === '@ch_tet1' && /start=c_tet1-mr/.test(JSON.stringify(c.body.reply_markup || ''))), 'channel: a button to the bot (c_<course>)');
  ok(!s.some(c => /^@/.test(String(c.body.chat_id)) && c.body.chat_id !== '@ch_tet1'), 'English / other channels are off (no posts)');
  const dA = s.find(c => String(c.body.chat_id) === '1001' && /आजची 20 गुणांची मोफत चाचणी तयार/.test(textOf(c)));
  ok(dA && btns(dA)[0]?.web_app?.url && !week.papers['tet1-mr'][D1].some(q => textOf(dA).includes(q.q.slice(0, 20))) && !s.some(c => String(c.body.chat_id) === '1003' && /चाचणी तयार/.test(textOf(c))), 'daily 8 am: a short test card with the Mini App button (no questions), only to those who opted in', textOf(dA));
  n0 = calls.length; await tick(at(D1, 8) + 120e3);
  ok(!since(n0).some(c => String(c.body.chat_id) === '-5001'), 'the same hour again: nothing twice');
  const n18 = calls.length; n0 = n18; await tick(at(D1, 18) + 60e3);   // (the 24 h reminder may already go at this tick, by the clock)
  ok(since(n0).some(c => c.body.chat_id === '@ch_tet1' && c.method === 'sendPhoto'), 'channel 6 pm: the day\'s feature card');

  // reminders: not installed after 24 h → once, naming the weak lesson; installed → none
  await tick(at(addDays(D0, 2), 9) + 60e3); s = since(n18).filter(c => !/^@/.test(String(c.body.chat_id)));
  ok(s.some(c => String(c.body.chat_id) === '1050') && !s.some(c => ['1001', '1002', '1003'].includes(String(c.body.chat_id))), 'not installed after 24 h: one reminder (installed / stopped people get none)', s.map(c => c.body.chat_id).join(','));
  const kAsk = s.find(c => String(c.body.chat_id) === '1050');
  ok(kAsk && !DEV.test(textOf(kAsk)), 'English reminder in English');
  n0 = calls.length; await tick(at(addDays(D0, 2), 10) + 60e3);
  ok(!since(n0).some(c => String(c.body.chat_id) === '1050'), 'the reminder is sent once only');

  // Saturday / Sunday / Monday + the weekly cap + 403
  n0 = calls.length; await tick(at(SAT, 19) + 60e3); s = since(n0);
  ok(s.some(c => String(c.body.chat_id) === '1001' && /महा-Test/.test(textOf(c))) && s.some(c => c.body.chat_id === '@ch_tet1' && /महा-Test/.test(textOf(c))), 'Saturday 7 pm: महा-Test invite (people + channel)');
  const zRow = await fetch(W + '/funnel', { headers: { 'x-admin-key': ADMIN } }).then(r => r.json());
  ok(!s.some(c => String(c.body.chat_id) === '1002'), 'stopped user gets nothing');
  n0 = calls.length; await tick(at(SUN, 10) + 60e3);
  ok(since(n0).some(c => String(c.body.chat_id) === '1001' && /11/.test(textOf(c))), 'Sunday 10 am: reminder');
  n0 = calls.length; await tick(at(MON, 10) + 60e3); s = since(n0);
  const mA = s.find(c => String(c.body.chat_id) === '1001');
  ok(mA && /#3/.test(textOf(mA)) && /48 तास/.test(textOf(mA)), 'Monday: your rank (#3) + the 48 h Test Series offer', textOf(mA));
  ok(s.some(c => String(c.body.chat_id) === '1003') && !s.some(c => String(c.body.chat_id) === '1050'), 'weekly cap: reminder + Saturday + Sunday = 3 → no Monday message');
  const chMon = s.find(c => c.body.chat_id === '@ch_tet1' && c.method === 'sendMessage');
  ok(chMon && /प्रिया/.test(textOf(chMon)) && /Asha — \d/.test(textOf(chMon)), 'Monday channel post: महा-Test top 10 (rank worker) + top 5 who brought friends', textOf(chMon).slice(0, 300));
  const kRow = (await fetch(W + '/funnel', { headers: { 'x-admin-key': ADMIN } }).then(r => r.json()));
  ok(calls.some(c => String(c.body.chat_id) === '1040'), 'a message was tried to the user who blocked the bot');
  const n40 = calls.filter(c => String(c.body.chat_id) === '1040').length;
  await tick(at(addDays(MON, 5), 19) + 60e3);   // next Saturday
  ok(calls.filter(c => String(c.body.chat_id) === '1040').length === n40, '403 → marked inactive, nothing more is tried');

  // win-back after 7 days, once; the month's number 1
  n0 = calls.length; await tick(at(addDays(MON, 7), 12) + 60e3);
  ok(since(n0).some(c => String(c.body.chat_id) === '1001' && /खूप दिवस/.test(textOf(c))), 'win-back after 7 quiet days');
  n0 = calls.length; await tick(at(addDays(MON, 8), 12) + 60e3);
  ok(!since(n0).some(c => /खूप दिवस/.test(textOf(c))), 'win-back is sent once only');
  const firstNext = (() => { const d = new Date(D0 + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + 1, 1); return d.toISOString().slice(0, 10); })();
  const pre = (await stu(A)).free_extra_until;
  await tick(at(firstNext, 10) + 60e3);
  ok(near((await stu(A)).free_extra_until, new Date(pre).getTime() + 30 * DAY, 10 * 60e3), "the month's number 1 (most friends) → 1 month free");

  // ── app-only sharer, funnel ──
  const ref = await app({ event: 'ref', code: E });
  ok(ref.s === 200 && /start=r_/.test(ref.j.link), 'app-only sharer gets a personal link (event ref)');
  ok((await fetch(W + '/funnel')).status === 403, 'funnel needs the admin key');
  const f = kRow;
  const g1 = (f.by_group || []).find(g => g.chat === '-5001');
  const rA = (f.by_ref || []).find(r => r.ref_code === aRef);
  ok(f.totals?.starts >= 10 && f.totals.installs >= 8 && f.totals.cards >= 1 && f.totals.maha >= 1 && f.totals.paid >= 1, 'funnel totals: starts → bot test → installs → tests → महा-Test → paid', JSON.stringify(f.totals));
  ok(g1 && g1.cards >= 1 && g1.ch_joins === 2 && g1.starts === 1 && g1.tests === 1, 'funnel by group: card → channel joins (its invite link) → start → test', JSON.stringify(g1));
  ok(f.totals.ch_joins === 3 && (f.channels || []).some(c => c.chat === '-100777' && c.ch_joins === 3), 'funnel: all channel joins counted', JSON.stringify(f.channels));
  ok(rA && rA.tests >= 5 && rA.paid >= 1, 'funnel by referrer (top referrers)', JSON.stringify(rA));
  void zRow;
} catch (e) {
  fail++; console.log('FAIL (error)', e.stack); console.log(wlog.slice(-2000));
} finally {
  await mongoose.disconnect(); cleanup();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
