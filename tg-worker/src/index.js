// 📨 Telegram funnel bot (owner 2026-12-09) — one bot @NKsEduOrbitBot for every exam course, one channel per course.
// Cloudflare Worker + D1 (nks-tg) + KV (CARDS). Questions come only from the engine pack (tools/engine-pack/tg-week.cjs
// writes them here); the bot never makes a question. Render is called only for a reward (POST /api/tg/reward).
//   POST /webhook        Telegram updates (X-Telegram-Bot-Api-Secret-Token = TG_WEBHOOK_SECRET)
//   POST /app            the app's reports: install | test | paid | maha (signed tg link) and ref (an app-only sharer)
//   GET  /funnel         Admin › 📊 Telegram funnel (x-admin-key when ADMIN_KEY is set)
//   POST /admin/setup    sets the webhook with the token kept here (x-admin-key)
//   POST /tick {now}     one cron run at a chosen time (x-admin-key) — the tests' time travel
//   cron every minute    plans each IST hour once (groups, channels, follow-ups), then sends a few from the queue
import { T, langOf, LETTERS } from './texts.js';
import PAGE from '../web/test.html';   // 📝 the free 20-mark test (Mini App + plain web page), wrangler [[rules]] Text

const IST = 19800000, DAY = 864e5, HOUR = 36e5;
const KEY_RX = /^[a-z0-9]{2,12}-[a-z]{2,5}$/, CODE_RX = /^[A-Z0-9]{3,20}$/, TG_RX = /^\d{3,15}$/;
const esc = s => String(s ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const clean = (s, n) => String(s ?? '').replace(/[<>"'`\\]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
export function ist(ms) {
  const d = new Date(ms + IST);
  return { h: d.getUTCHours(), dow: d.getUTCDay(), date: d.getUTCDate(), day: d.toISOString().slice(0, 10), ym: d.toISOString().slice(0, 7).replace('-', '') };
}
const ymdOf = ms => ist(ms).day.replace(/-/g, '');

// ── Telegram ──
let _calls = 0;   // fetches this run (the free plan allows 50 a run)
async function tg(env, method, body) {
  if (env.BOT_OFF === '1') return { ok: false, off: true };
  _calls++;
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
  const r = await fetch(`${env.TG_API}/bot${env.TG_TOKEN}/${method}`, isForm ? { method: 'POST', body } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch { /* not json */ }
  j.status = r.status;
  return j;
}
const say = (env, chat, text, markup) => tg(env, 'sendMessage', { chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true, ...(markup ? { reply_markup: markup } : {}) });
// a PNG card from KV (sent once as a file, later by its Telegram file_id); null = no such card
async function sendCard(env, chat, key, caption, markup) {
  const known = await env.DB.prepare('SELECT file_id FROM card_ids WHERE key = ?').bind(key).first();
  if (known) return tg(env, 'sendPhoto', { chat_id: chat, photo: known.file_id, caption, parse_mode: 'HTML', ...(markup ? { reply_markup: markup } : {}) });
  const buf = env.CARDS ? await env.CARDS.get(key, 'arrayBuffer') : null;
  if (!buf) return null;
  const fd = new FormData();
  fd.append('chat_id', String(chat)); fd.append('caption', caption); fd.append('parse_mode', 'HTML');
  if (markup) fd.append('reply_markup', JSON.stringify(markup));
  fd.append('photo', new Blob([buf], { type: 'image/jpeg' }), key.replace(/[^a-z0-9]+/gi, '-') + '.jpg');
  const j = await tg(env, 'sendPhoto', fd);
  const fid = j?.result?.photo?.slice?.(-1)?.[0]?.file_id;
  if (fid) await env.DB.prepare('INSERT OR REPLACE INTO card_ids (key, file_id) VALUES (?, ?)').bind(key, fid).run();
  return j;
}
const blockedRes = j => j && (j.status === 403 || j.error_code === 403);

// ── links ──
const bot = env => env.BOT_USERNAME || 'NKsEduOrbitBot';
const deep = (env, p) => `https://t.me/${bot(env)}?start=${p}`;
async function hmac(env, text) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.TG_SHARED_SECRET || ''), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const s = new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(text)));
  return [...s].map(b => b.toString(16).padStart(2, '0')).join('');
}
// the same signature as Render's utils/tgLink.js: only a link the bot gave carries a valid k
export const linkSig = async (env, tgId, r) => (await hmac(env, `link|${tgId}|${r}`)).slice(0, 16);
const play = (env, ref) => `https://play.google.com/store/apps/details?id=${env.PLAY_ID || 'com.nkseduorbit.student'}&referrer=${encodeURIComponent(ref)}`;
async function refOf(env, u) {   // the r sent in the Play link: who brought this person ('' = nobody)
  if (u.ref_by) { const x = await env.DB.prepare('SELECT ref_code FROM users WHERE tg = ?').bind(u.ref_by).first(); if (x) return x.ref_code; }
  if (u.grp) return 'g' + Math.abs(Number(u.grp) || 0).toString(36).slice(0, 11);
  return '';
}
async function appLink(env, u) {
  const r = await refOf(env, u), course = u.course || 'tet1-mr';
  return { url: play(env, `utm_source=telegram&course=${course}&tg=${u.tg}&r=${r}&k=${await linkSig(env, u.tg, r)}`), days: r ? 3 : 2 };
}
const channelApp = (env, course) => play(env, `utm_source=telegram&course=${course}`);

// ── data ──
const rnd = n => { const a = new Uint8Array(n); crypto.getRandomValues(a); return [...a].map(b => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join(''); };
const getUser = (env, tgId) => env.DB.prepare('SELECT * FROM users WHERE tg = ?').bind(tgId).first();
async function makeUser(env, tgId, name, now, fields = {}) {
  for (let i = 0; i < 5; i++) {
    try {
      await env.DB.prepare('INSERT INTO users (tg, name, ref_code, started_at, last_active, course, ref_by, grp, src, is_new, code, installed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(tgId, clean(name, 30), rnd(6), now, now, fields.course || '', fields.ref_by || 0, fields.grp || '', fields.src || '', fields.is_new ? 1 : 0, fields.code || '', fields.installed_at || 0).run();
      return getUser(env, tgId);
    } catch (e) {
      const x = await getUser(env, tgId); if (x) return x;   // made at the same moment
      if (!/UNIQUE/i.test(String(e?.message))) throw e;      // a ref_code clash: try another
    }
  }
  throw new Error('no ref code');
}
const set = (env, tgId, f) => { const k = Object.keys(f); return env.DB.prepare(`UPDATE users SET ${k.map(x => `${x} = ?`).join(', ')} WHERE tg = ?`).bind(...k.map(x => f[x]), tgId).run(); };
async function courses(env) { return (await env.DB.prepare('SELECT key, label, lang FROM courses WHERE active = 1 ORDER BY ord, key').all()).results || []; }
async function courseLabel(env, key) { return (await env.DB.prepare('SELECT label FROM courses WHERE key = ?').bind(key).first())?.label || key; }
async function content(env, course, day) {
  const r = await env.DB.prepare('SELECT day, qs FROM daily WHERE course = ? AND day <= ? ORDER BY day DESC LIMIT 1').bind(course, day).first();
  if (!r) return null;
  try { return { day: r.day, qs: JSON.parse(r.qs) }; } catch { return null; }
}
async function introQs(env, course, day) {
  const r = await env.DB.prepare('SELECT qs FROM intro WHERE course = ? AND week <= ? ORDER BY week DESC LIMIT 1').bind(course, day).first();
  if (r) { try { const q = JSON.parse(r.qs); if (q.length) return q.slice(0, 5); } catch { /* bad row */ } }
  // no intro set: the latest days' questions
  const rows = (await env.DB.prepare('SELECT qs FROM daily WHERE course = ? AND day <= ? ORDER BY day DESC LIMIT 2').bind(course, day).all()).results || [];
  return rows.flatMap(x => { try { return JSON.parse(x.qs); } catch { return []; } }).slice(0, 5);
}
const answersText = (t, qs) => qs.map((q, i) => `<b>${i + 1}. ${esc(q.q)}</b>\n✔ ${t.ans}: <b>${LETTERS[q.a]}) ${esc(q.o[q.a])}</b>\n💡 ${t.why}: ${esc(q.why)}`).join('\n\n');
const questionsText = qs => qs.map((q, i) => `<b>${i + 1}. ${esc(q.q)}</b>\n${q.o.map((o, j) => `${LETTERS[j]}) ${esc(o)}`).join('\n')}`).join('\n\n');

// ── the private chat ──
// 📝 the Mini App: the worker's own /t, or WEBAPP_URL (nkseduorbit.in/tg-test at release) with ?api= this worker
let _origin = '';
function webAppUrl(env, course) {
  const api = env.PUBLIC_URL || _origin;
  return env.WEBAPP_URL ? `${env.WEBAPP_URL}?c=${course}&api=${encodeURIComponent(api)}` : `${api}/t?c=${course}`;
}
async function menu(env, u, extra = '') {
  const t = T(langOf(u.course)), a = await appLink(env, u);
  const rows = [[{ text: t.testBtn, web_app: { url: webAppUrl(env, u.course) } }], [{ text: t.appBtn, url: a.url }], [{ text: t.shareBtn, switch_inline_query: '' }], [{ text: t.change, callback_data: 'pk' }]];
  return say(env, u.tg, `${extra ? extra + '\n\n' : ''}${t.current(esc(await courseLabel(env, u.course)))}\n\n${t.testLine}`, { inline_keyboard: rows });
}
async function picker(env, chat, lang) {
  const list = await courses(env);
  return say(env, chat, T(lang).pick, { inline_keyboard: list.map(c => [{ text: c.label, callback_data: 'p:' + c.key }]) });
}
async function start(env, from, payload, now) {
  let u = await getUser(env, from.id);
  const p = String(payload || '');
  if (!u) {   // 🆕 a Telegram id seen for the first time: who brought them is kept once, never changed later
    const f = { is_new: 1 };
    if (/^r_[a-z0-9]{4,12}$/.test(p)) {
      let ref = await env.DB.prepare('SELECT tg, course, code FROM users WHERE ref_code = ?').bind(p.slice(2)).first();
      if (ref && ref.tg < 0 && ref.code) ref = (await env.DB.prepare('SELECT tg, course, code FROM users WHERE code = ? AND tg > 0').bind(ref.code).first()) || ref;
      if (ref && ref.tg !== from.id) Object.assign(f, { ref_by: ref.tg, src: 'r', course: ref.course || '' });
    } else if (/^g_-?\d{3,20}$/.test(p)) {
      const g = await env.DB.prepare("SELECT chat, course FROM groups WHERE chat = ? AND kind = 'group'").bind(p.slice(2)).first();
      if (g) Object.assign(f, { grp: g.chat, src: 'g', course: g.course });
    } else if (/^c_[a-z0-9-]{3,20}$/.test(p) && KEY_RX.test(p.slice(2))) Object.assign(f, { src: 'ch', course: p.slice(2), chosen: 1 });
    if (f.course && !(await env.DB.prepare('SELECT key FROM courses WHERE key = ?').bind(f.course).first())) f.course = '';
    u = await makeUser(env, from.id, from.first_name || '', now, f);
    if (!f.chosen && f.src !== 'g') { await set(env, u.tg, { course: '' }); u.course = ''; u._shown = f.course; }
  } else {
    await set(env, u.tg, { stopped: 0, last_active: now, name: clean(from.first_name || u.name, 30) });
    if (/^c_/.test(p) && !u.course && KEY_RX.test(p.slice(2))) { await set(env, u.tg, { course: p.slice(2) }); u.course = p.slice(2); }
  }
  // a short welcome → the paper (when not known) → the free 20-mark test (Mini App)
  const show = u.course || u._shown || (await courses(env))[0]?.key || 'tet1-mr', lang = langOf(show), t = T(lang);
  if (!u.course) return say(env, u.tg, `${t.hello(esc(clean(from.first_name, 30)))}\n\n${t.welcome}\n\n${t.pick}`, { inline_keyboard: (await courses(env)).map(c => [{ text: c.label, callback_data: 'p:' + c.key }]) });
  return menu(env, u, `${t.hello(esc(clean(from.first_name, 30)))}\n${t.welcome}`);
}
async function askIntro(env, u, qs, i) {
  const t = T(langOf(u.course)), q = qs[i];
  return say(env, u.tg, `${t.qHead(i + 1, qs.length, esc(q.s || ''))}\n\n${esc(q.q)}\n\n${q.o.map((o, j) => `${LETTERS[j]}) ${esc(o)}`).join('\n')}`,
    { inline_keyboard: [q.o.map((_, j) => ({ text: LETTERS[j], callback_data: `ia:${i}:${j}` }))] });
}
// the weak part: the subject with the most wrong answers (a tie: the first wrong), named with that question's lesson
function weakOf(qs, res) {
  const n = {}; let first = -1;
  res.forEach((ok, i) => { if (!ok) { const s = qs[i].s || ''; n[s] = (n[s] || 0) + 1; if (first < 0) first = i; } });
  if (first < 0) return '';
  const top = Object.keys(n).sort((a, b) => n[b] - n[a] || qs.findIndex((q, i) => !res[i] && q.s === a) - qs.findIndex((q, i) => !res[i] && q.s === b))[0];
  const q = qs.find((x, i) => !res[i] && x.s === top) || qs[first];
  return clean(`${q.s || ''}${q.l ? ' — ' + q.l : ''}`, 90);
}
async function onCallback(env, cq, now) {
  const data = String(cq.data || ''), from = cq.from;
  const ack = text => tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, ...(text ? { text } : {}) });
  if (cq.message?.chat?.type && cq.message.chat.type !== 'private') return ack();
  let u = await getUser(env, from.id);
  if (!u) { await ack(); return start(env, from, '', now); }
  await set(env, u.tg, { last_active: now });
  let t = T(langOf(u.course));
  if (data === 'pk') { await ack(); return picker(env, u.tg, langOf(u.course)); }
  if (data.startsWith('p:')) {
    const key = data.slice(2);
    const c = await env.DB.prepare('SELECT key, label FROM courses WHERE key = ? AND active = 1').bind(key).first();
    if (!c) return ack();
    await set(env, u.tg, { course: key }); u.course = key; t = T(langOf(key));
    await ack();
    return menu(env, u, t.picked(esc(c.label)));
  }
  if (data === 'it') {
    await ack();
    if (!u.course) return picker(env, u.tg, 'mr');
    if (u.intro_i >= 5) return menu(env, u, t.introUsed(esc(u.weak)));
    if (u.intro_i >= 0) { const qs = JSON.parse(u.intro_q || '[]'); if (qs[u.intro_i]) return askIntro(env, u, qs, u.intro_i); }
    const qs = await introQs(env, u.course, ist(now).day);
    if (!qs.length) return say(env, u.tg, t.introNone);
    await set(env, u.tg, { intro_q: JSON.stringify(qs), intro_i: 0, intro_res: '[]' });
    return askIntro(env, u, qs, 0);
  }
  if (data.startsWith('ia:')) {
    const [, si, sj] = data.split(':'), i = +si, j = +sj;
    if (u.intro_i !== i) return ack();   // an old button
    const qs = JSON.parse(u.intro_q || '[]'), res = JSON.parse(u.intro_res || '[]'), q = qs[i];
    if (!q || !(j >= 0 && j < q.o.length)) return ack();
    res[i] = j === q.a ? 1 : 0;
    const next = i + 1 >= qs.length ? 5 : i + 1;
    await set(env, u.tg, { intro_res: JSON.stringify(res), intro_i: next });
    await ack();
    await say(env, u.tg, `${res[i] ? t.right : t.wrong(`${LETTERS[q.a]}) ${esc(q.o[q.a])}`)}\n💡 ${esc(q.why)}`);
    if (next < 5) return askIntro(env, { ...u, intro_i: next }, qs, next);
    const score = res.reduce((a, b) => a + b, 0), weak = weakOf(qs, res);
    await set(env, u.tg, { weak });
    const a = await appLink(env, u);
    await say(env, u.tg, `${t.done(score, qs.length)}\n${weak ? t.weak(esc(weak)) : t.allRight}\n\n${t.appLine(a.days)}`,
      { inline_keyboard: [[{ text: t.appBtn, url: a.url }], [{ text: t.shareBtn, switch_inline_query: '' }]] });
    if (!u.daily_opt) return say(env, u.tg, t.dailyAsk, { inline_keyboard: [[{ text: t.dailyYes, callback_data: 'do:1' }, { text: t.dailyNo, callback_data: 'do:0' }]] });
    return;
  }
  if (data === 'do:1' || data === 'do:0') {
    await set(env, u.tg, { daily_opt: data === 'do:1' ? 1 : 0 }); await ack();
    return say(env, u.tg, data === 'do:1' ? t.dailyOn : t.dailyOff);
  }
  if (data.startsWith('da:')) {
    await ack();
    const c = await content(env, u.course, data.slice(3));
    return say(env, u.tg, c ? `${t.todayHead}\n\n${answersText(t, c.qs)}` : t.noToday);
  }
  return ack();
}
async function rewardCounts(env, tgId) {
  const r = await env.DB.prepare("SELECT SUM(why = 'join') AS n, SUM(CASE WHEN status = 'granted' THEN days ELSE 0 END) AS d, SUM(kind = 'maha' AND status = 'granted') AS m FROM rewards WHERE ben_tg = ? AND status <> 'refused'").bind(tgId).first();
  return { n: r?.n || 0, d: r?.d || 0, m: r?.m || 0 };
}
async function invite(env, u) {
  const t = T(langOf(u.course)), link = deep(env, 'r_' + u.ref_code), c = await rewardCounts(env, u.tg);
  const caption = t.invite(link, c.n, c.d, c.m), mk = { inline_keyboard: [[{ text: t.shareBtn, switch_inline_query: '' }]] };
  const j = await sendCard(env, u.tg, 'share:' + langOf(u.course), caption, mk);
  return j || say(env, u.tg, caption, mk);
}
async function onPrivate(env, m, now) {
  const text = String(m.text || '').trim(), from = m.from;
  const st = text.match(/^\/start(?:@\w+)?(?:\s+(\S+))?/);
  if (st) return start(env, from, st[1], now);
  const u = await getUser(env, from.id);
  if (!u) return start(env, from, '', now);
  await set(env, u.tg, { last_active: now });
  const t = T(langOf(u.course));
  if (/^(\/stop(@\w+)?|stop|थांबवा|थांबा|बंद)$/i.test(text)) {
    await set(env, u.tg, { stopped: 1, daily_opt: 0 });
    await env.DB.prepare('DELETE FROM outbox WHERE tg = ?').bind(u.tg).run();
    return say(env, u.tg, t.stopped);
  }
  if (/^\/invite/.test(text)) return invite(env, u);
  if (testIds(env).includes(String(u.tg)) && /^\/(whereami|testpost)/.test(text)) return testCommand(env, u, text, now);
  if (/^\/daily/.test(text)) return say(env, u.tg, t.dailyAsk, { inline_keyboard: [[{ text: t.dailyYes, callback_data: 'do:1' }, { text: t.dailyNo, callback_data: 'do:0' }]] });
  if (/^\/paper/.test(text)) return picker(env, u.tg, langOf(u.course));
  if (!u.course) return picker(env, u.tg, 'mr');
  return menu(env, u, t.help);
}

// ── 🧪 TEST MODE (owner's live test, env): TEST_IDS = the only Telegram ids the bot answers (private chat) and whose
// groups it acts in; TEST_CHANNEL = the only channel it posts to; REWARD_GRANT=off = rewards counted here, never sent to
// Render. Channels are noted whenever the bot sees them (my_chat_member / channel_post) so /whereami can show their ids.
const testIds = env => String(env.TEST_IDS || '').split(',').map(s => s.trim()).filter(Boolean);
const rewardsOff = env => String(env.REWARD_GRANT || '').toLowerCase() === 'off';
async function seeChannel(env, chat, now) {
  if (!chat || chat.type !== 'channel') return;
  await env.DB.prepare("INSERT INTO groups (chat, kind, title, active, added_at) VALUES (?, 'channel', ?, 1, ?) ON CONFLICT(chat) DO UPDATE SET title = excluded.title").bind(String(chat.id), clean(chat.title, 60), now).run();
}
async function testGate(env, up, now) {
  const ids = testIds(env); if (!ids.length) return true;
  const ok = id => ids.includes(String(id));
  if (up.channel_post || up.chat_member) return true;   // only notes the channel / counts a join; nothing is sent
  if (up.my_chat_member) {
    if (up.my_chat_member.chat?.type === 'channel') return true;   // the channel id is noted (for /whereami)
    if (ok(up.my_chat_member.from?.id)) return true;              // a group the owner added the bot to
    return false;
  }
  if (up.message) {
    const c = up.message.chat;
    if (c?.type === 'private') return ok(up.message.from?.id);
    const g = await env.DB.prepare("SELECT admin_tg FROM groups WHERE chat = ? AND kind = 'group'").bind(String(c?.id)).first();
    return !!g && ok(g.admin_tg);
  }
  if (up.callback_query) return ok(up.callback_query.from?.id);
  if (up.inline_query) return ok(up.inline_query.from?.id);
  return false;
}
async function testCommand(env, u, text, now) {
  if (/^\/whereami/.test(text)) {
    const rows = (await env.DB.prepare('SELECT chat, kind, title, active FROM groups ORDER BY kind, added_at').all()).results || [];
    return say(env, u.tg, `🧪 TEST MODE\nतुमचा id: <code>${u.tg}</code>\nTEST_CHANNEL: <code>${esc(env.TEST_CHANNEL || '-')}</code> · REWARD_GRANT: ${rewardsOff(env) ? 'off' : 'on'}\n\n${rows.map(r => `${r.kind === 'channel' ? '📢' : '👥'} <code>${esc(r.chat)}</code> ${esc(r.title)}${r.active ? '' : ' (off)'}`).join('\n') || 'अजून कोणताही channel / group दिसला नाही — channel मध्ये एक post टाका.'}`);
  }
  const kind = (text.split(/\s+/)[1] || '').toLowerCase();
  const map = { morning: ['ch_polls', 'daily'], card: ['ch_card'], saturday: ['ch_sat', 'sat'], monday: ['ch_mon', 'mon'], group: ['grp'] }[kind];
  if (!map) return say(env, u.tg, '/testpost morning | card | saturday | monday | group');
  const q = (chat, tg, k, data) => env.DB.prepare('INSERT INTO outbox (chat, tg, kind, capped, prio, data, due) VALUES (?, ?, ?, 0, 0, ?, ?)').bind(String(chat), tg, k, JSON.stringify(data), now).run();
  for (const k of map) {
    if (k.startsWith('ch_')) for (const [key, ch] of channels(env)) await q(ch, 0, k, { course: key });
    else if (k === 'grp') for (const g of (await env.DB.prepare("SELECT chat, course FROM groups WHERE kind = 'group' AND active = 1 AND admin_tg = ?").bind(u.tg).all()).results || []) await q(g.chat, 0, 'grp', { course: g.course, force: 1 });
    else await q(u.tg, u.tg, k, {});
  }
  const r = await drain(env, now);
  return say(env, u.tg, `🧪 /testpost ${kind}: sent ${r.sent || 0}, skipped ${r.skip || 0}, failed ${(r.fail || 0) + (r.blocked || 0)}${channels(env).length ? '' : ' · (TEST_CHANNEL नाही: channel posts बंद)'}`);
}

// ── groups (an admin adds the bot) ──
async function isGroupAdmin(env, chat, from) {
  const g = await env.DB.prepare('SELECT admin_tg FROM groups WHERE chat = ?').bind(String(chat)).first();
  if (g && g.admin_tg === from.id) return true;
  const j = await tg(env, 'getChatMember', { chat_id: chat, user_id: from.id });
  return ['creator', 'administrator'].includes(j?.result?.status);
}
async function onGroup(env, m, now) {
  const text = String(m.text || '').trim(), chat = m.chat;
  const cm = text.match(/^\/(\w+)(?:@(\w+))?(?:\s+(.*))?$/);
  if (!cm || (cm[2] && cm[2].toLowerCase() !== bot(env).toLowerCase())) return;
  const g = await env.DB.prepare('SELECT * FROM groups WHERE chat = ?').bind(String(chat.id)).first();
  const t = T(langOf(g?.course));
  if (!['settime', 'paper', 'stop', 'start'].includes(cm[1])) return;
  if (!g) await addGroup(env, chat, m.from, now, false);
  if (cm[1] === 'start') return say(env, chat.id, t.gWelcome(bot(env)));
  if (!(await isGroupAdmin(env, chat.id, m.from))) return say(env, chat.id, t.gAdmin);
  if (cm[1] === 'settime') {
    const h = Number(String(cm[3] || '').trim());
    if (!(Number.isInteger(h) && h >= 0 && h <= 23) || !String(cm[3] || '').trim()) return say(env, chat.id, t.gTimeBad);
    await env.DB.prepare('UPDATE groups SET hour = ?, active = 1 WHERE chat = ?').bind(h, String(chat.id)).run();
    return say(env, chat.id, t.gTime(h));
  }
  if (cm[1] === 'paper') {
    const list = await courses(env), want = String(cm[3] || '').trim().toLowerCase();
    const c = list.find(x => x.key === want);
    if (!c) return say(env, chat.id, `${t.gPaperList}\n${list.map(x => `/paper ${x.key} — ${esc(x.label)}`).join('\n')}`);
    await env.DB.prepare('UPDATE groups SET course = ? WHERE chat = ?').bind(c.key, String(chat.id)).run();
    return say(env, chat.id, T(c.lang).gPaper(esc(c.label)));
  }
  if (cm[1] === 'stop') {
    await env.DB.prepare('UPDATE groups SET active = 0 WHERE chat = ?').bind(String(chat.id)).run();
    await env.DB.prepare('DELETE FROM outbox WHERE chat = ?').bind(String(chat.id)).run();
    return say(env, chat.id, t.gStop);
  }
}
async function addGroup(env, chat, from, now, welcome = true) {
  const adder = from ? await getUser(env, from.id) : null;
  const course = adder?.course || (await courses(env))[0]?.key || 'tet1-mr';
  await env.DB.prepare("INSERT INTO groups (chat, kind, title, admin_tg, course, hour, active, added_at) VALUES (?, 'group', ?, ?, ?, 8, 1, ?) ON CONFLICT(chat) DO UPDATE SET active = 1, title = excluded.title")
    .bind(String(chat.id), clean(chat.title, 60), from?.id || 0, course, now).run();
  if (welcome) await say(env, chat.id, T(langOf(course)).gWelcome(bot(env)));
}
// 📢 a group's own invite link to its course's channel: joins through it are counted for that group (chat_member)
async function groupInvite(env, g) {
  if (g.inv) return g.inv;
  const ch = Object.fromEntries(channels(env))[g.course]; if (!ch) return '';
  const j = await tg(env, 'createChatInviteLink', { chat_id: ch, name: ('g' + g.chat).slice(0, 32) });
  const link = j?.result?.invite_link || '';
  if (link) await env.DB.prepare('UPDATE groups SET inv = ? WHERE chat = ?').bind(link, g.chat).run();
  return link;
}
async function onChannelJoin(env, cm, now) {
  const chat = cm.chat, was = cm.old_chat_member?.status, is = cm.new_chat_member?.status;
  if (chat?.type !== 'channel' || !['left', 'kicked'].includes(was) || !['member', 'restricted'].includes(is)) return;
  await env.DB.prepare("INSERT INTO groups (chat, kind, title, active, added_at, ch_joins) VALUES (?, 'channel', ?, 1, ?, 1) ON CONFLICT(chat) DO UPDATE SET ch_joins = ch_joins + 1").bind(String(chat.id), clean(chat.title, 60), now).run();
  const name = String(cm.invite_link?.name || '');
  if (/^g-?\d{3,20}$/.test(name)) await env.DB.prepare("UPDATE groups SET ch_joins = ch_joins + 1 WHERE chat = ? AND kind = 'group'").bind(name.slice(1)).run();
}
async function onMember(env, mc, now) {
  const chat = mc.chat, st = mc.new_chat_member?.status;
  if (chat.type === 'channel') {   // a channel the bot was made admin of: kept so the owner can read its id (GET /admin/channels)
    return env.DB.prepare("INSERT INTO groups (chat, kind, title, admin_tg, active, added_at) VALUES (?, 'channel', ?, ?, ?, ?) ON CONFLICT(chat) DO UPDATE SET title = excluded.title, active = excluded.active")
      .bind(String(chat.id), clean(chat.title, 60), mc.from?.id || 0, st === 'administrator' ? 1 : 0, now).run();
  }
  if (!['group', 'supergroup'].includes(chat.type)) return;
  if (['member', 'administrator'].includes(st)) return addGroup(env, chat, mc.from, now, !['member', 'administrator'].includes(mc.old_chat_member?.status));
  if (['left', 'kicked'].includes(st)) return env.DB.prepare('UPDATE groups SET active = 0 WHERE chat = ?').bind(String(chat.id)).run();
}
// 📤 inline share: the user's own card + link
async function onInline(env, iq, now) {
  let u = await getUser(env, iq.from.id);
  if (!u) u = await makeUser(env, iq.from.id, iq.from.first_name || '', now, {});   // a sharer, not a new friend
  const lang = langOf(u.course), t = T(lang), link = deep(env, 'r_' + u.ref_code), label = u.course ? await courseLabel(env, u.course) : 'MAHATET';
  const mk = { inline_keyboard: [[{ text: t.startBtn, url: link }]] }, cap = t.shareCap(link, esc(label));
  const fid = (await env.DB.prepare('SELECT file_id FROM card_ids WHERE key = ?').bind('share:' + lang).first())?.file_id;
  const result = fid
    ? { type: 'photo', id: 's' + lang, photo_file_id: fid, caption: cap, parse_mode: 'HTML', reply_markup: mk }
    : { type: 'article', id: 's' + lang, title: t.shareTitle, description: label, input_message_content: { message_text: cap, parse_mode: 'HTML', disable_web_page_preview: true }, reply_markup: mk };
  return tg(env, 'answerInlineQuery', { inline_query_id: iq.id, results: [result], cache_time: 300, is_personal: true });
}

// ── 🎁 rewards (counted only for a new Telegram id that also gave a test in the app) ──
const REWARD_DAYS = { join: 2, paid: 30, top: 30 };
async function benOf(env, f) {   // who earns for this friend: the person who brought them, else the group's admin
  if (f.ref_by) return { tg: f.ref_by, via: 'r' };
  if (f.grp) { const g = await env.DB.prepare('SELECT admin_tg FROM groups WHERE chat = ?').bind(f.grp).first(); if (g?.admin_tg) return { tg: g.admin_tg, via: 'g' }; }
  return null;
}
async function addReward(env, r, now) {
  // REWARD_GRANT=off (live test): counted here as 'test', never sent to Render (not even later)
  return env.DB.prepare('INSERT OR IGNORE INTO rewards (rid, ben_tg, kind, days, why, via, friend_tg, friend_code, at, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(r.rid, r.ben, r.kind, r.days || 0, r.why, r.via || 'r', r.friend_tg || 0, r.friend_code || '', now, rewardsOff(env) ? 'test' : 'pending').run();
}
async function friendEarned(env, f, why, now) {
  if (!f.is_new || !f.code) return;
  const b = await benOf(env, f); if (!b || b.tg === f.tg) return;
  const ben = await getUser(env, b.tg);
  if (ben?.code && ben.code === f.code) return;   // 🛡 the same account on both sides
  if (why === 'join') {
    await addReward(env, { rid: `join_${f.tg}`, ben: b.tg, kind: 'days', days: REWARD_DAYS.join, why: 'join', via: b.via, friend_tg: f.tg, friend_code: f.code }, now);
    const n = (await env.DB.prepare("SELECT COUNT(*) AS n FROM rewards WHERE ben_tg = ? AND why = 'join' AND status <> 'refused'").bind(b.tg).first())?.n || 0;
    if (n > 0 && n % 5 === 0) await addReward(env, { rid: `five_${b.tg}_${n / 5}`, ben: b.tg, kind: 'maha', why: 'five', via: b.via, friend_tg: f.tg, friend_code: f.code }, now);
  }
  if (why === 'paid') await addReward(env, { rid: `paid_${f.tg}`, ben: b.tg, kind: 'days', days: REWARD_DAYS.paid, why: 'paid', via: b.via, friend_tg: f.tg, friend_code: f.code }, now);
  await grant(env, b.tg, now);
}
// sends the person's waiting rewards to Render (only now is Render touched) and tells them in the bot
async function grant(env, benTg, now, limit = 5) {
  const ben = await getUser(env, benTg);
  if (rewardsOff(env) || !ben?.code || !env.BACKEND_URL || !env.TG_SHARED_SECRET) return 0;
  const list = (await env.DB.prepare("SELECT * FROM rewards WHERE ben_tg = ? AND status = 'pending' ORDER BY at LIMIT ?").bind(benTg, limit).all()).results || [];
  let n = 0;
  for (const r of list) {
    let status = 0, j = {};
    try {
      const res = await fetch(env.BACKEND_URL.replace(/\/+$/, '') + '/api/tg/reward', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Tg-Key': env.TG_SHARED_SECRET },
        body: JSON.stringify({ rid: r.rid, code: ben.code, kind: r.kind, days: r.days, why: r.why, friend_code: r.friend_code, friend_tg: String(r.friend_tg || '') }) });
      status = res.status; j = await res.json().catch(() => ({}));
    } catch { status = 0; }
    if (status === 200) {
      await env.DB.prepare("UPDATE rewards SET status = 'granted', done_at = ? WHERE rid = ?").bind(now, r.rid).run(); n++;
      if (ben.tg > 0 && !ben.stopped && !ben.blocked && !j.dup) {
        const t = T(langOf(ben.course)), fr = r.friend_tg ? clean((await getUser(env, r.friend_tg))?.name, 30) : '';
        const msg = r.why === 'join' ? t.rJoin(esc(fr), r.via === 'g') : r.why === 'five' ? t.rFive : r.why === 'paid' ? t.rPaid(esc(fr)) : t.rTop;
        const s = await say(env, ben.tg, msg); if (blockedRes(s)) await set(env, ben.tg, { blocked: 1 });
      }
    } else if (status === 409 || status === 400) {
      await env.DB.prepare("UPDATE rewards SET status = 'refused', note = ?, done_at = ? WHERE rid = ?").bind(clean(j.message, 60), now, r.rid).run();
    } // 404 (no such account yet), 5xx, offline: stays pending, tried again later
  }
  return n;
}

// ── the app's reports (a phone → this worker, never Render) ──
async function onApp(env, b, now) {
  const ev = String(b.event || ''), code = String(b.code || '').toUpperCase();
  if (ev === 'ref') {   // 📤 Profile › मित्रांना पाठवा for someone who did not come from Telegram: their own link
    if (!CODE_RX.test(code)) return [400, { error: 'bad request' }];
    let u = await env.DB.prepare('SELECT * FROM users WHERE code = ? ORDER BY tg DESC LIMIT 1').bind(code).first();
    if (!u) u = await makeUser(env, -(now * 1000 + Math.floor(Math.random() * 1000)), clean(b.name, 30), now, { code, installed_at: now, course: KEY_RX.test(String(b.course || '')) ? b.course : '' });
    return [200, { ok: true, ref_code: u.ref_code, link: deep(env, 'r_' + u.ref_code) }];
  }
  const tgId = String(b.tg || ''), r = String(b.r || '').toLowerCase();
  if (!['install', 'test', 'paid', 'maha'].includes(ev) || !TG_RX.test(tgId) || !CODE_RX.test(code)) return [400, { error: 'bad request' }];
  if (!env.TG_SHARED_SECRET || String(b.k || '') !== await linkSig(env, tgId, r)) return [403, { error: 'bad link' }];
  const u = await getUser(env, Number(tgId));
  if (!u) return [404, { error: 'unknown' }];
  if (u.code && u.code !== code) return [409, { error: 'other account' }];   // one Telegram id = one app account
  const f = { last_active: now };
  if (!u.code) {
    const other = await env.DB.prepare('SELECT tg FROM users WHERE code = ? AND tg > 0 AND tg <> ?').bind(code, u.tg).first();
    if (other) return [409, { error: 'code used' }];
    f.code = code; u.code = code;
    // an app-only sharer's row with this code: its friends and rewards move to this Telegram id
    const syn = await env.DB.prepare('SELECT tg FROM users WHERE code = ? AND tg < 0').bind(code).first();
    if (syn) {
      await env.DB.prepare('UPDATE rewards SET ben_tg = ? WHERE ben_tg = ?').bind(u.tg, syn.tg).run();
      await env.DB.prepare('UPDATE users SET ref_by = ? WHERE ref_by = ?').bind(u.tg, syn.tg).run();
    }
  }
  if (!u.installed_at) f.installed_at = now;
  if (KEY_RX.test(String(b.course || '')) && !u.course) f.course = b.course;
  const fu = Date.parse(b.free_until || ''); if (Number.isFinite(fu)) f.free_until = fu;
  let earned = '';
  if (ev === 'test' && !u.test_at) { f.test_at = now; earned = 'join'; }
  if (ev === 'paid' && !u.paid_at) { f.paid_at = now; earned = 'paid'; }
  if (ev === 'maha') {
    const w = String(b.week || '');
    if (/^\d{8}$/.test(w)) Object.assign(f, { maha_at: u.maha_at || now, maha_week: w, maha_score: Math.max(0, Math.round(+b.score || 0)), maha_total: Math.max(0, Math.round(+b.total || 0)), maha_rank: Math.max(0, Math.round(+b.rank || 0)), maha_of: Math.max(0, Math.round(+b.of || 0)) });
  }
  await set(env, u.tg, f);
  Object.assign(u, f);
  if (ev === 'install') await grant(env, u.tg, now);   // rewards that waited for this person's app account
  if (earned) await friendEarned(env, u, earned, now);
  return [200, { ok: true, ref_code: u.ref_code, link: deep(env, 'r_' + u.ref_code) }];
}

// ── the cron: plan each IST hour once, then send a few ──
async function once(env, k, now) { return ((await env.DB.prepare('INSERT OR IGNORE INTO ticks (k, at) VALUES (?, ?)').bind(k, now).run()).meta?.changes || 0) > 0; }
const ACTIVE = 'stopped = 0 AND blocked = 0 AND tg > 0';
async function enqueueUsers(env, kind, prio, where, binds, now, mark) {
  await env.DB.prepare(`INSERT INTO outbox (chat, tg, kind, capped, prio, due) SELECT CAST(tg AS TEXT), tg, ?, 1, ?, ? FROM users WHERE ${ACTIVE} AND course <> '' AND ${where}`).bind(kind, prio, now, ...binds).run();
  if (mark) await env.DB.prepare(`UPDATE users SET ${mark} = ? WHERE ${ACTIVE} AND course <> '' AND ${where}`).bind(now, ...binds).run();
}
// test mode: every channel post goes to TEST_CHANNEL only (no TEST_CHANNEL = no channel posts at all); the real channels get nothing
function channels(env) {
  let list = []; try { list = Object.entries(JSON.parse(env.CHANNELS || '{}')).filter(([k, v]) => KEY_RX.test(k) && v); } catch { list = []; }
  if (testIds(env).length) return env.TEST_CHANNEL ? list.map(([k]) => [k, env.TEST_CHANNEL]) : [];
  return list;
}
async function plan(env, now) {
  const z = ist(now);
  if (!(await once(env, `h:${z.day}:${z.h}`, now))) return false;
  const q = (chat, kind, prio, data = {}) => env.DB.prepare('INSERT INTO outbox (chat, tg, kind, capped, prio, data, due) VALUES (?, 0, ?, 0, ?, ?, ?)').bind(chat, kind, prio, JSON.stringify(data), now).run();
  // groups at their own hour, channels at fixed hours
  await env.DB.prepare("INSERT INTO outbox (chat, tg, kind, capped, prio, data, due) SELECT chat, 0, 'grp', 0, 0, json_object('course', course), ? FROM groups WHERE kind = 'group' AND active = 1 AND hour = ? AND last_day <> ?").bind(now, z.h, z.day).run();
  for (const [key, ch] of channels(env)) {
    if (z.h === 8) await q(ch, 'ch_polls', 0, { course: key });
    if (z.h === 18) await q(ch, 'ch_card', 0, { course: key });
    if (z.dow === 6 && z.h === 19) await q(ch, 'ch_sat', 0, { course: key });
    if (z.dow === 0 && z.h === 10) await q(ch, 'ch_sun', 0, { course: key });
    if (z.dow === 1 && z.h === 10) await q(ch, 'ch_mon', 0, { course: key });
  }
  // the people (daily 8 am for those who asked; the rest only 9 am – 9 pm)
  if (z.h === 8) await env.DB.prepare(`INSERT INTO outbox (chat, tg, kind, capped, prio, due) SELECT CAST(tg AS TEXT), tg, 'daily', 0, 5, ? FROM users WHERE ${ACTIVE} AND daily_opt = 1 AND course <> ''`).bind(now).run();
  if (z.h >= 9 && z.h <= 20) {
    await enqueueUsers(env, 'remind', 1, 'installed_at = 0 AND remind_at = 0 AND started_at <= ?', [now - DAY], now, 'remind_at');
    await enqueueUsers(env, 'freeend', 2, 'installed_at > 0 AND paid_at = 0 AND freeend_at = 0 AND free_until > ? AND free_until <= ?', [now, now + DAY], now, 'freeend_at');
    if (z.h === 12) await enqueueUsers(env, 'winback', 4, 'winback_at = 0 AND paid_at = 0 AND last_active < ?', [now - 7 * DAY], now, 'winback_at');
  }
  if (z.dow === 6 && z.h === 19) await enqueueUsers(env, 'sat', 3, '1 = 1', [], now);
  if (z.dow === 0 && z.h === 10) await enqueueUsers(env, 'sun', 3, '1 = 1', [], now);
  if (z.dow === 1 && z.h === 10) await enqueueUsers(env, 'mon', 3, '1 = 1', [], now);
  // 🥇 the month's number 1 (on the 1st, for last month)
  if (z.date === 1 && z.h === 10) await monthTop(env, now);
  // rewards that are still waiting (Render was asleep, the person had no app account yet)
  const waiting = (await env.DB.prepare("SELECT DISTINCT r.ben_tg AS b FROM rewards r JOIN users u ON u.tg = r.ben_tg WHERE r.status = 'pending' AND u.code <> '' LIMIT 5").all()).results || [];
  for (const w of waiting) await grant(env, w.b, now, 3);
  return true;
}
async function monthTop(env, now) {
  const d = new Date(now + IST); d.setUTCDate(1); d.setUTCHours(0, 0, 0, 0);
  const end = d.getTime() - IST, s = new Date(d); s.setUTCMonth(s.getUTCMonth() - 1);
  const startMs = s.getTime() - IST, ym = s.toISOString().slice(0, 7).replace('-', '');
  const top = await env.DB.prepare("SELECT ben_tg, COUNT(*) AS n, MIN(at) AS first FROM rewards WHERE why = 'join' AND status <> 'refused' AND at >= ? AND at < ? GROUP BY ben_tg ORDER BY n DESC, first ASC LIMIT 1").bind(startMs, end).first();
  if (!top) return;
  await addReward(env, { rid: `top_${ym}`, ben: top.ben_tg, kind: 'days', days: REWARD_DAYS.top, why: 'top' }, now);
  await grant(env, top.ben_tg, now);
}
async function weekTops(env, course, now) {
  const refs = (await env.DB.prepare("SELECT u.name AS name, COUNT(*) AS n FROM rewards r JOIN users u ON u.tg = r.ben_tg WHERE r.why = 'join' AND r.status <> 'refused' AND r.at >= ? AND u.course = ? GROUP BY r.ben_tg ORDER BY n DESC, MIN(r.at) ASC LIMIT 5").bind(now - 7 * DAY, course).all()).results || [];
  let maha = [];
  if (env.RANK_URL) {
    try { const j = await fetch(`${env.RANK_URL.replace(/\/+$/, '')}/rank?week=${ymdOf(now - DAY)}&course=${course}`).then(x => x.json()); _calls++; maha = Array.isArray(j.top) ? j.top.slice(0, 10) : []; } catch { maha = []; }
  }
  return { refs, maha };
}
async function deliver(env, row, now) {
  const data = JSON.parse(row.data || '{}');
  if (row.tg > 0) {   // a person
    const u = await getUser(env, row.tg);
    if (!u || u.stopped || u.blocked) return 'skip';
    if (row.capped) {
      const n = (await env.DB.prepare('SELECT COUNT(*) AS n FROM sent WHERE tg = ? AND capped = 1 AND at > ?').bind(u.tg, now - 7 * DAY).first())?.n || 0;
      if (n >= (Number(env.WEEK_CAP) || 3)) return 'cap';
    }
    if (row.kind === 'remind' && u.installed_at) return 'skip';
    if (row.kind === 'freeend' && u.paid_at) return 'skip';
    const t = T(langOf(u.course)), a = await appLink(env, u), app = { inline_keyboard: [[{ text: t.appBtn, url: a.url }]] };
    let j;
    if (row.kind === 'daily') {
      const c = await content(env, u.course, ist(now).day); if (!c) return 'skip';
      j = await say(env, u.tg, `${t.dailyHead}\n\n${questionsText(c.qs)}`, { inline_keyboard: [[{ text: t.dailyBtn, callback_data: 'da:' + c.day }]] });
    } else if (row.kind === 'remind') j = await say(env, u.tg, t.remind(esc(u.weak)), app);
    else if (row.kind === 'freeend') j = await say(env, u.tg, t.freeEnd, app);
    else if (row.kind === 'winback') j = await say(env, u.tg, t.winback(esc(u.weak)), app);
    else if (row.kind === 'sat') j = (await sendCard(env, u.tg, 'sat:' + langOf(u.course), t.sat, app)) || await say(env, u.tg, t.sat, app);
    else if (row.kind === 'sun') j = await say(env, u.tg, t.sun, app);
    else if (row.kind === 'mon') {
      const mine = u.maha_week === ymdOf(now - DAY) && u.maha_rank;
      j = await say(env, u.tg, `${mine ? t.monRank(u.maha_rank, u.maha_of, u.maha_score, u.maha_total) : t.monNo}${u.paid_at ? '' : '\n\n' + t.offer48}`, app);
    } else return 'skip';
    if (blockedRes(j)) { await set(env, u.tg, { blocked: 1 }); await env.DB.prepare('DELETE FROM outbox WHERE tg = ?').bind(u.tg).run(); return 'blocked'; }
    if (j?.status === 429) return 'later';
    if (j?.ok) await env.DB.prepare('INSERT INTO sent (tg, kind, capped, at) VALUES (?, ?, ?, ?)').bind(u.tg, row.kind, row.capped, now).run();
    return j?.ok ? 'sent' : 'fail';
  }
  // a group or a channel
  const course = data.course || 'tet1-mr', lang = langOf(course), t = T(lang), label = await courseLabel(env, course);
  let j;
  if (row.kind === 'grp') {
    const g = await env.DB.prepare('SELECT * FROM groups WHERE chat = ?').bind(row.chat).first();
    if (!g || !g.active || (g.last_day === ist(now).day && !data.force)) return 'skip';
    const c = await content(env, g.course, ist(now).day); if (!c) return 'skip';
    const link = deep(env, 'g_' + g.chat), lt = T(langOf(g.course)), mk = { inline_keyboard: [[{ text: lt.testBtn, url: link }]] };
    const inv = await groupInvite(env, g).catch(() => '');
    if (inv) mk.inline_keyboard.push([{ text: lt.chJoin, url: inv }]);
    j = (await sendCard(env, g.chat, `grp:${g.course}:${c.day}`, lt.gCap(bot(env), link), mk)) || await say(env, g.chat, `${lt.dailyHead}\n\n${questionsText(c.qs)}\n\n${lt.gCap(bot(env), link)}`, mk);
    if (j?.ok) await env.DB.prepare('UPDATE groups SET posts = posts + 1, last_day = ? WHERE chat = ?').bind(ist(now).day, g.chat).run();
  } else if (row.kind === 'ch_polls') {
    const c = await content(env, course, ist(now).day); if (!c) return 'skip';
    for (const q of c.qs) {
      j = await tg(env, 'sendPoll', { chat_id: row.chat, question: q.q.slice(0, 300), options: q.o.map(o => ({ text: String(o).slice(0, 100) })), type: 'quiz', correct_option_id: q.a, is_anonymous: true });
      if (!j?.ok) break;
    }
    if (j?.ok) j = await say(env, row.chat, t.chPollsHead, { inline_keyboard: [[{ text: t.testBtn, url: deep(env, 'c_' + course) }]] });
  } else if (row.kind === 'ch_card') {
    const n = Math.floor((now + IST) / DAY) % 7, mk = { inline_keyboard: [[{ text: t.testBtn, url: deep(env, 'c_' + course) }]] };
    j = (await sendCard(env, row.chat, `feat:${lang}:${n + 1}`, t.freeCard[n], mk)) || await say(env, row.chat, t.freeCard[n], mk);
  } else if (row.kind === 'ch_sat') {
    const mk = { inline_keyboard: [[{ text: t.appBtn, url: channelApp(env, course) }]] };
    j = (await sendCard(env, row.chat, 'sat:' + lang, t.chSat(esc(label)), mk)) || await say(env, row.chat, t.chSat(esc(label)), mk);
  } else if (row.kind === 'ch_sun') {
    j = await say(env, row.chat, t.chSun, { inline_keyboard: [[{ text: t.appBtn, url: channelApp(env, course) }]] });
  } else if (row.kind === 'ch_mon') {
    const w = await weekTops(env, course, now);
    const text = `${t.chMonHead} · ${esc(label)}\n\n<b>${t.chMaha}</b>\n${w.maha.length ? w.maha.map((p, i) => `${i + 1}. ${esc(clean(p.name, 24))}${p.district ? ', ' + esc(clean(p.district, 20)) : ''} — ${p.score}/${p.total}`).join('\n') : t.chNone}\n\n<b>${t.chRefs}</b>\n${w.refs.length ? w.refs.map((p, i) => `${i + 1}. ${esc(clean(p.name, 24))} — ${p.n}`).join('\n') : t.chNone}`;
    const mk = { inline_keyboard: [[{ text: t.shareBtn.replace(/^📤 /, '🤝 '), url: deep(env, 'c_' + course) }]] };
    const card = await sendCard(env, row.chat, `top:${course}:${ymdOf(now - DAY)}`, `${t.chMonHead} · ${esc(label)}`, null);
    j = await say(env, row.chat, text, mk);
    if (card && !card.ok) j = card;
  } else return 'skip';
  if (blockedRes(j) || (j?.status === 400 && /chat not found|kicked|not a member/i.test(j.description || ''))) {
    await env.DB.prepare('UPDATE groups SET active = 0 WHERE chat = ?').bind(row.chat).run(); return 'blocked';
  }
  if (j?.status === 429) return 'later';
  return j?.ok ? 'sent' : 'fail';
}
async function drain(env, now) {
  const max = Number(env.SEND_PER_RUN) || 40, out = { sent: 0, skip: 0, cap: 0, blocked: 0, fail: 0, later: 0 };
  while (_calls < max) {
    const row = await env.DB.prepare('SELECT * FROM outbox WHERE due <= ? ORDER BY prio, id LIMIT 1').bind(now).first();
    if (!row) break;
    let r;
    try { r = await deliver(env, row, now); } catch (e) { console.log('deliver', row.kind, e?.message); r = 'fail'; }
    if (r === 'later') { out.later++; break; }   // Telegram says slow down: the next run goes on
    await env.DB.prepare('DELETE FROM outbox WHERE id = ?').bind(row.id).run();
    out[r] = (out[r] || 0) + 1;
  }
  return out;
}
async function run(env, now) { _calls = 0; const planned = await plan(env, now); const sent = await drain(env, now); return { planned, ...sent, calls: _calls }; }

// ── 📝 the free 20-mark test (Mini App) — the page is static; marking + rank here from the signed initData ──
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
// Telegram's Web App check: secret = HMAC("WebAppData", token); hash = HMAC(secret, the sorted "k=v" lines without hash)
export async function verifyInit(env, initData, now = Date.now()) {
  try {
    const p = new URLSearchParams(String(initData || '')), hash = p.get('hash');
    if (!hash || !env.TG_TOKEN) return null;
    p.delete('hash');
    const dcs = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join('\n');
    const enc = new TextEncoder();
    const k1 = await crypto.subtle.importKey('raw', enc.encode('WebAppData'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const secret = await crypto.subtle.sign('HMAC', k1, enc.encode(env.TG_TOKEN));
    const k2 = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    if (hex(await crypto.subtle.sign('HMAC', k2, enc.encode(dcs))) !== hash) return null;
    const at = Number(p.get('auth_date')) * 1000;
    if (!(at > now - DAY && at < now + 5 * 60e3)) return null;   // a day at most
    const user = JSON.parse(p.get('user') || 'null');
    return user && Number.isInteger(user.id) && user.id > 0 ? user : null;
  } catch { return null; }
}
async function paperRow(env, course, day) {
  const r = await env.DB.prepare('SELECT day, qs FROM papers WHERE course = ? AND day <= ? ORDER BY day DESC LIMIT 1').bind(course, day).first();
  if (!r) return null;
  try { return { day: r.day, qs: JSON.parse(r.qs) }; } catch { return null; }
}
async function miniUser(env, body, now) {
  const tu = await verifyInit(env, body.initData, now);
  if (!tu) return [401, null];
  const ids = testIds(env); if (ids.length && !ids.includes(String(tu.id))) return [403, null];
  let u = await getUser(env, tu.id);
  if (!u) u = await makeUser(env, tu.id, tu.first_name || '', now, { is_new: 1 });
  return [200, u, tu];
}
function markPaper(p, ans) {
  const parts = {}; let score = 0; const L = ['A', 'B', 'C', 'D'];
  p.qs.forEach((q, i) => { const ok = ans[i] === L[q.a]; score += ok ? 1 : 0; const x = parts[q.s] || (parts[q.s] = { name: q.s, right: 0, of: 0 }); x.of++; x.right += ok ? 1 : 0; });
  const list = Object.values(parts), wk = list.filter(x => x.right < x.of).sort((a, b) => a.right / a.of - b.right / b.of || b.of - a.of)[0];
  const wq = wk && p.qs.find((q, i) => q.s === wk.name && ans[i] !== L[q.a]);
  return { score, total: p.qs.length, parts: list, weak: wk ? clean(`${wk.name}${wq?.l ? ' — ' + wq.l : ''}`, 90) : '' };
}
async function takeOut(env, u, x) {   // a saved take → the page's result (rank counted again: one cheap query)
  const r = await env.DB.prepare('SELECT COUNT(*) AS n, SUM(CASE WHEN score > ? OR (score = ? AND sec < ?) THEN 1 ELSE 0 END) AS b FROM takes WHERE course = ? AND day = ?').bind(x.score, x.score, x.sec, x.course, x.day).first();
  const a = await appLink(env, u);
  return { day: x.paper_day, score: x.score, total: x.total, sec: x.sec, parts: JSON.parse(x.parts || '[]'), weak: x.weak, ans: x.ans, rank: (r?.b || 0) + 1, of: r?.n || 1, play: a.url, days: a.days, link: deep(env, 'r_' + u.ref_code) };
}
async function onMe(env, b, now) {
  const [s, u] = await miniUser(env, b, now); if (s !== 200) return [s, { error: s === 403 ? 'test mode' : 'not signed' }];
  const want = String(b.c || '');
  if (KEY_RX.test(want) && want !== u.course && await env.DB.prepare('SELECT key FROM courses WHERE key = ? AND active = 1').bind(want).first()) { await set(env, u.tg, { course: want }); u.course = want; }
  await set(env, u.tg, { last_active: now, stopped: 0 });
  const list = await courses(env), c = list.find(x => x.key === u.course);
  const x = u.course ? await env.DB.prepare('SELECT * FROM takes WHERE tg = ? AND course = ? AND day = ?').bind(u.tg, u.course, ist(now).day).first() : null;
  return [200, { name: u.name, course: u.course, label: c?.label || '', lang: langOf(u.course), courses: list, today: x ? await takeOut(env, u, x) : null }];
}
async function onSubmit(env, b, now) {
  const [s, u] = await miniUser(env, b, now); if (s !== 200) return [s, { error: s === 403 ? 'test mode' : 'not signed' }];
  const course = String(b.c || ''), day = ist(now).day;
  if (!KEY_RX.test(course)) return [400, { error: 'bad course' }];
  const old = await env.DB.prepare('SELECT * FROM takes WHERE tg = ? AND course = ? AND day = ?').bind(u.tg, course, day).first();
  if (old) return [200, { ...(await takeOut(env, u, old)), again: true }];   // one test a day a paper: the first result stays
  const p = await paperRow(env, course, day); if (!p) return [404, { error: 'no paper' }];
  const ans = String(b.ans || '').toUpperCase().replace(/[^ABCD-]/g, '-').padEnd(p.qs.length, '-').slice(0, p.qs.length);
  const sec = Math.max(1, Math.min(20 * 60, Math.round(Number(b.sec) || 0)));
  const m = markPaper(p, ans);   // marked here again: the page's own marking is never trusted for the rank
  const ins = await env.DB.prepare('INSERT OR IGNORE INTO takes (tg, course, day, paper_day, score, total, sec, parts, weak, ans, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(u.tg, course, day, p.day, m.score, m.total, sec, JSON.stringify(m.parts), m.weak, ans, now).run();
  const x = await env.DB.prepare('SELECT * FROM takes WHERE tg = ? AND course = ? AND day = ?').bind(u.tg, course, day).first();
  const first = !u.intro_i || u.intro_i < 5;
  await set(env, u.tg, { weak: x.weak, intro_i: 5, last_active: now, ...(u.course ? {} : { course }) });
  if (!u.course) u.course = course;
  const out = await takeOut(env, u, x);
  if ((ins.meta?.changes || 0) > 0) {   // 🏆 the rank card in the chat too (a picture made by tg-week.cjs + the caption)
    const t = T(langOf(course)), label = await courseLabel(env, course);
    const cap = t.rankCap(esc(clean(u.name, 30)), esc(label), out.score, out.total, `${Math.floor(out.sec / 60)}:${String(out.sec % 60).padStart(2, '0')}`, out.rank, out.of, esc(out.weak), out.days);
    const mk = { inline_keyboard: [[{ text: t.shareBtn, switch_inline_query: '' }], [{ text: t.appFull(out.days), url: out.play }], [{ text: t.reviewBtn, web_app: { url: webAppUrl(env, course) } }]] };
    const j = (await sendCard(env, u.tg, `rank:${course}:${out.score}`, cap, mk)) || await say(env, u.tg, cap, mk);
    if (blockedRes(j)) await set(env, u.tg, { blocked: 1 });
    else if (first && !u.daily_opt) await say(env, u.tg, t.dailyAsk, { inline_keyboard: [[{ text: t.dailyYes, callback_data: 'do:1' }, { text: t.dailyNo, callback_data: 'do:0' }]] });
  }
  return [200, out];
}

// ── 📊 the funnel (Admin) ──
async function funnel(env) {
  const all = q => env.DB.prepare(q).all().then(r => r.results || []);
  const F = "COUNT(u.tg) AS starts, SUM(u.intro_i = 5) AS intro, SUM(u.installed_at > 0) AS installs, SUM(u.test_at > 0) AS tests, SUM(u.maha_at > 0) AS maha, SUM(u.paid_at > 0) AS paid";
  return {
    totals: (await all(`SELECT ${F}, (SELECT COALESCE(SUM(posts), 0) FROM groups WHERE kind = 'group') AS cards, (SELECT COALESCE(SUM(ch_joins), 0) FROM groups WHERE kind = 'channel') AS ch_joins FROM users u WHERE u.tg > 0`))[0] || {},
    channels: await all("SELECT chat, title, ch_joins FROM groups WHERE kind = 'channel'"),
    by_src: await all(`SELECT u.src AS src, ${F} FROM users u WHERE u.tg > 0 GROUP BY u.src ORDER BY starts DESC`),
    by_group: await all(`SELECT g.chat AS chat, g.title AS title, g.posts AS cards, g.ch_joins AS ch_joins, g.active AS active, ${F} FROM groups g LEFT JOIN users u ON u.grp = g.chat WHERE g.kind = 'group' GROUP BY g.chat ORDER BY starts DESC, cards DESC LIMIT 100`),
    by_ref: await all(`SELECT r.name AS name, r.ref_code AS ref_code, r.code AS code, ${F}, (SELECT COUNT(*) FROM rewards w WHERE w.ben_tg = r.tg AND w.status = 'granted') AS rewards FROM users r JOIN users u ON u.ref_by = r.tg GROUP BY r.tg ORDER BY tests DESC, starts DESC LIMIT 20`),
    rewards: await all("SELECT why, status, COUNT(*) AS n FROM rewards GROUP BY why, status"),
  };
}

const cors = env => ({ 'Access-Control-Allow-Origin': env.ALLOW_ORIGIN || '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, x-admin-key', 'Access-Control-Max-Age': '86400' });
const json = (env, body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...cors(env) } });
const adminOk = (env, req) => !!env.ADMIN_KEY && req.headers.get('x-admin-key') === env.ADMIN_KEY;

export default {
  async fetch(req, env) {
    const url = new URL(req.url), path = url.pathname.replace(/\/+$/, '') || '/', now = Date.now();
    _origin = url.origin;   // this worker's own address (the Mini App's web_app buttons)
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(env) });
    try {
      if (path === '/webhook' && req.method === 'POST') {
        if (!env.TG_WEBHOOK_SECRET || req.headers.get('x-telegram-bot-api-secret-token') !== env.TG_WEBHOOK_SECRET) return new Response('no', { status: 401 });
        const up = await req.json().catch(() => ({}));
        _calls = 0;
        try {
          if (!(await testGate(env, up, now))) { /* test mode: not the owner — silently ignored */ }
          else if (up.message?.chat?.type === 'private') await onPrivate(env, up.message, now);
          else if (up.message && ['group', 'supergroup'].includes(up.message.chat?.type)) await onGroup(env, up.message, now);
          else if (up.callback_query) await onCallback(env, up.callback_query, now);
          else if (up.inline_query) await onInline(env, up.inline_query, now);
          else if (up.my_chat_member) await onMember(env, up.my_chat_member, now);
          else if (up.chat_member) await onChannelJoin(env, up.chat_member, now);
          else if (up.channel_post) await seeChannel(env, up.channel_post.chat, now);
        } catch (e) { console.log('update', e?.message); }
        return new Response('ok');   // always 200: Telegram would send the same update again and again
      }
      if ((path === '/t' || path === '/tg-test') && req.method === 'GET') return new Response(PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=300' } });
      if (path === '/t/courses' && req.method === 'GET') return json(env, await courses(env));
      if (path === '/t/paper' && req.method === 'GET') {
        const c = url.searchParams.get('c') || '', d = url.searchParams.get('d') || ist(now).day;
        if (!KEY_RX.test(c) || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return json(env, { error: 'bad request' }, 400);
        const p = await paperRow(env, c, d > ist(now).day ? ist(now).day : d);
        const cr = await env.DB.prepare('SELECT label, lang FROM courses WHERE key = ?').bind(c).first();
        return p ? new Response(JSON.stringify({ course: c, label: cr?.label || c, lang: cr?.lang || langOf(c), day: p.day, qs: p.qs.map(({ k, ...q }) => q) }), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=300', ...cors(env) } }) : json(env, { error: 'no paper' }, 404);
      }
      if (path === '/t/me' && req.method === 'POST') { _calls = 0; const [s, b] = await onMe(env, await req.json().catch(() => ({})), now); return json(env, b, s); }
      if (path === '/t/submit' && req.method === 'POST') { _calls = 0; const [s, b] = await onSubmit(env, await req.json().catch(() => ({})), now); return json(env, b, s); }
      if (path === '/app' && req.method === 'POST') {
        _calls = 0;
        const [s, body] = await onApp(env, await req.json().catch(() => ({})), now);
        return json(env, body, s);
      }
      if (path === '/funnel' && req.method === 'GET') {
        if (env.ADMIN_KEY && !adminOk(env, req)) return json(env, { error: 'forbidden' }, 403);
        return json(env, await funnel(env));
      }
      if (path === '/tick' && req.method === 'POST') {
        if (!adminOk(env, req)) return json(env, { error: 'forbidden' }, 403);
        const b = await req.json().catch(() => ({}));
        return json(env, await run(env, Number(b.now) || now));
      }
      if (path === '/admin/setup' && req.method === 'POST') {
        if (!adminOk(env, req)) return json(env, { error: 'forbidden' }, 403);
        const j = await tg(env, 'setWebhook', { url: `${url.origin}/webhook`, secret_token: env.TG_WEBHOOK_SECRET, allowed_updates: ['message', 'callback_query', 'inline_query', 'my_chat_member', 'chat_member', 'channel_post'], drop_pending_updates: true });
        return json(env, { ok: !!j.ok, description: j.description || '' });
      }
      if (path === '/admin/menu' && req.method === 'POST') {   // the chat's ☰ menu button → the test page (optional)
        if (!adminOk(env, req)) return json(env, { error: 'forbidden' }, 403);
        const j = await tg(env, 'setChatMenuButton', { menu_button: { type: 'web_app', text: '📝 मोफत चाचणी', web_app: { url: env.WEBAPP_URL ? `${env.WEBAPP_URL}?api=${encodeURIComponent(url.origin)}` : `${url.origin}/t` } } });
        return json(env, { ok: !!j.ok, description: j.description || '' });
      }
      if (path === '/admin/channels' && req.method === 'GET') {
        if (!adminOk(env, req)) return json(env, { error: 'forbidden' }, 403);
        return json(env, { channels: (await env.DB.prepare("SELECT chat, title, active FROM groups WHERE kind = 'channel'").all()).results || [] });
      }
      if (path === '/') return json(env, { ok: true, name: 'nks-tg-bot' });
      return json(env, { error: 'not found' }, 404);
    } catch (e) {
      return json(env, { error: 'server', detail: String(e?.message || e).slice(0, 120) }, 500);
    }
  },
  async scheduled(event, env, ctx) { ctx.waitUntil(run(env, Date.now()).catch(e => console.log('cron', e?.message))); },
};
