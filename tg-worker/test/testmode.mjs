// 🧪 TEST MODE (the owner's live test): TEST_IDS / TEST_CHANNEL / REWARD_GRANT=off, /whereami, /testpost.
// wrangler dev (local D1 + KV) + a fake Telegram + a fake Render that must get no call.   node test/testmode.mjs [contentDir]
import { spawn, execFileSync } from 'node:child_process';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), ROOT = path.resolve(DIR, '../..');
const STATE = path.join(DIR, '.wrangler', 'testmode-' + Date.now()), PORT = 8791, TGP = 4821, BEP = 4822;
const W = `http://127.0.0.1:${PORT}`, WH = 'wh', SHARED = 'test-shared-1234567890abcdef', OWNER = 1001, FRIEND = 1002, STRANGER = 5555, TESTCH = -100999;
const WR = [path.join(ROOT, 'TeachingBoard-backend/wa-worker/node_modules/wrangler/bin/wrangler.js')];
let pass = 0, fail = 0; const ok = (c, m, x = '') => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + m + (c ? '' : '  ' + String(x).slice(0, 300))); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const calls = [], beCalls = [];
const tgSrv = http.createServer(async (req, res) => {
  let raw = Buffer.alloc(0); for await (const c of req) raw = Buffer.concat([raw, c]);
  let body = {};
  if (/multipart/.test(req.headers['content-type'] || '')) { const fd = await new Request('http://x', { method: 'POST', headers: { 'content-type': req.headers['content-type'] }, body: raw }).formData(); for (const [k, v] of fd) body[k] = typeof v === 'string' ? v : { file: v.name }; }
  else body = raw.length ? JSON.parse(raw.toString()) : {};
  calls.push({ method: req.url.split('/').pop(), body }); res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ ok: true, result: { message_id: calls.length, invite_link: 'https://t.me/+x', photo: [{ file_id: 'F' + calls.length }] } }));
}).listen(TGP);
const beSrv = http.createServer((req, res) => { beCalls.push(req.url); res.end('{}'); }).listen(BEP);

const CONTENT = process.argv[2] || path.join(DIR, '.wrangler', 'testmode-content');
if (!fs.existsSync(path.join(CONTENT, 'content.sql'))) execFileSync(process.execPath, [path.join(ROOT, 'tools/engine-pack/tg-week.cjs'), '--days', '8', '--out', CONTENT], { stdio: 'inherit' });
fs.writeFileSync(path.join(DIR, '.dev.vars'), `TG_TOKEN=t\nTG_WEBHOOK_SECRET=${WH}\nTG_SHARED_SECRET=${SHARED}\nADMIN_KEY=adm\n`);
execFileSync(process.execPath, [...WR, 'd1', 'execute', 'nks-tg', '--local', '--persist-to', STATE, '--file=schema.sql'], { cwd: DIR, stdio: 'ignore' });
execFileSync(process.execPath, [path.join(ROOT, 'tools/engine-pack/tg-week.cjs'), '--upload', '--out', CONTENT, '--persist-to', STATE, '--match', '^(feat:mr:|sat:mr|test:)'], { stdio: 'ignore' });
const wr = spawn(process.execPath, [...WR, 'dev', '--local', '--var', 'PUBLIC_URL:', '--port', String(PORT), '--persist-to', STATE, '--var', `TG_API:http://127.0.0.1:${TGP}`, '--var', `BACKEND_URL:http://127.0.0.1:${BEP}`,
  '--var', `TEST_IDS:${OWNER},${FRIEND}`, '--var', `TEST_CHANNEL:${TESTCH}`, '--var', 'REWARD_GRANT:off'], { cwd: DIR, stdio: 'ignore' });   // CHANNELS = the real ones from wrangler.toml
for (let i = 0; i < 60; i++) { try { if ((await fetch(W + '/')).ok) break; } catch { /* not yet */ } await sleep(500); }
const hook = u => fetch(W + '/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': WH }, body: JSON.stringify(u) });
const pm = (id, text) => hook({ message: { from: { id, first_name: 'U' + id }, chat: { id, type: 'private' }, text } });
const cb = (id, data) => hook({ callback_query: { id: 'c' + Math.random(), from: { id, first_name: 'U' + id }, message: { chat: { id, type: 'private' } }, data } });
const added = (chat, by, type = 'supergroup') => hook({ my_chat_member: { chat: { id: chat, type, title: 'NKs Group Test' }, from: { id: by }, old_chat_member: { status: 'left' }, new_chat_member: { status: 'administrator' } } });
const to = chat => calls.filter(c => String(c.body.chat_id) === String(chat));
const sig = (tg, r) => crypto.createHmac('sha256', SHARED).update(`link|${tg}|${r}`).digest('hex').slice(0, 16);
const app = b => fetch(W + '/app', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(r => r.json());
const REAL = ['@NksTETpaper1', '@NKsMahaTET2MS', '@NKsTET2SS'];
try {
  await pm(STRANGER, '/start'); await cb(STRANGER, 'p:tet1-mr');
  await hook({ inline_query: { id: 'i1', from: { id: STRANGER }, query: '' } });
  ok(calls.length === 0, 'a stranger gets nothing (private, buttons, inline)');
  await added(-7777, STRANGER);
  await hook({ message: { from: { id: STRANGER }, chat: { id: -7777, type: 'supergroup' }, text: '/settime 9' } });
  ok(calls.length === 0, "a group the owner did not add: the bot does nothing");
  await pm(OWNER, '/start'); await cb(OWNER, 'p:tet1-mr');
  ok(to(OWNER).length >= 2, 'the owner gets the bot as usual');
  await added(-4242, OWNER);
  ok(to(-4242).length === 1, "the owner's test group: welcome");
  // the test channel's id is captured (a post in it) and shown by /whereami
  await hook({ channel_post: { chat: { id: TESTCH, type: 'channel', title: 'NKs Test' }, text: 'hi' } });
  await pm(OWNER, '/whereami');
  const wa = to(OWNER).slice(-1)[0]?.body.text || '';
  ok(wa.includes(String(TESTCH)) && wa.includes('NKs Test') && wa.includes('-4242') && !wa.includes('-7777'), '/whereami shows the test channel id and the owner group', wa);
  await pm(STRANGER, '/whereami'); ok(!to(STRANGER).length, '/whereami is owner-only');
  // /testpost
  let n = calls.length; await pm(OWNER, '/testpost morning');
  let s = calls.slice(n);
  ok(!s.some(c => c.method === 'sendPoll') && s.filter(c => String(c.body.chat_id) === String(TESTCH)).length === 1, '/testpost morning: one daily test card (the first course only), to the test channel', s.map(c => c.method + '>' + c.body.chat_id).join(' '));
  ok(!calls.some(c => REAL.includes(c.body.chat_id)), 'the 3 real channels get nothing');
  ok(s.some(c => String(c.body.chat_id) === String(OWNER) && /20 गुणांची मोफत चाचणी तयार/.test(c.body.text || '')), '/testpost morning: the daily test card to the owner too');
  for (const k of ['card', 'saturday', 'monday']) { n = calls.length; await pm(OWNER, '/testpost ' + k); s = calls.slice(n); ok(s.some(c => String(c.body.chat_id) === String(TESTCH)) && !s.some(c => REAL.includes(c.body.chat_id)) && /sent [1-9]/.test(s.slice(-1)[0]?.body.text || ''), `/testpost ${k}: to the test channel only`, s.map(c => c.method + '>' + c.body.chat_id).join(' ')); }
  n = calls.length; await pm(OWNER, '/testpost group'); await pm(OWNER, '/testpost group');
  ok(calls.slice(n).filter(c => String(c.body.chat_id) === '-4242' && /sendPhoto|sendMessage/.test(c.method)).length === 2, '/testpost group: the card in the owner group now (again on request)');
  // REWARD_GRANT=off: counted in D1, Render never called
  const ref = (await app({ event: 'ref', code: 'OWN111' })).ref_code;
  await pm(FRIEND, '/start r_' + ref);
  const i1 = await app({ event: 'install', tg: String(FRIEND), r: ref, k: sig(String(FRIEND), ref), code: 'FRN222' });
  await app({ event: 'test', tg: String(FRIEND), r: ref, k: sig(String(FRIEND), ref), code: 'FRN222' });
  const f = await fetch(W + '/funnel', { headers: { 'x-admin-key': 'adm' } }).then(r => r.json());
  ok(i1.ok && (f.rewards || []).some(r => r.why === 'join' && r.status === 'test') && beCalls.length === 0, 'REWARD_GRANT=off: the reward is counted ("test") and Render gets no call', JSON.stringify(f.rewards) + ' be:' + beCalls.length);
  // the cron in test mode: channel posts to the test channel only
  const day = new Date(Date.now() + 19800000 + 864e5).toISOString().slice(0, 10), at8 = Date.parse(day + 'T00:00:00Z') - 19800000 + 8 * 36e5 + 60e3;
  n = calls.length; await fetch(W + '/tick', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-admin-key': 'adm' }, body: JSON.stringify({ now: at8 }) });
  s = calls.slice(n);
  ok(s.some(c => String(c.body.chat_id) === String(TESTCH)) && !s.some(c => REAL.includes(c.body.chat_id)) && s.some(c => String(c.body.chat_id) === '-4242') && !s.some(c => String(c.body.chat_id) === '-7777'), 'cron 8 am in test mode: test channel + owner group only', s.map(c => c.body.chat_id).join(','));
} catch (e) { fail++; console.log('FAIL (error)', e.stack); }
finally { wr.kill(); tgSrv.close(); beSrv.close(); try { fs.unlinkSync(path.join(DIR, '.dev.vars')); } catch { /* gone */ } console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0); }
