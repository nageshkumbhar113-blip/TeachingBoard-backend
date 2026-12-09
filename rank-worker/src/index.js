// 🏆 महा-Test rank + 🙋 course interest (owner 2026-12-09). Cloudflare Worker + D1, no Render / Atlas.
//   POST /rank      { week, course, code, name, district, score, total, sec }  → { rank, of, top: [{ name, district, score }] }
//                   once per महा-Test: a second send keeps the first score (and still answers the rank)
//   GET  /rank?week=&course=&code=                                             → the same answer (no write)
//   POST /interest  { group, course, device, code? }                           → { ok, n }   (one per phone per course)
//   POST /interest  { group, custom: 'text', device, code? }                   → { ok }      (a typed course, 60 chars, 3 a day a phone)
//   GET  /interest/summary                                                     → { rows: [{ group, course, n }], custom: [{ group, text, n, last }] }
//                   (ADMIN_KEY set → needs the header x-admin-key)
const WEEK = /^\d{8}$/, KEY = /^[a-z0-9]{2,12}(-[a-z]{2,5})?$/, CODE = /^[A-Z0-9]{3,20}$/, ID = /^[a-z0-9]{2,20}$/;
const clean = (s, n) => String(s ?? '').replace(/[<>"'`\\]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);

function cors(env) {
  return { 'Access-Control-Allow-Origin': env.ALLOW_ORIGIN || '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, x-admin-key', 'Access-Control-Max-Age': '86400' };
}
const json = (env, body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...cors(env) } });

async function rankOf(env, week, course, code) {
  const me = await env.DB.prepare('SELECT score, sec FROM maha_scores WHERE week = ? AND course = ? AND code = ?').bind(week, course, code).first();
  const of = (await env.DB.prepare('SELECT COUNT(*) AS n FROM maha_scores WHERE week = ? AND course = ?').bind(week, course).first())?.n || 0;
  const topN = Math.max(1, Math.min(50, Number(env.TOP_N) || 10));
  const top = (await env.DB.prepare('SELECT name, district, score, total FROM maha_scores WHERE week = ? AND course = ? ORDER BY score DESC, sec ASC, at ASC LIMIT ?').bind(week, course, topN).all()).results || [];
  let rank = 0;
  if (me) rank = 1 + ((await env.DB.prepare('SELECT COUNT(*) AS n FROM maha_scores WHERE week = ? AND course = ? AND (score > ? OR (score = ? AND sec < ?))').bind(week, course, me.score, me.score, me.sec).first())?.n || 0);
  return { rank, of, score: me ? me.score : null, top };
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url), path = url.pathname.replace(/\/+$/, '') || '/';
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(env) });
    try {
      if (path === '/rank' && req.method === 'POST') {
        const b = await req.json().catch(() => ({}));
        const week = String(b.week || ''), course = String(b.course || ''), code = String(b.code || '').toUpperCase();
        const total = Math.round(Number(b.total)), score = Math.round(Number(b.score)), sec = Math.max(0, Math.round(Number(b.sec) || 0));
        if (!WEEK.test(week) || !KEY.test(course) || !CODE.test(code)) return json(env, { error: 'bad request' }, 400);
        if (!(total > 0 && total <= 300 && score >= 0 && score <= total)) return json(env, { error: 'bad score' }, 400);
        await env.DB.prepare('INSERT OR IGNORE INTO maha_scores (week, course, code, name, district, score, total, sec, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .bind(week, course, code, clean(b.name, 30) || code, clean(b.district, 30), score, total, sec, Date.now()).run();
        return json(env, await rankOf(env, week, course, code));
      }
      if (path === '/rank' && req.method === 'GET') {
        const week = url.searchParams.get('week') || '', course = url.searchParams.get('course') || '', code = String(url.searchParams.get('code') || '').toUpperCase();
        if (!WEEK.test(week) || !KEY.test(course) || (code && !CODE.test(code))) return json(env, { error: 'bad request' }, 400);
        return json(env, await rankOf(env, week, course, code || '-'));
      }
      if (path === '/interest' && req.method === 'POST') {
        const b = await req.json().catch(() => ({}));
        const grp = String(b.group || ''), course = String(b.course || ''), device = String(b.device || '').toLowerCase(), code = String(b.code || '').toUpperCase();
        if (b.custom != null) {   // ✍ a course typed by the user
          const text = clean(b.custom, 60), norm = text.toLowerCase();
          if (!['school', 'exam'].includes(grp) || !text || /^\d+$/.test(text.replace(/\s/g, '')) || !/^[a-z0-9]{8,40}$/.test(device) || (code && !CODE.test(code))) return json(env, { error: 'bad request' }, 400);
          const day = new Date().toISOString().slice(0, 10);
          const used = (await env.DB.prepare('SELECT COUNT(*) AS n FROM interest_custom WHERE device = ? AND day = ?').bind(device, day).first())?.n || 0;
          if (used >= 3) return json(env, { error: 'limit' }, 429);
          await env.DB.prepare('INSERT INTO interest_custom (grp, norm, text, device, code, day, at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(grp, norm, text, device, code, day, Date.now()).run();
          return json(env, { ok: true });
        }
        if (!['school', 'exam'].includes(grp) || !ID.test(course) || !/^[a-z0-9]{8,40}$/.test(device) || (code && !CODE.test(code))) return json(env, { error: 'bad request' }, 400);
        await env.DB.prepare('INSERT OR IGNORE INTO interest (grp, course, device, code, at) VALUES (?, ?, ?, ?, ?)').bind(grp, course, device, code, Date.now()).run();
        const n = (await env.DB.prepare('SELECT COUNT(*) AS n FROM interest WHERE grp = ? AND course = ?').bind(grp, course).first())?.n || 0;
        return json(env, { ok: true, n });
      }
      if (path === '/interest/summary' && req.method === 'GET') {
        if (env.ADMIN_KEY && req.headers.get('x-admin-key') !== env.ADMIN_KEY) return json(env, { error: 'forbidden' }, 403);
        const rows = (await env.DB.prepare('SELECT grp AS "group", course, COUNT(*) AS n FROM interest GROUP BY grp, course ORDER BY n DESC').all()).results || [];
        // typed requests: one line per normalised text (the latest wording), the newest demand first
        const custom = (await env.DB.prepare('SELECT c.grp AS "group", c.norm, COUNT(*) AS n, MAX(c.at) AS last, (SELECT text FROM interest_custom x WHERE x.grp = c.grp AND x.norm = c.norm ORDER BY x.at DESC LIMIT 1) AS text FROM interest_custom c GROUP BY c.grp, c.norm ORDER BY last DESC LIMIT 200').all()).results || [];
        return json(env, { rows, custom });
      }
      if (path === '/') return json(env, { ok: true, name: 'nks-rank' });
      return json(env, { error: 'not found' }, 404);
    } catch (e) {
      return json(env, { error: 'server', detail: String(e?.message || e).slice(0, 120) }, 500);
    }
  },
};
