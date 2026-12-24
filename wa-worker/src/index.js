// NKs EduOrbit WhatsApp bot + CRM API — Cloudflare Worker.
//   GET  /webhook              Meta's one-time webhook check
//   POST /webhook              parents' messages and delivery statuses (signed by Meta)
//   POST /event                Render: test done / paid / app install / form number / महा-Test result / sync
//   POST /tick                 run the schedule now (X-Bot-Key; the cron does this every 10 min)
//   /crm/…                     Admin › CRM (Bearer token signed by Render)
// The rules are all in waFlow.js; this file only stores, sends and routes.

import WA from './waFlow.js';
import { validSignature, bodiesFor, templateBody, post, inboundText, hmacHex, sameHex } from './meta.js';
import * as S from './store.js';
import { leadInfo, queue, runJobs, waLogin, newLead, ping, appUsage, paidMobiles } from './render.js';
import { deskRoute, deskAdmin, creditPaid, teamNewPush, deskMemoClear, nightPacket } from './desk.js';
import { aiAnswer, aiAnswerTeacher, classList, geminiModels } from './ai.js';

// 🤖 the rules sent a parent's own question to the team (askTeam → .qa outputs): with AI_ON = "1" Gemini may answer it
// from the course facts instead (inside the free window). Limit (owner 2026-11-14): AI_MAX answers a family in all,
// AI_DAILY a day — then the team calls (📞 on top of 🎯 आजचं काम). Unsure / failed → the team, as before.
async function aiTry(env, lead, outs, now) {
  const q = outs.find(o => o.qa && o.to === 'log');
  if (q && q.qa.teacher) {
    // 👩‍🏫 a teacher's question: the AI (no limits); unsure / AI off → the team calls (+ a push on the team's phones)
    const r = env.AI_ON === '1' && env.GEMINI_API_KEY ? await aiAnswerTeacher(env, lead, q.qa.text, now, WA, await classList(env, S)) : { handoff: true, ms: 0, err: 'AI बंद' };
    if (r.handoff) {
      lead.crm = 'call'; lead.callAt = now.toISOString(); if (lead.tdemo) lead.tdemo.callWhy = 'प्रश्न: ' + q.qa.text.slice(0, 80);
      return [...outs, { to: 'log', tag: 'AI', text: `🤖 AI ने team कडे दिलं${r.err ? ' (' + r.err + ')' : ''} · ${r.ms} ms` },
        { to: 'do', action: 'team_push', data: { title: '❓ शिक्षकाचा प्रश्न — call करा', text: `${lead.name || 'शिक्षक'} · ${q.qa.text.slice(0, 90)}`, one: lead.gid, at: now.getTime() } }];
    }
    lead.question = q.qa.prev;
    return [...outs.filter(o => !o.qa), { to: 'wa', kind: 'service', cost: 0, text: r.answer, buttons: [{ id: 'ts:done', label: '✅ झालं' }, { id: 'ts:call', label: '📞 Team ने call करावा' }] },
      { to: 'log', tag: 'AI', text: `🤖 AI उत्तर (शिक्षक, ${r.model}, ${r.ms} ms): "${q.qa.text}" → ${r.answer}` }];
  }
  if (!q || env.AI_ON !== '1' || !env.GEMINI_API_KEY || !WA.isOpen(lead, now)) return outs;
  const day = WA.dayKey(now);
  if (lead.aiDay !== day) { lead.aiDay = day; lead.aiN = 0; }
  if ((lead.aiTotal || 0) >= (Number(env.AI_MAX) || 5) || lead.aiN >= (Number(env.AI_DAILY) || 3)) {
    if (lead.crm !== 'call') { lead.crm = 'call'; lead.callAt = now.toISOString(); }
    const team = String(WA.CONFIG.teamNumber || '').replace(/^91/, '');
    return [...outs.filter(o => !(o.qa && o.to === 'wa')),
      { to: 'wa', kind: 'service', cost: 0, text: `🙏 तुमचा प्रश्न आमच्या team कडे दिला आहे — team तुम्हाला लवकरच call करेल.${team ? '\nलगेच बोलायचं असेल तर 📞 ' + team : ''}`, buttons: [] },
      { to: 'log', tag: 'CALL', text: `🤖 AI ची मर्यादा (${lead.aiTotal || 0} उत्तरं) → team call करेल: 🎯 आजचं काम (📞).` }];
  }
  const r = await aiAnswer(env, lead, q.qa.text, now, WA, await classList(env, S));
  if (r.handoff) return [...outs, { to: 'log', tag: 'AI', text: `🤖 AI ने team कडे दिलं${r.err ? ' (' + r.err + ')' : ''} · ${r.ms} ms` }];
  lead.aiN++; lead.aiTotal = (lead.aiTotal || 0) + 1;
  lead.question = q.qa.prev;   // answered: not in the team's ❓ list
  return [...outs.filter(o => !o.qa),
    { to: 'wa', kind: 'service', cost: 0, text: r.answer, buttons: [{ id: 'ask', label: '❓ आणखी प्रश्न' }, { id: 'call_me', label: '📞 Call हवा' }] },
    { to: 'log', tag: 'AI', text: `🤖 AI उत्तर ${lead.aiTotal}/${Number(env.AI_MAX) || 5} (${r.model}, ${r.ms} ms): "${q.qa.text}" → ${r.answer}` }];
}

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Bot-Key', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', ...CORS } });
const GID = /^[0-9A-F]{10}$/;

function configure(env) {
  if (env.BOT_NUMBER) WA.CONFIG.botNumber = env.BOT_NUMBER;
  if (env.TEAM_NUMBER) WA.CONFIG.teamNumber = env.TEAM_NUMBER;
  if (env.SITE) WA.CONFIG.site = env.SITE;
  WA.CONFIG.meetFlow = env.MEET_FLOW_ID || '';   // the Live Demo booking form (WhatsApp Flow); '' = our own page
  if (env.MEET_PAGE !== undefined) WA.CONFIG.meetPage = env.MEET_PAGE;   // '' = the chat questions as before
}

// 📅 the Live Demo booking page: the link carries the teacher's lead id + its own random token (lead.tdemo.mtok)
async function meetLead(env, gid, tok) {
  gid = String(gid || '').toUpperCase();
  if (!GID.test(gid) || !/^[a-z0-9]{8,24}$/.test(String(tok || ''))) return null;
  const lead = await S.getLead(env, gid);
  return lead && lead.tdemo && lead.tdemo.mtok && sameHex(lead.tdemo.mtok, String(tok)) ? lead : null;
}
// ── 📞 1-to-1 demo (owner 2026-11-29): Admin's settings (kv one_cfg) over CONFIG.one; one row per booked time ──
const ONE_DEF = JSON.parse(JSON.stringify(WA.CONFIG.one));
let oneCfgAt = 0, oneTable = false;
async function loadOne(env, force) {
  if (!force && Date.now() - oneCfgAt < 60e3) return;
  oneCfgAt = Date.now();
  let c = null; try { c = JSON.parse((await S.kvGet(env, 'one_cfg')) || 'null'); } catch { c = null; }
  WA.CONFIG.one = Object.assign(JSON.parse(JSON.stringify(ONE_DEF)), cleanOneCfg(c || {}));
}
function cleanOneCfg(c) {
  const o = {}, n = (x, a, b) => Math.max(a, Math.min(b, Math.round(Number(x))));
  if (typeof c.on === 'boolean') o.on = c.on;
  if (Number.isFinite(Number(c.mins)) && c.mins !== '') o.mins = n(c.mins, 5, 120);
  if (Number.isFinite(Number(c.gap)) && c.gap !== '') o.gap = n(c.gap, 0, 120);
  if (Number.isFinite(Number(c.seats)) && c.seats !== '') o.seats = n(c.seats, 1, 10);
  if (Number.isFinite(Number(c.ahead)) && c.ahead !== '') o.ahead = n(c.ahead, 1, 30);
  if (Number.isFinite(Number(c.minLead)) && c.minLead !== '') o.minLead = n(c.minLead, 0, 1440);
  if (Array.isArray(c.days)) o.days = [...new Set(c.days.map(Number).filter(d => d >= 0 && d <= 6))].sort();
  if (Array.isArray(c.windows)) o.windows = c.windows.map(w => (Array.isArray(w) ? w.map(Number) : []))
    .filter(w => w.length === 4 && w.every(Number.isFinite) && w[0] >= 0 && w[2] <= 23 && w[1] >= 0 && w[1] < 60 && w[3] >= 0 && w[3] < 60 && w[0] * 60 + w[1] < w[2] * 60 + w[3]).slice(0, 6);
  return o;
}
async function oneDb(env) {
  if (oneTable) return;
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS one_slots (at INTEGER NOT NULL, seat INTEGER NOT NULL, gid TEXT NOT NULL, created_at INTEGER, PRIMARY KEY (at, seat))').run();
  oneTable = true;
}
async function oneTaken(env, now) {
  await oneDb(env);
  const { results } = await env.DB.prepare('SELECT at, COUNT(*) AS n FROM one_slots WHERE at >= ? GROUP BY at').bind(now.getTime() - 864e5).all();
  return new Map((results || []).map(r => [Number(r.at), Number(r.n)]));
}
// the first free seat at this time, or null (the table's key stops two teachers taking the same seat)
async function oneReserve(env, at, gid) {
  await oneDb(env);
  for (let seat = 0; seat < WA.CONFIG.one.seats; seat++) {
    try { await env.DB.prepare('INSERT INTO one_slots (at, seat, gid, created_at) VALUES (?, ?, ?, ?)').bind(at, seat, gid, Date.now()).run(); return seat; } catch { /* taken */ }
  }
  return null;
}
const oneFree = (env, f, gid) => (f ? env.DB.prepare('DELETE FROM one_slots WHERE at = ? AND seat = ? AND gid = ?').bind(f.at, f.seat, gid).run() : null);

async function meetPageInfo(env, url) {
  const lead = await meetLead(env, url.searchParams.get('g'), url.searchParams.get('t'));
  if (!lead) return { success: false, message: 'ही link जुनी किंवा चुकीची आहे — WhatsApp वर "teacher" लिहा, नवीन link येईल.' };
  await loadOne(env);
  const now = new Date();
  return { success: true, data: { ...WA.meetInfo(lead, now), slots: WA.oneSlots(now, await oneTaken(env, now)) } };
}
async function meetPageBook(env, req) {
  const b = await req.json().catch(async () => { try { return JSON.parse(await req.text()); } catch { return {}; } });
  const lead = await meetLead(env, b.g, b.t);
  if (!lead) return { success: false, message: 'ही link जुनी किंवा चुकीची आहे — WhatsApp वर "teacher" लिहा.' };
  await loadOne(env);
  const now = new Date(), info = WA.meetInfo(lead, now), mode = b.mode === 'one' ? 'one' : 'group';
  // 📋 the details: asked only when we do not have them yet (owner: never ask twice)
  let form = null;
  if (!info.known) {
    const f = b.form || {};
    const need = ['name', 'school', 'village', 'district', 'cls', 'students'];
    if (need.some(k => !String(f[k] || '').trim())) return { success: false, message: 'सगळ्या जागा भरा.' };
    form = Object.fromEntries(need.map(k => [k, String(f[k]).replace(/\s+/g, ' ').trim().slice(0, 80)]));
  }
  // 📞 a time: one of the offered ones, reserved first
  let at = 0, seat = null;
  if (mode === 'one') {
    at = Number(b.at) || 0;
    const ok = WA.oneSlots(now, await oneTaken(env, now)).some(d => d.slots.some(x => x.at === at));
    if (!ok || (seat = await oneReserve(env, at, lead.gid)) === null) return { success: false, taken: true, message: 'ही वेळ आत्ताच दुसऱ्या शिक्षकांनी घेतली — दुसरी वेळ निवडा.' };
  }
  const old = info.one ? { at: info.one.at, seat: (lead.tdemo.one && lead.tdemo.one.seat) || 0 } : null;
  try {
    if (form) await withLead(env, lead.gid, null, (l, n) => WA.inbound(l, 'tform:' + JSON.stringify(mode === 'one' ? { ...form, mode, at, seat } : form), n), { sync: false });
    else if (mode === 'one') await withLead(env, lead.gid, null, (l, n) => WA.event(l, 'one_book', { at, seat }, n), { sync: false });
    else await withLead(env, lead.gid, null, (l, n) => WA.event(l, 'meet_book', {}, n), { sync: false });
  } catch (e) {
    if (mode === 'one') await oneFree(env, { at, seat }, lead.gid);
    throw e;
  }
  if (mode === 'one' && old && old.at !== at) await oneFree(env, old, lead.gid);   // moved: the old time is free again
  if (form) await runJobs(env, 5).catch(() => {});   // Render makes the accounts now (not at the next 5-minute tick)
  const after = await S.getLead(env, lead.gid);
  return { success: true, data: { ...WA.meetInfo(after || lead, new Date()), slots: WA.oneSlots(new Date(), await oneTaken(env, new Date())) } };
}
// the teacher cancels the 1-to-1 time on the page
async function meetPageCancel(env, req) {
  const b = await req.json().catch(async () => { try { return JSON.parse(await req.text()); } catch { return {}; } });
  const lead = await meetLead(env, b.g, b.t);
  if (!lead) return { success: false, message: 'ही link जुनी किंवा चुकीची आहे.' };
  await loadOne(env);
  let free = null;
  await withLead(env, lead.gid, null, (l, n) => { const r = WA.oneAct(l, 'cancel', n, true); free = r.free; return r.out; }, { sync: false });
  await oneFree(env, free, lead.gid);
  const after = await S.getLead(env, lead.gid), now = new Date();
  return { success: true, data: { ...WA.meetInfo(after || lead, now), slots: WA.oneSlots(now, await oneTaken(env, now)) } };
}
// 📞 the booked 1-to-1 demos from today on (Admin › Call desk, Team app)
async function oneList(env) {
  await oneDb(env);
  const now = new Date(), from = WA.atIST(now, 0, 0, 0).getTime();
  const { results } = await env.DB.prepare('SELECT o.at, o.seat, o.gid, l.name, l.mobile, l.data FROM one_slots o LEFT JOIN leads l ON l.gid = o.gid WHERE o.at >= ? ORDER BY o.at, o.seat LIMIT 300').bind(from).all();
  return (results || []).map(r => {
    let d = {}; try { d = JSON.parse(r.data || '{}'); } catch { d = {}; }
    const t = d.tdemo || {}, o = t.one || {};
    const status = o.at && Date.parse(o.at) === Number(r.at) ? o.status : 'old';
    return { at: Number(r.at), when: WA.oneWhen(Number(r.at), now), seat: r.seat, gid: r.gid, name: r.name || '', mobile: r.mobile || '', status,
      school: t.school || '', village: t.village || '', district: t.district || '', course: t.course ? WA.cleanName(t.course) : '', students: t.students || '',
      code: t.tCode || '', login: !!t.tLogin, open: WA.isOpen(d, now) };
  });
}
const keyOk = (env, req) => !!env.SHARED_SECRET && sameHex(req.headers.get('X-Bot-Key') || '', env.SHARED_SECRET);

// Cloudflare free plan: at most 50 outside requests (fetch) in one invocation. Every fetch is counted, so the
// cron stops taking more families before the limit (the rest wait for the next run) — evening reminders were
// lost to "Too many subrequests" (audit 2026-11-25). A message that still hits the limit waits in `jobs`.
let SUB = 0;
const _fetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = (...a) => { SUB++; return _fetch(...a); };
const SUB_BUDGET = 38;   // the cron's own share; the rest stays free for the jobs and the keep-awake ping

// ── one lead, changed by one thing at a time ──
async function withLead(env, gid, mobile, fn, opts = {}) {
  const now = new Date();
  let lead = await S.getLead(env, gid);
  if (!lead) {
    lead = WA.createLead({ gid }, now);
    const info = await leadInfo(env, gid);
    if (info) { WA.event(lead, 'sync', info, now); lead.syncedAt = now.toISOString(); }
    await S.ensureRow(env, lead);
  }
  if (!(await S.lock(env, gid))) throw new Error('lead busy: ' + gid);
  try {
    lead = (await S.getLead(env, gid)) || lead;
    if (mobile) lead.mobile = mobile;
    // refresh the facts from Render now and then (best effort; Render may be asleep)
    if (opts.sync !== false && (!lead.syncedAt || now - new Date(lead.syncedAt) > 6 * 3600e3)) {
      const info = await leadInfo(env, gid);
      if (info) WA.event(lead, 'sync', info, now);
      lead.syncedAt = now.toISOString();
    }
    const outs = (await fn(lead, now)) || [];
    const res = await deliver(env, lead, outs);
    await S.saveLead(env, lead, WA.nextDue(lead, now));
    return res;
  } finally { await S.unlock(env, gid); }
}

// ── carry out what the rules returned ──
async function deliver(env, lead, outs) {
  const team = [], gid = lead.gid, mobile = lead.mobile || null;
  for (const o of outs) {
    if (o.to === 'log') { await S.addMsg(env, { gid, mobile, dir: 'log', kind: o.tag, body: o.text }); continue; }
    if (o.to === 'team') { team.push({ text: o.text, waMe: o.waMe }); await S.addMsg(env, { gid, mobile, dir: 'team', body: o.text }); continue; }
    if (o.to === 'push' || o.to === 'app') {
      await queue(env, gid, o.to === 'push' ? 'push' : 'app_msg', { text: o.text, buttons: o.buttons });
      await S.addMsg(env, { gid, mobile, dir: o.to, body: o.text });
      continue;
    }
    if (o.to === 'do') {
      await queue(env, gid, o.action, { mobile, name: o.name || '', ...(o.data || {}) });
      await S.addMsg(env, { gid, mobile, dir: 'do', kind: o.action, body: o.name || '' });
      continue;
    }
    if (o.to !== 'wa') continue;
    if (!mobile) { await S.addMsg(env, { gid, dir: 'log', kind: 'NO_NUMBER', body: o.text }); continue; }
    if (env.BOT_OFF === '1') { await S.addMsg(env, { gid, mobile, dir: 'log', kind: 'BOT_OFF', body: o.text }); continue; }
    const to = '91' + mobile;
    try {
      if (o.kind === 'service') {
        const bodies = bodiesFor(to, o.text, o.buttons);
        for (let i = 0; i < bodies.length; i++) {
          const b = bodies[i];
          let id;
          try { id = await post(env, b); }
          catch (e) {
            if (!/subrequest/i.test(String(e.message))) throw e;
            // over the invocation's limit: this part and the rest go out with the next cron run (still inside the window)
            for (const rest of bodies.slice(i)) await queue(env, gid, 'wa_send', { mobile, body: rest });
            await S.addMsg(env, { gid, mobile, dir: 'log', kind: 'SEND_LATER', body: 'Cloudflare ची एका वेळची मर्यादा → message पुढच्या फेरीत (काही मिनिटांत) जाईल.' });
            break;
          }
          await S.addMsg(env, { gid, mobile, dir: 'out', kind: 'service', body: b.type === 'text' ? b.text.body : JSON.stringify(b.interactive), wa_id: id, status: 'sent' });
        }
      } else {
        // a paid template: only by hand (Admin) — capped per day, and only with an approved template
        const cap = Number(env.DAILY_CAP_RS) || 0;
        if ((await S.todayCost(env)) + (o.cost || 0) > cap) { await S.addMsg(env, { gid, mobile, dir: 'log', kind: 'CAP', body: `आजची ₹${cap} मर्यादा पूर्ण → template पाठवला नाही.` }); continue; }
        if (!env.REENGAGE_TEMPLATE) { await S.addMsg(env, { gid, mobile, dir: 'log', kind: 'NO_TEMPLATE', body: 'Meta ने मंजूर केलेला template नाव (REENGAGE_TEMPLATE) अजून ठेवलेला नाही.' }); continue; }
        const id = await post(env, templateBody(to, env.REENGAGE_TEMPLATE, env.TEMPLATE_LANG, lead.name));
        await S.addCost(env, o.cost || 0);
        await S.addMsg(env, { gid, mobile, dir: 'out', kind: o.kind, cost: o.cost || 0, body: o.text, wa_id: id, status: 'sent' });
      }
    } catch (e) {
      await S.addMsg(env, { gid, mobile, dir: 'log', kind: 'SEND_ERROR', body: String(e.message).slice(0, 300) });
    }
  }
  return { team };
}

// ── Meta webhook ──
async function onWebhook(env, payload) {
  await S.kvSet(env, 'last_webhook', Date.now());
  for (const entry of payload.entry || []) for (const ch of entry.changes || []) {
    const v = ch.value || {};
    for (const st of v.statuses || []) {
      await env.DB.prepare('UPDATE msgs SET status = ? WHERE wa_id = ?').bind(st.status, st.id).run();
      if (st.status === 'failed') await S.addMsg(env, { dir: 'log', kind: 'FAILED', body: JSON.stringify(st.errors || []).slice(0, 300), wa_id: st.id });
    }
    for (const m of v.messages || []) {
      try { await onMessage(env, m); }
      catch (e) { await S.addMsg(env, { dir: 'log', kind: 'ERROR', body: String(e.message).slice(0, 300), wa_id: m.id }); }
    }
  }
}
async function onMessage(env, m) {
  if (!m.id || !(await S.firstSeen(env, m.id))) return;            // the same message again
  const mobile = String(m.from || '').replace(/\D/g, '').slice(-10);
  if (!/^\d{10}$/.test(mobile)) return;
  const text = inboundText(m).trim();
  // "LOGIN <one-time code>" from the app's "WhatsApp ने login": not a lead message
  const login = text.match(/^LOGIN\s+([0-9a-f]{24})$/i);
  if (login) {
    await S.addMsg(env, { mobile, dir: 'in', body: 'LOGIN …', wa_id: m.id });
    const r = await waLogin(env, login[1].toLowerCase(), mobile);
    const names = (r?.names || []).join(', ');
    // owner 2026-12-03: a new phone moves by itself; the payment is told too
    const accLines = (r?.accounts || []).map(a => `✅ ${a.name}: नंबर पक्का झाला${a.moved ? ' — account या नव्या phone वर आलं' : ''}. ${a.paid ? '💳 Test Series चालू आहे.' : '⏳ payment अजून दिसत नाही — भरले असेल तर 9226719313 वर screenshot पाठवा.'}`).join('\n');
    const reply = !r ? '⏳ आत्ता तपासता आलं नाही. 1 मिनिटाने पुन्हा Send करा.'
      : r.status === 'ok' && accLines ? `${accLines}\nआता app मध्ये परत जा आणि नवीन PIN ठेवा (10 मिनिटांत).${(r.limited || []).length ? `\n📱 ${r.limited.join(', ')}: 30 दिवसांत 2 वेळा phone बदलला — Admin मदत करतील.` : ''}`
      : r.status === 'limit' ? `📱 ${names}: 30 दिवसांत 2 वेळा phone बदलला आहे. आता Admin मदत करतील — app मधल्या मदत मधून request पाठवा.`
      : r.status === 'ok' ? `✅ ${names}: नंबर पक्का झाला. आता app मध्ये परत जा आणि नवीन PIN ठेवा (10 मिनिटांत).`
      : r.status === 'other_device' ? '📱 हे account दुसऱ्या phone वर जोडलेलं आहे. त्याच phone वरून करा, किंवा app मधल्या मदत मधून Admin ला request पाठवा.'
      : r.status === 'no_match' ? '❌ हा WhatsApp नंबर कोणत्याही विद्यार्थ्याच्या account शी जोडलेला नाही. Register करताना दिलेल्या पालकांच्या नंबरवरून पाठवा.'
      : '⌛ वेळ संपली. App मध्ये पुन्हा "WhatsApp ने login" दाबा.';
    if (env.BOT_OFF !== '1') for (const b of bodiesFor('91' + mobile, reply, [])) { const id = await post(env, b); await S.addMsg(env, { mobile, dir: 'out', kind: 'service', body: reply, wa_id: id, status: 'sent' }); }
    return;
  }
  const code = (text.toUpperCase().match(/\b([0-9A-F]{10})\b/) || [])[1];
  if (code) await S.setPhone(env, mobile, code);
  const gid = code || await S.phoneGid(env, mobile);
  if (!gid) {
    // a number the bot does not know, without a code: a click-to-WhatsApp ad (m.referral), or just "hi"
    if (env.BOT_OFF === '1') { await S.addMsg(env, { mobile, dir: 'in', body: text || `[${m.type}]` }); return; }
    await newFamily(env, m, mobile, text);
  } else {
    await withLead(env, gid, mobile, async (lead, now) => {
      await S.addMsg(env, { gid, mobile, dir: 'in', body: text || `[${m.type}]`, wa_id: m.id });
      // a photo / voice note: "[image]" etc. — a screenshot after a payment is read as "I paid"
      const said = text || `[${m.type}]`;
      // "I paid": ask Render now (the payment may be minutes old), not the 6-hour old facts
      if (WA.paidClaim(said) && !lead.paid) { const info = await leadInfo(env, gid); if (info) { WA.event(lead, 'sync', info, now); lead.syncedAt = now.toISOString(); } }
      return aiTry(env, lead, WA.inbound(lead, said, now), now);
    });
  }
  // what the message asked Render to do (the child's name → the free account, the class…): now, not at the next cron
  await runJobs(env, 5).catch(() => {});
}

// ── a new family on WhatsApp: Render makes the lead (the same one if this number came from the website), the bot
// asks the class (if the ad does not say it) and the child's name. From an ad: the free window is 72 h ──
const newGid = () => [...crypto.getRandomValues(new Uint8Array(5))].map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
async function newFamily(env, m, mobile, text) {
  const ref = m.referral && (m.referral.source_type === 'ad' || m.referral.source_id) ? m.referral : null;
  const now = new Date();
  const body = { mobile, text: String(text || '').slice(0, 200), ad_id: ref ? String(ref.source_id || '').slice(0, 30) : '',
    headline: ref ? String(ref.headline || '').slice(0, 120) : '', ad_body: ref ? String(ref.body || '').slice(0, 300) : '' };
  let gid = newGid();
  const info = await newLead(env, { gid, ...body });   // Render asleep → null: the job below makes it later
  if (info && GID.test(info.gid || '')) gid = info.gid;
  else await queue(env, gid, 'new_lead', { ...body, queued: true });   // Render tells the bot the facts when it makes it
  await S.setPhone(env, mobile, gid);
  if (!(await S.getLead(env, gid))) {
    const lead = WA.createLead({ gid, source: ref ? 'ctwa' : 'wa' }, now);
    lead.mobile = mobile;
    if (ref) { lead.ctwaUntil = new Date(now.getTime() + WA.CONFIG.ctwaHours * 3600e3).toISOString(); lead.ctwaAd = body.ad_id; }
    if (info) { WA.event(lead, 'sync', info, now); lead.syncedAt = now.toISOString(); }
    await S.ensureRow(env, lead);
    await withLead(env, gid, mobile, async (l, t) => {
      await S.addMsg(env, { gid, mobile, dir: 'in', body: (ref ? '📣 Ad: ' : '') + (text || `[${m.type}]`), wa_id: m.id });
      const teacherAd = !!(info && info.teacher) || /(शिक्षक|teacher|tuition|ट्युशन)/i.test(`${body.headline} ${body.ad_body}`) || /^\s*TEACHER\s+[A-Z0-9]{3,12}\b/i.test(text || '');
      return teacherAd ? WA.teacherWelcome(l, text, t) : WA.welcome(l, text, t);
    });
    return;
  }
  // a family already known here (Render matched the number to an older lead): the usual conversation
  await withLead(env, gid, mobile, async (l, t) => {
    await S.addMsg(env, { gid, mobile, dir: 'in', body: text || `[${m.type}]`, wa_id: m.id });
    if (ref && !l.ctwaUntil) l.ctwaUntil = new Date(t.getTime() + WA.CONFIG.ctwaHours * 3600e3).toISOString();
    return WA.inbound(l, text || `[${m.type}]`, t);
  });
}

// ── the schedule ──
async function tickOne(env, gid) {
  return withLead(env, gid, null, (lead, now) => WA.tick(lead, now));
}
async function runTick(env) {
  SUB = 0;
  await S.kvSet(env, 'last_tick', Date.now());
  const { results } = await env.DB.prepare('SELECT gid FROM leads WHERE next_due IS NOT NULL AND next_due <= ? ORDER BY next_due LIMIT 40').bind(Date.now()).all();
  let n = 0, left = 0;
  for (const r of results || []) {
    // one family uses at most ~6 requests (facts from Render + its messages): stop early, the rest stay due
    if (!env.SELF && SUB > SUB_BUDGET - 6) { left++; continue; }
    try {
      // a separate invocation per lead (own CPU budget on the free plan) when the self binding exists
      if (env.SELF) await env.SELF.fetch(`https://self/tick-one?gid=${r.gid}`, { method: 'POST', headers: { 'X-Bot-Key': env.SHARED_SECRET } });
      else await tickOne(env, r.gid);
      n++;
    } catch (e) { await S.addMsg(env, { gid: r.gid, dir: 'log', kind: 'TICK_ERROR', body: String(e.message).slice(0, 300) }); }
  }
  await teamNewPush(env, S.kvGet, S.kvSet, queue).catch(e => S.addMsg(env, { gid: null, dir: 'log', kind: 'TEAM_PUSH_ERROR', body: String(e.message).slice(0, 300) }).catch(() => {}));   // 🔔 a new family → the team's phones
  // 🌙 after 10 pm: tomorrow's team packet, once (owner 2026-12-04)
  await nightPacket(env, S, () => paidMobiles(env)).catch(e => S.addMsg(env, { gid: null, dir: 'log', kind: 'PACKET_ERROR', body: String(e.message).slice(0, 300) }).catch(() => {}));
  const jobs = await runJobs(env, Math.max(0, Math.min(10, 46 - SUB)));
  if (left) await S.kvSet(env, 'tick_left', `${new Date().toISOString()} ${left}`);
  // keep the tables small: delivered-ids older than 7 days, chat older than 120 days
  if (Math.random() < 0.05) {
    await env.DB.prepare('DELETE FROM seen WHERE at < ?').bind(Date.now() - 7 * 864e5).run();
    await env.DB.prepare('DELETE FROM msgs WHERE at < ?').bind(Date.now() - 120 * 864e5).run();
  }
  return { leads: n, jobs };
}

// ── Admin token: "<base64url payload>.<hex HMAC>" made by Render with the shared secret ──
async function adminOk(env, req) {
  const tok = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const [p, sig] = tok.split('.');
  if (!p || !sig || !env.SHARED_SECRET) return null;
  if (!sameHex(sig, await hmacHex(env.SHARED_SECRET, p))) return null;
  try {
    const bin = atob(p.replace(/-/g, '+').replace(/_/g, '/'));
    const o = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0))));   // names in Marathi: UTF-8
    if (!(o.exp > Date.now())) return null;
    if (o.role === 'admin') return { role: 'admin', id: 'admin', name: 'Admin' };
    if (o.role === 'staff' && o.by) return { role: 'staff', id: String(o.by), name: String(o.name || 'Team').slice(0, 40) };
    return null;
  } catch { return null; }
}
// 👥 one line per thing a person did (Admin › 👥 Team shows who did what)
const act = (env, who, gid, action, detail) => env.DB.prepare('INSERT INTO acts (at, by_id, by_name, gid, action, detail) VALUES (?, ?, ?, ?, ?, ?)')
  .bind(Date.now(), who?.id || 'admin', who?.name || 'Admin', gid || null, action, detail == null ? null : String(detail).slice(0, 300)).run().catch(() => {});
const ACT_NAMES = { attempt: '📞 Call', talk: '✅ बोललो', nocall: '🔕 Call नको', wrong: '☎️ नंबर चुकीचा', no: '❌ नको', skip: '⏭ नंतर (आज)', teacher: '👩‍🏫 शिक्षक → Admin', paid: '✅ Pay झालं', wa: '💬 WhatsApp', sms: '✉️ SMS', next: '✅ बोललो → पुढची Step', paying: '💳 Pay करणार', later: '⏰ नंतर', noanswer: '📵 उचलला नाही', close: '❌ नको', reply: '✍️ उत्तर', note: '📝 Note', add: '➕ नवीन', acct: '🔑 Code + PIN', answered: '✅ प्रश्न सुटला', step: '📋 Step', labels: '🏷️ Label', mt: '🏆 महा-Test आठवण', offer: '🎁 Team सूट' };
// 📲 App · free: the child uses the app (logged in / notifications) and has not paid, not closed — with how much
// they use it (Render: the last day seen, tests, minutes in 7 days), the most active on top
async function appFree(env, withUsage = true) {
  const { results } = await env.DB.prepare("SELECT gid, name, cls, mobile, crm, last_in, updated_at, data FROM leads WHERE mobile IS NOT NULL AND (crm IS NULL OR crm NOT IN ('paid', 'closed')) AND data LIKE '%\"app\":true%' ORDER BY updated_at DESC LIMIT 300").all();
  const now = new Date();
  const rows = (results || []).map(r => ({ r, d: JSON.parse(r.data) })).filter(({ d }) => d.app && !d.paid && !d.closed && !d.tdemo)
    .map(({ r, d }) => ({ gid: r.gid, name: r.name, cls: r.cls, mobile: r.mobile, crm: r.crm, last_in: r.last_in, updated_at: r.updated_at, tests: d.testsDone, free_total: d.freeTotal,
      app: true, push_on: !!d.pushOn, open: WA.isOpen(d, now), offer: offerOf(d, now), labels: d.labels || [], place: d.place || '', sent: d.teamSent || 0, acct: !!(d.acct && d.acct.code) }));
  if (!withUsage) return rows;
  const u = await appUsage(env, rows.map(r => r.gid));
  for (const r of rows) r.usage = u[r.gid] || null;
  return rows.sort((a, b) => ((b.usage && b.usage.last) || 0) - ((a.usage && a.usage.last) || 0) || ((b.usage && b.usage.tests) || 0) - ((a.usage && a.usage.tests) || 0));
}
// 🆕 new families (the last 48 h) with a number, newest first — an ad's parent is easiest to win right away, even while
// the bot is still talking to them (a call from the team is fine then)
async function newOnes(env) {
  const since = Date.now() - 48 * 3600e3, now = new Date();
  const { results } = await env.DB.prepare("SELECT gid, name, cls, mobile, crm, last_in, created_at, updated_at, data FROM leads WHERE mobile IS NOT NULL AND created_at >= ? AND (crm IS NULL OR crm NOT IN ('paid', 'closed')) ORDER BY created_at DESC LIMIT 200").bind(since).all();
  return (results || []).map(r => ({ r, d: JSON.parse(r.data) })).filter(({ d }) => !d.paid && !d.closed && !d.tdemo && !((d.backfilled || d.imported) && !d.lastInboundAt))
    .map(({ r, d }) => ({ gid: r.gid, name: r.name, cls: r.cls, mobile: r.mobile, crm: r.crm, last_in: r.last_in, created_at: r.created_at, updated_at: r.updated_at,
      tests: d.testsDone, free_total: d.freeTotal, app: d.app, open: WA.isOpen(d, now), offer: offerOf(d, now), labels: d.labels || [], place: d.place || '', sent: d.teamSent || 0,
      acct: !!(d.acct && d.acct.code), from: d.ctwaUntil ? 'ad' : d.source || d.via || '', question: d.question && !d.question.answered ? d.question : null, team: d.lastTeam || null }));
}
// 🎯 "आजचं काम": the team's one list — who, why, when, which message. Data (2026-11-13): families who opened the app
// paid (3 of 8), the rest did not (0 of 23); tests come minutes after the link or not at all; children are home 5–8 pm.
//   1 💳 pay page opened / Pay pressed / course asked in the bot — now
//   2 📞 asked for a call / ❓ a question not answered — now
//   3 tested, the offer running, no app (→ app with the Code + PIN) or app but not paid (→ the offer) — 5–8 pm
//   4 new (≤ 3 days), no test after 4 h — 7–8 pm (after the bot's 6:30 reminder)
// A family the team handled today, or set for later ("⏰ नंतर" / "📵 उचलला नाही" → tomorrow / "✅ बोललो" → its next
// step's day), waits — unless a newer pay-page visit or call request came after that.
async function todayList(env) {
  const now = new Date(), t = now.getTime(), since = t - 14 * 864e5, dayStart = endOfToday(t) - 864e5 + 1;
  const { results } = await env.DB.prepare("SELECT gid, name, cls, mobile, crm, last_in, created_at, updated_at, data FROM leads WHERE mobile IS NOT NULL AND (crm IS NULL OR crm NOT IN ('paid', 'closed')) AND (updated_at >= ?1 OR created_at >= ?1) ORDER BY updated_at DESC LIMIT 2000").bind(since).all();
  const rows = [];
  const ms = x => Date.parse(x || '') || 0;
  for (const r of results || []) {
    const d = JSON.parse(r.data);
    if (d.paid || d.closed || d.tdemo) continue;   // a teacher: the "👩‍🏫 शिक्षक" list
    const touched = Math.max(ms(d.lastTeam && d.lastTeam.at), ms(d.teamSentAt));
    const waiting = d.fu && (d.fu.done || (d.fu.due && d.fu.due > t && d.fu.setAt));   // the team set it for later / done
    const payAt = Math.max(ms(d.checkoutAt), ms(d.paySeenAt), ms(d.payWantAt));
    const callAt = r.crm === 'call' ? (ms(d.callAt) || r.last_in || 0) : 0;
    const q = d.question && !d.question.answered ? d.question : null;
    const offer = offerOf(d, now);
    let cat = 0, why = '', when = '', tpl = '', key = 0;
    if (payAt && t - payAt < 7 * 864e5 && payAt > touched) {
      cat = 1; when = 'लगेच'; tpl = 'offer'; key = -payAt;
      why = d.checkoutAt && ms(d.checkoutAt) === payAt ? '💳 Pay दाबलं, पूर्ण झालं नाही' : ms(d.paySeenAt) === payAt ? `💳 Pay पान उघडलं${d.paySeenN > 1 ? ' (' + d.paySeenN + ' वेळा)' : ''}` : '💳 Bot मध्ये course मागितला';
    } else if ((callAt && callAt > touched) || (q && ms(q.at) > touched)) {
      cat = 2; when = 'लगेच'; key = -(callAt || ms(q && q.at));
      why = q ? `❓ प्रश्न: "${String(q.text).slice(0, 60)}"` : '📞 Call मागितला';
    } else if (waiting || touched >= dayStart) continue;
    else if (d.testsDone && offer && (!d.app || !d.paid)) {
      cat = 3; when = 'संध्याकाळी 5–8'; key = Date.parse(offer.end);
      tpl = d.app ? 'offer' : (d.acct && d.acct.code ? 'acct' : 'result');
      why = (d.app ? '📲 App वापरतो, pay नाही' : '📝 Test दिली, app नाही — Code + PIN ने app उघडायला मदत') + ` · 🎁 ${offer.pct}% सूट`;
    } else if (!d.testsDone && !d.app && r.created_at && t - r.created_at < 3 * 864e5 && t - r.created_at > 4 * 3600e3 && !((d.backfilled || d.imported) && !d.lastInboundAt) && r.crm !== 'import') {
      cat = 4; when = 'संध्याकाळी 7–8'; tpl = 'remind'; key = -r.created_at;
      why = '🆕 नवीन — test अजून नाही';
    }
    if (!cat) continue;
    rows.push({ gid: r.gid, name: r.name, cls: r.cls, mobile: r.mobile, crm: r.crm, last_in: r.last_in, created_at: r.created_at, updated_at: r.updated_at,
      tests: d.testsDone, free_total: d.freeTotal, app: d.app, open: WA.isOpen(d, now), offer, acct: !!(d.acct && d.acct.code), sent: d.teamSent || 0,
      cat, why, when, tpl, no_answer: d.noAnswer || 0, _k: cat * 1e14 + key });
  }
  return rows.sort((a, b) => a._k - b._k).slice(0, 200).map(({ _k, ...x }) => x);
}
// ❓ parents' own questions not answered yet (the bot sent them to the team)
async function questions(env) {
  const { results } = await env.DB.prepare("SELECT gid, name, cls, mobile, crm, last_in, updated_at, data FROM leads WHERE data LIKE '%\"question\":{%' ORDER BY updated_at DESC LIMIT 300").all();
  const now = new Date();
  return (results || []).map(r => ({ r, d: JSON.parse(r.data) })).filter(({ d }) => d.question && d.question.text && !d.question.answered && !d.tdemo)
    .map(({ r, d }) => ({ gid: r.gid, name: r.name, cls: r.cls, mobile: r.mobile, crm: r.crm, last_in: r.last_in, updated_at: r.updated_at, tests: d.testsDone, free_total: d.freeTotal,
      app: d.app, paid: d.paid, open: WA.isOpen(d, now), offer: offerOf(d, now), labels: d.labels || [], place: d.place || '', sent: d.teamSent || 0, question: d.question }))
    .sort((a, b) => Date.parse(a.question.at) - Date.parse(b.question.at));
}

const LISTS = ['hot', 'cold', 'form', 'call', 'later', 'paid', 'closed', 'import'];
// Admin's labels (like WhatsApp Business lists): [{ id, name, color }] in kv 'labels'
const LABEL_COLORS = ['#e11d48', '#ea580c', '#ca8a04', '#16a34a', '#0891b2', '#2563eb', '#7c3aed', '#c026d3', '#a16207', '#475569'];
async function getLabels(env) { try { return JSON.parse((await S.kvGet(env, 'labels')) || '[]'); } catch { return []; } }
async function labelIdFor(env, name) {
  const n = String(name || '').trim().slice(0, 40); if (!n) return null;
  const all = await getLabels(env);
  const hit = all.find(l => l.name.toLowerCase() === n.toLowerCase());
  if (hit) return hit.id;
  const id = 'l' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  all.push({ id, name: n, color: LABEL_COLORS[all.length % LABEL_COLORS.length] });
  await S.kvSet(env, 'labels', JSON.stringify(all));
  return id;
}
// ☀️ call these first (Sunday): not paid, not closed, and the offer still running or a महा-Test in the last 3 days;
// the offer ending soonest on top, then the महा-Test takers
async function callFirst(env) {
  const { results } = await env.DB.prepare("SELECT gid, name, cls, mobile, crm, last_in, updated_at, data FROM leads WHERE crm IS NULL OR crm NOT IN ('paid', 'closed') ORDER BY updated_at DESC LIMIT 500").all();
  const now = new Date(), t = now.getTime();
  const rows = [];
  for (const r of results || []) {
    const d = JSON.parse(r.data);
    if (d.paid || d.closed || !r.mobile || d.tdemo) continue;
    const offer = d.offerEnd && new Date(d.offerEnd).getTime() > t ? new Date(d.offerEnd).getTime() : 0;
    const mt = d.mtLast && t - new Date(d.mtLast.at).getTime() < 3 * 864e5 ? d.mtLast : null;
    // gave the number but no test yet (the last 7 days): call them too, after the running offers
    const noTest = !offer && !mt && !d.testsDone && !d.app && r.crm !== 'import' && d.createdAt && t - new Date(d.createdAt).getTime() < 7 * 864e5;
    // 💳 opened the pay page / pressed Pay / asked for the course in the bot (the last 7 days): on top, newest first
    const payAt = Math.max(Date.parse(d.checkoutAt || 0) || 0, Date.parse(d.paySeenAt || 0) || 0, Date.parse(d.payWantAt || 0) || 0);
    const pay = payAt && t - payAt < 7 * 864e5 ? { at: new Date(payAt).toISOString(), n: d.paySeenN || 0, checkout: !!d.checkoutAt && t - Date.parse(d.checkoutAt) < 7 * 864e5, bot: !!d.payWantAt } : null;
    if (!offer && !mt && !noTest && !pay) continue;
    rows.push({ gid: r.gid, name: r.name, cls: r.cls, mobile: r.mobile, crm: r.crm, last_in: r.last_in, updated_at: r.updated_at,
      tests: d.testsDone, free_total: d.freeTotal, via: d.via, app: d.app, paid: d.paid, closed: d.closed, open: WA.isOpen(d, now),
      offer_end: offer ? d.offerEnd : null, offer: offerOf(d, now), mt, no_test: noTest, acct: !!(d.acct && d.acct.code), push_on: !!d.pushOn, pay,
      _k: pay ? (pay.checkout ? -2e13 : -1e13) - payAt : offer || (mt ? 9e15 : 9.5e15) });
  }
  return rows.sort((a, b) => a._k - b._k).slice(0, 100).map(({ _k, ...r }) => r);
}
// the first-payment offer right now: { pct, end } or null (50 % for 24 h, then 30 % for 2 days; the team's 🎁 3 h offer first)
const offerOf = (d, now) => { const o = d.paid ? null : WA.offerNow(d, now); return o ? { pct: o.pct, end: o.end.toISOString() } : null; };
// ── 📋 follow-up steps ──
const FU_DEFAULT = [
  { name: 'पहिला संपर्क', color: '#e11d48', tpl: 'hello', wait: 1 },
  { name: 'Test आठवण', color: '#ea580c', tpl: 'remind', wait: 2 },
  { name: 'Result / सवलत', color: '#ca8a04', tpl: 'result', wait: 1 },
  { name: 'App Code + PIN', color: '#7c3aed', tpl: 'acct', wait: 2 },
  { name: 'पूर्ण course', color: '#2563eb', tpl: 'course', wait: 3 },
  { name: 'शेवटचा call', color: '#64748b', tpl: 'missed', wait: 0 },
];
async function fuSteps(env) { try { const s = JSON.parse((await S.kvGet(env, 'fu_steps')) || 'null'); return Array.isArray(s) && s.length ? s : FU_DEFAULT; } catch { return FU_DEFAULT; } }
const IST_MS = 5.5 * 3600e3;
const endOfToday = (t = Date.now()) => { const d = new Date(t + IST_MS); d.setUTCHours(23, 59, 59, 999); return d.getTime() - IST_MS; };
// where this family stands now: { step (1-based), due (ms) } — or null (not in the follow-up)
function fuOf(r, d, now, steps) {
  if (!r.mobile || d.paid || d.closed || d.tdemo || (d.fu && d.fu.done)) return null;   // teachers: their own list
  if (WA.isOpen(d, now)) return null;                         // talking to the bot right now: the bot does the work
  const f = d.fu ? { ...d.fu } : { step: 1, due: Date.parse(d.createdAt || '') || 0 };
  const at = name => steps.findIndex(s => s.tpl === name) + 1;   // a step by its message (0 = not in the list)
  const result = at('result'), app = at('acct');
  // what the family did, or the bot already sent, moves it on (never back)
  if (d.testsDone && result && f.step < result) { f.step = result; f.due = now.getTime(); }
  if (d.testsDone && d.lastInboundAt && result && f.step === result && (!d.fu || Date.parse(d.lastInboundAt) > (d.fu.setAt || 0))) { f.step = result + 1; f.due = now.getTime(); }
  if ((d.app || d.appAsked) && app && f.step === app) { f.step = app + 1; f.due = now.getTime(); }
  if (f.step > steps.length) return null;
  return f;
}
async function fuRows(env, now) {
  const steps = await fuSteps(env);
  const { results } = await env.DB.prepare("SELECT gid, name, cls, mobile, crm, last_in, updated_at, data FROM leads WHERE mobile IS NOT NULL AND (crm IS NULL OR crm NOT IN ('paid', 'closed')) ORDER BY updated_at DESC LIMIT 3000").all();
  const rows = [];
  for (const r of results || []) {
    const d = JSON.parse(r.data), f = fuOf(r, d, now, steps);
    if (!f) continue;
    rows.push({ gid: r.gid, name: r.name, cls: r.cls, mobile: r.mobile, crm: r.crm, last_in: r.last_in, updated_at: r.updated_at,
      tests: d.testsDone, free_total: d.freeTotal, app: d.app, acct: !!(d.acct && d.acct.code), labels: d.labels || [], place: d.place || '', sent: d.teamSent || 0,
      offer: offerOf(d, now), fu_step: f.step, fu_due: f.due });
  }
  return { steps, rows };
}

// 👩‍🏫 teachers from teacher ads (a demo booked): the ones to call now on top (asked / the bot flagged a call and the
// team has not spoken since), then the newest bookings; not the closed ones
async function teacherList(env) {
  const { results } = await env.DB.prepare("SELECT gid, name, cls, mobile, crm, last_in, created_at, updated_at, data FROM leads WHERE data LIKE '%\"tdemo\":{%' ORDER BY created_at DESC LIMIT 500").all();
  const now = new Date(), ms = x => Date.parse(x || '') || 0;
  const rows = [];
  for (const r of results || []) {
    const d = JSON.parse(r.data);
    if (!d.tdemo || d.closed) continue;
    const t = d.tdemo, touched = Math.max(ms(d.lastTeam && d.lastTeam.at), ms(d.teamSentAt));
    const callNow = r.crm === 'call' && ms(d.callAt) > touched;
    const T = WA.TSTEPS, step = t.doneAt ? T.length : Math.min(t.step || 0, T.length);
    const stage = t.doneAt || t.orderAt ? '💳 विद्यार्थी जोडले' : t.stage === 'steps' ? `Step ${step + 1}/${T.length} · ${T[step] ? T[step].title : ''}` : t.stage === 'making' ? '⏳ account बनत आहे' : t.stage === 'cls' || t.stage === 'name' ? '💬 माहिती देत आहे' : t.paperAt ? '📄 पेपर बनवला' : t.tLogin ? '✅ login झाला' : '🆕 बुक केलं';
    const mi = WA.meetInfo(d, now);   // 📅 booked for the coming Sunday's Live Demo?
    rows.push({ gid: r.gid, name: r.name, cls: r.cls, mobile: r.mobile, crm: r.crm, last_in: r.last_in, created_at: r.created_at, updated_at: r.updated_at,
      teacher: true, school: t.school || '', village: t.village || '', district: t.district || '', students: t.students || '', meet_booked: mi.booked, meet_when: mi.when,
      booked: t.bookedAt, stage: (mi.booked ? '📅 Demo बुक · ' : '') + stage, step, steps: T.length, stuck: t.stuck && !t.doneAt ? t.stuck : null, call_why: t.callWhy || '', course: t.course || '', call_now: callNow, open: WA.isOpen(d, now), sent: d.teamSent || 0,
      why: callNow ? (t.callWhy ? '📞 ' + t.callWhy : '📞 आत्ता call करा') : '', when: callNow ? 'लगेच' : '', _k: (callNow ? 0 : 1e15) - ms(t.bookedAt) });
  }
  return rows.sort((a, b) => a._k - b._k).slice(0, 300).map(({ _k, ...x }) => x);
}

// 📲 the free account exists (code + PIN) but the app is not in use yet: call and help install
async function noApp(env) {
  const { results } = await env.DB.prepare("SELECT gid, name, cls, mobile, crm, last_in, updated_at, data FROM leads WHERE crm IS NULL OR crm NOT IN ('paid', 'closed') ORDER BY updated_at DESC LIMIT 500").all();
  const rows = [], now = new Date();
  for (const r of results || []) {
    const d = JSON.parse(r.data);
    if (d.paid || d.closed || d.app || d.tdemo || !r.mobile || !(d.acct && d.acct.code)) continue;
    rows.push({ gid: r.gid, name: r.name, cls: r.cls, mobile: r.mobile, crm: r.crm, last_in: r.last_in, updated_at: r.updated_at,
      tests: d.testsDone, free_total: d.freeTotal, via: d.via, app: false, open: WA.isOpen(d, now), offer: offerOf(d, now), acct: true });
  }
  return rows.slice(0, 100);
}
// 👩‍🏫 teachers the team sent to the Admin (a teacher who came in through a parents' ad / call)
async function teacherFwd(env) {
  const { results } = await env.DB.prepare("SELECT gid, name, cls, mobile, updated_at, data FROM leads WHERE crm = 'teacher' ORDER BY updated_at DESC LIMIT 200").all();
  return (results || []).map(r => { const d = JSON.parse(r.data); return { gid: r.gid, name: r.name || d.name || '', cls: r.cls || '', mobile: r.mobile, fwd: d.teacherFwd || null, demo: d.teacherDemoAt || null }; });
}
async function crm(env, req, url, who) {
  if (req.method !== 'GET') deskMemoClear();   // a team / Admin change: the team home's kept lists are read again
  // 📞 the call desk (src/desk.js)
  if (url.pathname.startsWith('/crm/desk/')) {
    const ctx = { S, WA, json, withLead, act, appUsage, questions, teacherFwd, teacherList, paidMobiles };
    if (url.pathname === '/crm/desk/admin' && req.method === 'GET') {
      if (who.role !== 'admin') return json({ success: false, message: 'हे फक्त Admin करू शकतो' }, 403);
      return json({ success: true, data: await deskAdmin(env, url, ctx) });
    }
    return deskRoute(env, req, url, who, ctx);
  }
  const wl = (gid, fn) => withLead(env, gid, null, fn, { sync: false });   // a team action: no Render round trip
  const adminOnly = () => json({ success: false, message: 'हे फक्त Admin करू शकतो' }, 403);
  const parts = url.pathname.split('/').filter(Boolean);   // crm, …
  // 📊 where the leads came from (owner 2026-12-24): YouTube / Instagram / Facebook / WhatsApp Channel / Short "TEST" / ad /
  // other — how many came, gave a test, paid — the last 7 and 30 days
  if (parts[1] === 'sources' && req.method === 'GET') {
    if (who.role !== 'admin') return adminOnly();
    const q = since => env.DB.prepare(`SELECT COALESCE(json_extract(data, '$.src'), 'OLD') AS src, COUNT(*) AS n,
        SUM(CASE WHEN COALESCE(json_extract(data, '$.testsDone'), 0) > 0 THEN 1 ELSE 0 END) AS tested,
        SUM(CASE WHEN json_extract(data, '$.paid') THEN 1 ELSE 0 END) AS paid
      FROM leads WHERE created_at >= ? GROUP BY src ORDER BY n DESC`).bind(since).all();
    const [w, m] = await Promise.all([q(Date.now() - 7 * 864e5), q(Date.now() - 30 * 864e5)]);
    return json({ success: true, data: { week: w.results || [], month: m.results || [] } });
  }
  if (parts[1] === 'summary' && req.method === 'GET') {
    const month = S.istDay().slice(0, 7);
    const [today, fresh, grp, first, noapp, q, appfree, teamToday, nextyear, mc, jobsRow, costToday, lastTick, lastHook, teachers] = await Promise.all([
      todayList(env),
      newOnes(env),
      env.DB.prepare('SELECT crm, COUNT(*) AS n FROM leads GROUP BY crm').all(),
      callFirst(env), noApp(env), questions(env), appFree(env, false),
      S.kvGet(env, 'teamwa:' + S.istDay()),
      env.DB.prepare("SELECT COUNT(*) AS n FROM leads WHERE crm = 'closed' AND revisit_at IS NOT NULL AND revisit_at <= ?").bind(Date.now()).first(),
      env.DB.prepare("SELECT SUM(CAST(v AS REAL)) AS s FROM kv WHERE k LIKE ?").bind('cost:' + month + '%').first(),
      env.DB.prepare('SELECT COUNT(*) AS n FROM jobs').first(),
      S.todayCost(env), S.kvGet(env, 'last_tick'), S.kvGet(env, 'last_webhook'), teacherList(env),
    ]);
    const counts = {}; for (const r of grp.results || []) counts[r.crm || 'active'] = r.n;
    Object.assign(counts, { today: today.length, today_now: today.filter(r => r.cat <= 2).length, new: fresh.length, new_untouched: fresh.filter(r => !r.sent && !r.team).length, first: first.length, noapp: noapp.length, q: q.length, appfree: appfree.length, team_today: Number(teamToday) || 0, nextyear: nextyear.n, teachers: teachers.length, teachers_now: teachers.filter(r => r.call_now).length });
    const jobs = jobsRow.n;
    return json({ success: true, data: {
      counts, cost_today: costToday, cost_month: mc?.s || 0, cap: Number(env.DAILY_CAP_RS) || 0,
      last_tick: Number(lastTick) || null, last_webhook: Number(lastHook) || null,
      bot_off: env.BOT_OFF === '1', jobs, bot_number: WA.CONFIG.botNumber, team_number: WA.CONFIG.teamNumber, me: who,
    } });
  }
  if (parts[1] === 'list' && req.method === 'GET' && url.searchParams.get('list') === 'q') return json({ success: true, data: await questions(env) });
  if (parts[1] === 'list' && req.method === 'GET' && url.searchParams.get('list') === 'teacher') return json({ success: true, data: await teacherList(env) });
  if (parts[1] === 'list' && req.method === 'GET' && url.searchParams.get('list') === 'one') return json({ success: true, data: await oneList(env) });
  // 📞 1-to-1 demo times (Admin): GET the settings in use, POST new ones
  // 📣 one message to the teachers (Admin): dry = only who / what would go; else sends (free window, once a day)
  if (parts[1] === 'teacher-nudge' && req.method === 'POST') {
    if (who.role !== 'admin') return json({ success: false, message: 'हे फक्त Admin करू शकतो' }, 403);
    const body = await req.json().catch(() => ({})), dry = body.dry !== false;
    await loadOne(env);
    const { results } = await env.DB.prepare("SELECT gid FROM leads WHERE data LIKE '%\"tdemo\":{%' ORDER BY created_at").all();
    const rows = [];
    for (const r of results || []) {
      if (dry) {
        const lead = await S.getLead(env, r.gid); if (!lead) continue;
        const x = WA.teacherNudge(lead, new Date());   // a copy: nothing saved
        rows.push({ gid: r.gid, name: lead.name, mobile: lead.mobile, kind: x.kind, text: (x.out.find(o => o.to === 'wa') || {}).text || '', btn: ((x.out.find(o => o.to === 'wa') || {}).buttons || [])[0] || null });
      } else {
        let kind = '';
        try { await wl(r.gid, (lead, now) => { const x = WA.teacherNudge(lead, now); kind = x.kind; return x.out; }); } catch (e) { kind = 'error: ' + e.message; }
        rows.push({ gid: r.gid, kind });
        if (['follow', 'login', 'invite', 'form'].includes(kind)) await act(env, who, r.gid, 'nudge', kind);
      }
    }
    const count = {}; for (const x of rows) count[x.kind || 'skip'] = (count[x.kind || 'skip'] || 0) + 1;
    return json({ success: true, data: { dry, count, rows } });
  }
  if (parts[1] === 'one-cfg' && req.method === 'GET') { await loadOne(env, true); return json({ success: true, data: WA.CONFIG.one }); }
  if (parts[1] === 'one-cfg' && req.method === 'POST') {
    if (who.role !== 'admin') return json({ success: false, message: 'हे फक्त Admin करू शकतो' }, 403);
    const c = cleanOneCfg(await req.json().catch(() => ({})));
    await S.kvSet(env, 'one_cfg', JSON.stringify(c));
    await loadOne(env, true);
    return json({ success: true, data: WA.CONFIG.one });
  }
  if (parts[1] === 'list' && req.method === 'GET' && url.searchParams.get('list') === 'new') return json({ success: true, data: await newOnes(env) });
  if (parts[1] === 'list' && req.method === 'GET' && url.searchParams.get('list') === 'today') return json({ success: true, data: await todayList(env) });
  if (parts[1] === 'list' && req.method === 'GET' && url.searchParams.get('list') === 'appfree') return json({ success: true, data: await appFree(env) });
  // 🔄 Sync ↔ CRM check (Admin): every family the CRM has, by its id and number
  if (parts[1] === 'gids' && req.method === 'GET') {
    if (who.role !== 'admin') return adminOnly();
    const { results } = await env.DB.prepare('SELECT gid, mobile FROM leads').all();
    return json({ success: true, data: results || [] });
  }
  // 📊 the caller's own day (the NKs Team app's "माझं काम")
  if (parts[1] === 'my' && req.method === 'GET') {
    const day = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('day') || '') ? url.searchParams.get('day') : S.istDay();
    const from = Date.parse(day + 'T00:00:00+05:30');
    const { results } = await env.DB.prepare('SELECT action, COUNT(*) AS n FROM acts WHERE by_id = ? AND at >= ? AND at < ? GROUP BY action').bind(who.id, from, from + 864e5).all();
    const counts = {}; for (const r of results || []) counts[r.action] = r.n;
    return json({ success: true, data: { day, name: who.name, counts } });
  }
  // 👥 the team's work (Admin only): per person for a day + the latest things done
  if (parts[1] === 'acts' && req.method === 'GET') {
    if (who.role !== 'admin') return adminOnly();
    const day = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('day') || '') ? url.searchParams.get('day') : S.istDay();
    const from = Date.parse(day + 'T00:00:00+05:30'), by = String(url.searchParams.get('by') || '');
    const { results: sum } = await env.DB.prepare('SELECT by_id, by_name, action, COUNT(*) AS n, MAX(at) AS last FROM acts WHERE at >= ? AND at < ? GROUP BY by_id, action').bind(from, from + 864e5).all();
    const people = {};
    for (const r of sum || []) { const p = people[r.by_id] ||= { id: r.by_id, name: r.by_name, total: 0, counts: {}, last: 0 }; p.counts[r.action] = r.n; p.total += r.n; p.last = Math.max(p.last, r.last); }
    const { results: list } = await env.DB.prepare(`SELECT a.at, a.by_id, a.by_name, a.gid, a.action, a.detail, l.name, l.mobile FROM acts a LEFT JOIN leads l ON l.gid = a.gid WHERE a.at >= ? AND a.at < ? ${by ? 'AND a.by_id = ?' : ''} ORDER BY a.at DESC LIMIT 300`).bind(...(by ? [from, from + 864e5, by] : [from, from + 864e5])).all();
    return json({ success: true, data: { day, people: Object.values(people).sort((a, b) => b.total - a.total), list: list || [], names: ACT_NAMES } });
  }
  if (parts[1] === 'list' && req.method === 'GET' && url.searchParams.get('list') === 'first') return json({ success: true, data: await callFirst(env) });
  if (parts[1] === 'list' && req.method === 'GET' && url.searchParams.get('list') === 'noapp') return json({ success: true, data: await noApp(env) });
  if (parts[1] === 'list' && req.method === 'GET') {
    const list = url.searchParams.get('list') || 'all', q = (url.searchParams.get('q') || '').trim();
    const off = Math.max(0, Number(url.searchParams.get('offset')) || 0);
    const where = [], args = [];
    if (LISTS.includes(list)) { where.push('crm = ?'); args.push(list); if (list === 'call') where.push("data NOT LIKE '%\"tdemo\":{%'"); }
    else if (list === 'active') where.push('crm IS NULL');
    else if (list === 'nextyear') { where.push("crm = 'closed' AND revisit_at IS NOT NULL AND revisit_at <= ?"); args.push(Date.now()); }
    if (q) { where.push('(name LIKE ? OR mobile LIKE ? OR gid LIKE ?)'); args.push(`%${q}%`, `%${q}%`, `%${q.toUpperCase()}%`); }
    const lab = String(url.searchParams.get('label') || '');
    if (/^l[a-z0-9]{3,20}$/.test(lab)) { where.push('data LIKE ?'); args.push(`%"${lab}"%`); }
    const sql = `SELECT gid, name, cls, mobile, crm, last_in, updated_at, data FROM leads ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY updated_at DESC LIMIT 50 OFFSET ?`;
    const { results } = await env.DB.prepare(sql).bind(...args, off).all();
    const now = new Date();
    return json({ success: true, data: (results || []).map(r => {
      const d = JSON.parse(r.data);
      return { gid: r.gid, name: r.name, cls: r.cls, mobile: r.mobile, crm: r.crm, last_in: r.last_in, updated_at: r.updated_at,
        tests: d.testsDone, free_total: d.freeTotal, via: d.via, app: d.app, paid: d.paid, daily: d.daily, closed: d.closed, revisit_at: d.revisitAt, open: WA.isOpen(d, now),
        offer: offerOf(d, now), mt: d.mtLast || null, acct: !!(d.acct && d.acct.code), push_on: !!d.pushOn, labels: d.labels || [], place: d.place || '', sent: d.teamSent || 0 };
    }) });
  }
  // 📋 follow-up: the steps with their counts (all / due today), one step's families, the steps' settings
  if (parts[1] === 'fu' && !parts[2] && req.method === 'GET') {
    const now = new Date(), { steps, rows } = await fuRows(env, now), end = endOfToday();
    return json({ success: true, data: { steps, counts: steps.map((s, i) => ({ step: i + 1, total: rows.filter(r => r.fu_step === i + 1).length, due: rows.filter(r => r.fu_step === i + 1 && r.fu_due <= end).length })) } });
  }
  if (parts[1] === 'fu' && parts[2] === 'list' && req.method === 'GET') {
    const now = new Date(), { rows } = await fuRows(env, now), end = endOfToday();
    const all = url.searchParams.get('step') === 'all', step = Number(url.searchParams.get('step')) || 1, dueOnly = url.searchParams.get('due') === '1';
    return json({ success: true, data: rows.filter(r => (all || r.fu_step === step) && (!dueOnly || r.fu_due <= end)).sort((a, b) => a.fu_step - b.fu_step || a.fu_due - b.fu_due).slice(0, 300) });
  }
  if (parts[1] === 'fu' && parts[2] === 'steps' && req.method === 'POST') {
    if (who.role !== 'admin') return adminOnly();
    const body = await req.json().catch(() => ({}));
    const list = (Array.isArray(body.steps) ? body.steps : []).slice(0, 12).map((s, i) => ({
      name: String(s.name || '').trim().slice(0, 40), color: /^#[0-9a-f]{6}$/i.test(s.color || '') ? s.color : LABEL_COLORS[i % LABEL_COLORS.length],
      tpl: String(s.tpl || '').slice(0, 30), wait: Math.max(0, Math.min(30, Number(s.wait) || 0)),
    })).filter(s => s.name && s.tpl);
    await S.kvSet(env, 'fu_steps', JSON.stringify(list.length ? list : FU_DEFAULT));
    return json({ success: true, data: list.length ? list : FU_DEFAULT });
  }
  if (parts[1] === 'labels' && req.method === 'GET') return json({ success: true, data: await getLabels(env) });
  if (parts[1] === 'labels' && req.method === 'POST') {
    if (who.role !== 'admin') return adminOnly();
    const body = await req.json().catch(() => ({}));
    const list = (Array.isArray(body.labels) ? body.labels : []).slice(0, 40).map((l, i) => ({
      id: /^l[a-z0-9]{3,20}$/.test(l.id || '') ? l.id : 'l' + Date.now().toString(36) + i,
      name: String(l.name || '').trim().slice(0, 40), color: /^#[0-9a-f]{6}$/i.test(l.color || '') ? l.color : LABEL_COLORS[i % LABEL_COLORS.length],
    })).filter(l => l.name);
    await S.kvSet(env, 'labels', JSON.stringify(list));
    return json({ success: true, data: list });
  }
  if (parts[1] === 'templates' && req.method === 'GET') { let t = null; try { t = JSON.parse((await S.kvGet(env, 'templates')) || 'null'); } catch {} return json({ success: true, data: t }); }
  if (parts[1] === 'templates' && req.method === 'POST') {
    if (who.role !== 'admin') return adminOnly();
    const body = await req.json().catch(() => ({}));
    const list = Array.isArray(body.templates) ? body.templates.slice(0, 30).map(t => ({ id: String(t.id || '').slice(0, 30), title: String(t.title || '').slice(0, 60), when: String(t.when || '').slice(0, 80), text: String(t.text || '').slice(0, 1500) })).filter(t => t.title && t.text) : null;
    await S.kvSet(env, 'templates', JSON.stringify(list));
    return json({ success: true, data: list });
  }
  if (parts[1] === 'label-stats' && req.method === 'GET') {
    const lab = String(url.searchParams.get('label') || '');
    if (!/^l[a-z0-9]{3,20}$/.test(lab)) return json({ success: false }, 400);
    const { results } = await env.DB.prepare('SELECT crm, data FROM leads WHERE data LIKE ?').bind(`%"${lab}"%`).all();
    const s = { total: 0, sent: 0, replied: 0, tested: 0, app: 0, paid: 0 };
    for (const r of results || []) { const d = JSON.parse(r.data); s.total++; if (d.teamSent) s.sent++; if (d.lastInboundAt) s.replied++; if (d.testsDone) s.tested++; if (d.app) s.app++; if (d.paid) s.paid++; }
    return json({ success: true, data: s });
  }
  if (parts[1] === 'lead' && GID.test(parts[2] || '')) {
    const gid = parts[2];
    if (req.method === 'GET' && !parts[3]) {
      const lead = await S.getLead(env, gid);
      if (!lead) return json({ success: false, message: 'Lead नाही' }, 404);
      const { results } = await env.DB.prepare('SELECT dir, kind, cost, body, status, at FROM msgs WHERE gid = ? ORDER BY at DESC, id DESC LIMIT 300').bind(gid).all();
      const steps = await fuSteps(env);
      const usage = (await Promise.race([appUsage(env, [gid]), new Promise(r => setTimeout(() => r({}), 1200))]))[gid] || null;   // "शेवटचं app मध्ये: …" (never waits long)
      return json({ success: true, data: { lead, usage, offer: offerOf(lead, new Date()), open: WA.isOpen(lead, new Date()), msgs: (results || []).reverse(), fu: fuOf({ mobile: lead.mobile }, lead, new Date(), steps), fu_steps: steps } });
    }
    if (req.method !== 'POST') return json({ success: false }, 405);
    const body = await req.json().catch(() => ({}));
    if (!(await S.getLead(env, gid))) return json({ success: false, message: 'Lead नाही' }, 404);
    if (parts[3] === 'call') {
      if (!['will_pay', 'later', 'not_interested'].includes(body.result)) return json({ success: false, message: 'result?' }, 400);
      const r = await wl(gid, (lead, now) => WA.event(lead, 'call', { result: body.result, reason: String(body.reason || '').slice(0, 60), at: String(body.at || '').slice(0, 30) }, now));
      await act(env, who, gid, { will_pay: 'paying', later: 'later', not_interested: 'close' }[body.result], body.reason || body.at || '');
      return json({ success: true, data: r });
    }
    if (parts[3] === 'team') await act(env, who, gid, 'wa', 'bot link');
    if (parts[3] === 'team') return json({ success: true, data: await wl(gid, (lead, now) => WA.event(lead, 'manual_wa', { text: body.text ? String(body.text).slice(0, 1000) : '' }, now)) });
    if (parts[3] === 'bot-template' && who.role !== 'admin') return adminOnly();
    if (parts[3] === 'bot-template') return json({ success: true, data: await wl(gid, (lead, now) => WA.event(lead, 'manual_wa', { via: 'bot' }, now)) });
    // 📞 1-to-1 demo: ✅ झाला / 📵 उचलला नाही / ❌ रद्द
    if (parts[3] === 'one') {
      const action = ['done', 'noans', 'cancel'].includes(body.action) ? body.action : null;
      if (!action) return json({ success: false, message: 'action?' }, 400);
      await loadOne(env);
      let free = null, had = false;
      await wl(gid, (lead, now) => { had = !!(lead.tdemo && lead.tdemo.one && lead.tdemo.one.status === 'booked'); const r = WA.oneAct(lead, action, now, false); free = r.free; return r.out; });
      if (!had) return json({ success: false, message: '1-to-1 demo बुक नाही' }, 409);
      await oneFree(env, free, gid);
      await act(env, who, gid, 'one_' + action, '');
      return json({ success: true });
    }
    if (parts[3] === 'reply') {
      // the team answers inside the bot chat — only while the window is open (free)
      const text = String(body.text || '').trim().slice(0, 1000);
      if (!text) return json({ success: false, message: 'मजकूर लिहा' }, 400);
      let closed = false;
      await wl(gid, (lead, now) => {
        if (!WA.isOpen(lead, now)) { closed = true; return []; }
        if (lead.question) lead.question.answered = now.toISOString();
        lead.teamSent = (lead.teamSent || 0) + 1; lead.teamSentAt = now.toISOString();   // 🆕 "संपर्क झाला"
        // 📞 call desk: the ready message's own button goes with it (free inside the window)
        const btn = body.btn === 'pay' ? { url: WA.L.pay(gid), label: '💳 Pay करा' } : body.btn === 'app' ? { url: lead.acct && lead.acct.code ? WA.CONFIG.play : WA.L.app(gid), label: '📲 App Download' } : null;
        return [{ to: 'wa', kind: 'service', cost: 0, text, buttons: btn ? [btn] : [] }];
      });
      if (!closed) await act(env, who, gid, 'reply', text);
      return closed ? json({ success: false, message: 'खिडकी बंद आहे — टीमच्या WhatsApp वरून पाठवा.' }, 409) : json({ success: true });
    }
    if (parts[3] === 'labels') {
      const ids = (Array.isArray(body.labels) ? body.labels : []).filter(x => /^l[a-z0-9]{3,20}$/.test(x)).slice(0, 20);
      await wl(gid, lead => { lead.labels = ids; return []; });
      await act(env, who, gid, 'labels', ids.join(','));
      return json({ success: true });
    }
    // the team opened WhatsApp / SMS with a ready message (from its own phone): counted, noted in the chat
    if (parts[3] === 'sent') {
      const via = body.via === 'sms' ? 'SMS' : 'WhatsApp', tpl = String(body.tpl || '').slice(0, 60);
      const steps = await fuSteps(env);
      let moved = '';
      await wl(gid, (lead, now) => {
        lead.teamSent = (lead.teamSent || 0) + 1; lead.teamSentAt = now.toISOString();
        const f = fuOf({ mobile: lead.mobile }, lead, now, steps);
        // this step's message (or "advance" from 📤 आजचे पाठवा): on to the next step, due after this step's days
        if (f && (body.advance || (body.tpl_id && steps[f.step - 1] && steps[f.step - 1].tpl === body.tpl_id))) {
          const cur = steps[f.step - 1];
          lead.fu = f.step >= steps.length ? { step: f.step, done: true, setAt: now.getTime() } : { step: f.step + 1, due: now.getTime() + (cur.wait || 0) * 864e5, setAt: now.getTime() };
          moved = lead.fu.done ? ` → 📋 follow-up पूर्ण` : ` → 📋 Step ${lead.fu.step} (${steps[lead.fu.step - 1].name})`;
        }
        return [];
      });
      await S.addMsg(env, { gid, dir: 'team', body: `📱 ${who.name} — ${via}: ${tpl}${moved}${body.text ? '\n' + String(body.text).slice(0, 800) : ''}` });
      await act(env, who, gid, via === 'SMS' ? 'sms' : 'wa', tpl + moved);
      if (via === 'WhatsApp') await env.DB.prepare("INSERT INTO kv (k, v) VALUES (?1, '1') ON CONFLICT(k) DO UPDATE SET v = CAST(CAST(v AS INTEGER) + 1 AS TEXT)").bind('teamwa:' + S.istDay()).run();
      return json({ success: true });
    }
    if (parts[3] === 'fu') {
      const steps = await fuSteps(env), t = Date.now();
      await wl(gid, (lead, now) => {
        const f = fuOf({ mobile: lead.mobile }, lead, now, steps) || { step: 1 };
        if (body.action === 'snooze') lead.fu = { step: f.step, due: endOfToday() + 1, setAt: t };                 // tomorrow
        // ⏭ the team called / did this step by hand: on to the next one, due after this step's days
        else if (body.action === 'next') lead.fu = f.step >= steps.length ? { step: f.step, done: true, setAt: t } : { step: f.step + 1, due: t + ((steps[f.step - 1] || {}).wait || 0) * 864e5, setAt: t };
        else if (body.action === 'set') lead.fu = { step: Math.max(1, Math.min(steps.length, Number(body.step) || 1)), due: t, setAt: t };
        else if (body.action === 'done') lead.fu = { step: f.step, done: true, setAt: t };
        else if (body.action === 'restart') lead.fu = { step: 1, due: t, setAt: t };
        return [];
      });
      await act(env, who, gid, body.action === 'next' ? 'next' : 'step', `${body.action}${body.step ? ' ' + body.step : ''}`);
      return json({ success: true });
    }
    if (parts[3] === 'note') { await S.addMsg(env, { gid, dir: 'log', kind: 'NOTE', body: `${who.role === 'staff' ? who.name + ': ' : ''}${String(body.text || '').slice(0, 500)}` }); await act(env, who, gid, 'note', body.text); return json({ success: true }); }
    // ❓ the parent's question was answered (on a call / from the team's phone)
    if (parts[3] === 'answered') {
      await wl(gid, (lead, now) => { if (lead.question) lead.question.answered = now.toISOString(); return [{ to: 'log', tag: 'Q', text: `✅ ${who.name}: प्रश्नाचं उत्तर दिलं.${body.text ? ' ' + String(body.text).slice(0, 200) : ''}` }]; });
      await act(env, who, gid, 'answered', body.text || '');
      return json({ success: true });
    }
    // something done on Render for this family from the CRM (➕ a family, 🔑 Code + PIN, 🏆 reminder): counted for the person
    if (parts[3] === 'act') {
      const a = ['add', 'acct', 'mt', 'offer'].includes(body.action) ? body.action : null;
      if (!a) return json({ success: false, message: 'action?' }, 400);
      await act(env, who, gid, a, body.detail || '');
      return json({ success: true });
    }
    // 📞 the result of a call / a card, in one tap, always with a reason: on to the next step, or closed —
    // next | paying | later (at) | noanswer | close (reason)
    if (parts[3] === 'outcome') {
      const res = String(body.result || ''), reason = String(body.reason || '').trim().slice(0, 200), steps = await fuSteps(env), t = Date.now();
      if (!['next', 'paying', 'later', 'noanswer', 'close'].includes(res)) return json({ success: false, message: 'result?' }, 400);
      if (['next', 'close'].includes(res) && reason.length < 2) return json({ success: false, message: 'कारण / काय बोललो ते लिहा' }, 400);
      let team = [];
      await wl(gid, (lead, now) => {
        const out = [], f = fuOf({ mobile: lead.mobile }, lead, now, steps) || { step: 1 };
        const tag = `📞 ${who.name}: ${ACT_NAMES[res]}${reason ? ' — ' + reason : ''}`;
        if (res === 'next' || res === 'paying') lead.fu = f.step >= steps.length ? { step: f.step, done: true, setAt: t } : { step: f.step + 1, due: t + ((steps[f.step - 1] || {}).wait || 0) * 864e5, setAt: t };
        if (res === 'paying') out.push(...WA.event(lead, 'call', { result: 'will_pay' }, now));
        if (res === 'later') {
          const at = Date.parse(String(body.at || '')) || endOfToday() + 1;
          lead.fu = { step: f.step, due: at, setAt: t };
          out.push(...WA.event(lead, 'call', { result: 'later', at: String(body.at || 'उद्या') }, now));
        }
        if (res === 'noanswer') {
          lead.noAnswer = (lead.noAnswer || 0) + 1;
          // tomorrow again; the third time in a row: the next step (its message may get an answer the call did not)
          if (lead.noAnswer % 3 === 0 && f.step < steps.length) lead.fu = { step: f.step + 1, due: endOfToday() + 1, setAt: t };
          else lead.fu = { step: f.step, due: endOfToday() + 1, setAt: t };
          if (lead.tdemo) out.push(...WA.teacherNoAnswer(lead, now));   // 👩‍🏫 a teacher: the Live Demo / call-us message at once
        }
        if (res !== 'noanswer') lead.noAnswer = 0;
        if (res === 'close') { out.push(...WA.event(lead, 'call', { result: 'not_interested', reason }, now)); lead.fu = { step: f.step, done: true, setAt: t }; }
        if (lead.question && res !== 'noanswer') lead.question.answered = now.toISOString();
        lead.lastTeam = { by: who.name, at: now.toISOString(), result: res, reason };
        out.push({ to: 'log', tag: 'CALL', text: tag + (res === 'noanswer' ? ` (${lead.noAnswer} वेळा)` : '') });
        return out;
      }).then(r => { team = r.team || []; });
      await act(env, who, gid, res, reason || body.at || '');
      return json({ success: true, data: { team } });
    }
  }
  return json({ success: false, message: 'Not found' }, 404);
}

async function teacherAdLead(env, b, mobile, name, school) {
  const now = new Date();
  const tdemo = {
    bookedAt: now.toISOString(), school, ad: String(b.ad || '').slice(0, 40), course: String(b.course || '').slice(0, 120),
    tCode: String(b.teacher_code || ''), tPin: String(b.teacher_pin || ''), sCode: String(b.student_code || ''), sPin: String(b.student_pin || ''),
    until: String(b.until || ''),
  };
  const known = await S.kvGet(env, 'demo:' + mobile) || await S.phoneGid(env, mobile);
  let gid = known && GID.test(known) ? known : null;
  let lead = gid ? await S.getLead(env, gid) : null;
  if (lead) {
    // the same number again: keep what is there (no new codes), just mark it
    if (!lead.tdemo) { lead.tdemo = tdemo; lead.cls = 'Teacher (Ad)'; }
    lead.crm = 'call'; lead.callAt = now.toISOString();
    await S.saveLead(env, lead, WA.nextDue(lead, now));
    await S.addMsg(env, { gid, mobile, dir: 'log', kind: 'TDEMO', body: '🎯 हाच नंबर पुन्हा demo बुक करायला आला → call करा.' });
    return { success: true, gid, again: true };
  }
  gid = newGid();
  lead = WA.createLead({ gid, name: name || 'Teacher', source: 'teacher_ad' }, now);
  Object.assign(lead, { mobile, cls: 'Teacher (Ad)', via: 'teacher_ad', tdemo, crm: 'call', callAt: now.toISOString() });
  lead.labels = [await labelIdFor(env, 'Teacher (Ad)')].filter(Boolean);
  await S.ensureRow(env, lead);
  await S.saveLead(env, lead, WA.nextDue(lead, now));
  await S.addMsg(env, { gid, mobile, dir: 'in', body: `🎯 Teacher ad मधून demo बुक: ${name || '-'} · ${school || '-'}${tdemo.ad ? ' · ad ' + tdemo.ad : ''}\nशिक्षक ${tdemo.tCode} · school demo विद्यार्थी ${tdemo.sCode}` });
  await S.kvSet(env, 'demo:' + mobile, gid);
  await S.setPhone(env, mobile, gid);
  return { success: true, gid };
}

// ── 🎬 teachers' demo: one lead per number, label "Demo – Teacher", the bot never writes to it (stopped) ──
async function demoLead(env, req) {
  const b = await req.json().catch(() => ({}));
  const mobile = String(b.mobile || '').replace(/\D/g, '').slice(-10);
  if (!/^[6-9]\d{9}$/.test(mobile)) return { success: false, message: 'mobile?' };
  const name = String(b.name || '').trim().slice(0, 60), school = String(b.school || '').trim().slice(0, 80);
  // at most 30 sign-ins an hour from one address (one class demo = a few dozen phones, on different addresses mostly)
  const ip = req.headers.get('CF-Connecting-IP') || 'x', rk = `demorl:${ip}:${new Date().toISOString().slice(0, 13)}`;
  const n = Number(await S.kvGet(env, rk)) || 0;
  if (n >= 30 && !(b.kind === 'teacher_ad' && keyOk(env, req))) return { success: false, message: 'busy' };   // Render's own calls: no address limit
  await S.kvSet(env, rk, n + 1);
  const now = new Date();
  // 🎯 a teacher who booked a demo from an ad (Render, with its key): CRM "Teacher (Ad)" + the 48-hour journey
  if (b.kind === 'teacher_ad' && keyOk(env, req)) return teacherAdLead(env, b, mobile, name, school);
  const known = await S.kvGet(env, 'demo:' + mobile);
  if (known && GID.test(known)) {
    const lead = await S.getLead(env, known);
    if (lead) {
      lead.demoSeen = (lead.demoSeen || 1) + 1; lead.demoLastAt = now.toISOString();
      if (name && (!lead.name || lead.name === 'Demo Teacher')) lead.name = name;
      await S.saveLead(env, lead, null);
      await S.addMsg(env, { gid: known, mobile, dir: 'in', body: `🎬 Demo पुन्हा उघडला${school ? ' · ' + school : ''}` });
      return { success: true, gid: known, again: true };
    }
  }
  const gid = newGid();
  const lead = WA.createLead({ gid, name: name || 'Demo Teacher', source: 'demo' }, now);
  Object.assign(lead, { mobile, cls: 'Demo – Teacher', via: 'demo', stopped: true, crm: 'call', demo: { school, at: now.toISOString() } });
  lead.labels = [await labelIdFor(env, 'Demo – Teacher')].filter(Boolean);
  await S.ensureRow(env, lead);
  await S.saveLead(env, lead, null);
  await S.addMsg(env, { gid, mobile, dir: 'in', body: `🎬 Teacher demo पाहिला: ${name || '-'}${school ? ' · ' + school : ''}` });
  await S.kvSet(env, 'demo:' + mobile, gid);
  return { success: true, gid };
}

export default {
  async fetch(req, env, ctx) {
    configure(env);
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    try {
      if (url.pathname === '/health') return json({ ok: true });
      // 📅 the teachers' Live Demo booking page (nkseduorbit.in/live-demo?g=<gid>&t=<the teacher's own token>)
      if (url.pathname === '/meet/info' && req.method === 'GET') return json(await meetPageInfo(env, url));
      if (url.pathname === '/meet/book' && req.method === 'POST') return json(await meetPageBook(env, req));
      if (url.pathname === '/meet/cancel' && req.method === 'POST') return json(await meetPageCancel(env, req));
      // 🎬 the teachers' demo (nkseduorbit.in/demo, a static page): name + number at its login → a CRM lead to call
      if (url.pathname === '/demo/lead' && req.method === 'POST') return json(await demoLead(env, req));
      // 🤖 checking the AI's answers before AI_ON (AI_TEST_KEY: a secret only for this)
      if (url.pathname === '/ai/test' && req.method === 'POST') {
        if (!env.AI_TEST_KEY || !sameHex(req.headers.get('X-AI-Test') || '', env.AI_TEST_KEY)) return json({ success: false }, 401);
        const b = await req.json().catch(() => ({}));
        if (b.list) return json({ success: true, data: await geminiModels(env) });
        const now = new Date();
        let lead = GID.test(String(b.gid || '')) ? await S.getLead(env, b.gid) : null;
        if (!lead) { lead = WA.createLead({ gid: 'AB12CD34EF', source: 'ctwa' }, now); lead.cls = b.cls || '8th NMMS EXAM 26-27 BATCH'; lead.freeTotal = 21; lead.totalTests = 331; lead.prices = { monthly: 149, yearly: 499 }; }
        const classes = await classList(env, S), out = [];
        // the whole path a parent's message takes (rules → AI), on a copy — nothing is saved or sent
        if (b.inbound) {
          const res = [];
          for (const text of [].concat(b.inbound).slice(0, 10)) {
            const outs = await aiTry(env, lead, WA.inbound(lead, text, now), now);
            res.push({ q: text, out: outs.filter(o => o.to === 'wa' || o.to === 'log').map(o => (o.to === 'log' ? '[' + o.tag + '] ' : '> ') + String(o.text || '').slice(0, 300)) });
          }
          return json({ success: true, data: res });
        }
        if (b.facts) { const A = await import('./ai.js'); return json({ success: true, err: A.classErr, data: A.facts(lead, now, WA, classes) }); }
        for (const q of (b.questions || []).slice(0, 15)) out.push({ q, ...(await aiAnswer(env, lead, q, now, WA, classes, b.model)) });
        return json({ success: true, data: out });
      }
      if (url.pathname === '/webhook' && req.method === 'GET') {
        const p = url.searchParams;
        if (p.get('hub.mode') === 'subscribe' && env.VERIFY_TOKEN && p.get('hub.verify_token') === env.VERIFY_TOKEN) return new Response(p.get('hub.challenge') || '', { status: 200 });
        return new Response('forbidden', { status: 403 });
      }
      if (url.pathname === '/webhook' && req.method === 'POST') {
        const raw = await req.text();
        if (!(await validSignature(env, raw, req.headers.get('X-Hub-Signature-256')))) return new Response('bad signature', { status: 401 });
        let payload; try { payload = JSON.parse(raw); } catch { return new Response('bad json', { status: 400 }); }
        ctx.waitUntil(onWebhook(env, payload));   // answer Meta at once, work after
        return new Response('ok', { status: 200 });
      }
      if (url.pathname === '/event' && req.method === 'POST') {
        if (!keyOk(env, req)) return json({ success: false }, 401);
        const b = await req.json().catch(() => ({}));
        const gid = String(b.gid || '').toUpperCase();
        if (!GID.test(gid) || !b.type) return json({ success: false, message: 'gid / type?' }, 400);
        if (b.type === 'form_number' && b.data && b.data.label) b.data.labelId = await labelIdFor(env, b.data.label);
        let carry = null;
        if (b.type === 'form_number' && b.mobile) {
          const mob = String(b.mobile).slice(-10), old = await S.phoneGid(env, mob);
          if (!old) await S.setPhone(env, mob, gid);
          else if (old !== gid) {
            // this number talked to the bot as a new family whose class was never known: that chat goes on here
            const o = await S.getLead(env, old);
            if (o && !o.cls && !o.testsDone && !o.paid) {
              carry = { lastInboundAt: o.lastInboundAt, unanswered: o.unanswered || 0, daily: o.daily, ctwaUntil: o.ctwaUntil, welcomed: o.welcomed };
              await withLead(env, old, null, l => { l.closed = 'जोडला: ' + gid; l.stopped = true; l.crm = 'closed'; return [{ to: 'log', tag: 'MERGE', text: `याच नंबरने website वर class / नाव दिलं → बोलणं lead ${gid} मध्ये पुढे.` }]; });
              await S.setPhone(env, mob, gid);
            }
          }
        }
        const r = await withLead(env, gid, b.mobile ? String(b.mobile).slice(-10) : null, (lead, now) => {
          const out = [];
          if (carry) {
            for (const [k, v] of Object.entries(carry)) if (v != null && lead[k] == null) lead[k] = v;
            if (carry.lastInboundAt) { lead.via = 'wa'; if (lead.crm === 'form') lead.crm = null; }
            out.push({ to: 'log', tag: 'MERGE', text: 'हा पालक आधी bot शी बोलला होता (class नव्हता) → ते बोलणं इथे जोडलं.' });
          }
          if (b.sync) {
            // with a test result, the counters come from the event itself (else the first test would look like a later one)
            const sync = { ...b.sync };
            if (b.type === 'test_done') for (const k of ['firstTestAt', 'offerEnd', 'testsDone', 'last']) delete sync[k];
            out.push(...WA.event(lead, 'sync', sync, now)); lead.syncedAt = now.toISOString();
          }
          if (b.type !== 'sync') out.push(...WA.event(lead, b.type, b.data || {}, now));
          return out;
        });
        // 💳 a payment: counted for the team member who last handled the family (call desk)
        if (b.type === 'paid') await creditPaid(env, act, await S.getLead(env, gid), b.data && b.data.amount).catch(() => {});
        // 👩‍🏫 a teacher's news may ask Render for something (the team's push): now, after answering Render
        if (b.type === 'tdemo') ctx.waitUntil(runJobs(env, 3).catch(() => {}));
        return json({ success: true, data: r });
      }
      // ⏰ Render tells us whether ads are running (it cannot be asked without waking it): ping only then
      if (url.pathname === '/ads-state' && req.method === 'POST') {
        if (!keyOk(env, req)) return json({ success: false }, 401);
        const b = await req.json().catch(() => ({}));
        // 🔔 wake: the times (ms) Render must be awake for notifications / papers — the "gajar"
        const wake = (Array.isArray(b.wake) ? b.wake : []).map(Number).filter(Number.isFinite).slice(0, 100);
        await S.kvSet(env, 'ads_on', JSON.stringify({ on: b.on === true, wake, at: Date.now() }));
        return json({ success: true });
      }
      if (url.pathname === '/tick' && req.method === 'POST') { if (!keyOk(env, req)) return json({ success: false }, 401); return json({ success: true, data: await runTick(env) }); }
      if (url.pathname === '/tick-one' && req.method === 'POST') {
        if (!keyOk(env, req)) return json({ success: false }, 401);
        const gid = url.searchParams.get('gid') || '';
        if (!GID.test(gid)) return json({ success: false }, 400);
        await tickOne(env, gid); return json({ success: true });
      }
      if (url.pathname.startsWith('/crm/')) {
        const who = await adminOk(env, req);
        if (!who) return json({ success: false, message: 'Admin login हवा' }, 401);
        try { return await crm(env, req, url, who); }
        finally { if (req.method !== 'GET') deskMemoClear(); }   // and once more after the change is saved
      }
      return json({ success: false, message: 'Not found' }, 404);
    } catch (e) {
      return json({ success: false, message: String(e.message || e) }, 500);
    }
  },
  async scheduled(event, env, ctx) {
    configure(env);
    await loadOne(env).catch(() => {});
    ctx.waitUntil(runTick(env));
    // keep Render (free plan, sleeps after 15 min) awake 6 am – 11 pm IST, so a parent's page and the bot never wait
    // for it — only while ads run (owner 2026-11-19; Render reports it, see utils/adsAwake.js there). KEEP_AWAKE:
    // '0' never, '1' always (in the hours), else only with ads
    const h = (new Date(Date.now() + 5.5 * 3600e3)).getUTCHours();
    // …and, at any hour, around each time Render gave us (a notification / a paper's reminder / its result):
    // pinged from 12 min before to 12 min after it
    if (env.KEEP_AWAKE !== '0') ctx.waitUntil((async () => {
      let st = {};
      try { st = JSON.parse((await S.kvGet(env, 'ads_on')) || '{}'); } catch { /* no report yet */ }
      const now = Date.now(), day = h >= 6 && h < 23;
      const gajar = (st.wake || []).some(t => Math.abs(now - t) <= 12 * 60000);
      if (gajar || (day && (st.on === true || env.KEEP_AWAKE === '1'))) await ping(env);
    })());
  },
};
