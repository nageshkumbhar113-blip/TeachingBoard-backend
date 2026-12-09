// 📨 Telegram funnel (owner 2026-12-09): the tg-worker (Cloudflare, TeachingBoard-backend/tg-worker) gives each Telegram
// user a Play link whose install referrer carries tg=<telegram id>&r=<who brought them>&k=<this signature>. The
// signature is an HMAC with TG_SHARED_SECRET (the same text the worker has), so a phone cannot make up a Telegram id
// or a referrer: only a signed link gives the referred friend's 3 free days, and only a signed id is kept on the account.
// TG_SHARED_SECRET also guards POST /api/tg/reward (X-Tg-Key). Not set = the Telegram part is off.
const crypto = require('crypto');
const secret = () => process.env.TG_SHARED_SECRET || '';
const on = () => secret().length >= 16;
const TG = /^\d{3,15}$/, R = /^[a-z0-9]{0,12}$/;
function sig(tg, r = '') { return crypto.createHmac('sha256', secret()).update(`link|${tg}|${r}`).digest('hex').slice(0, 16); }
function same(a, b) { a = String(a || ''); b = String(b || ''); return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b)); }
// { tg, r } when the link is signed, else null
function check(tg, r, k) {
  tg = String(tg || ''); r = String(r || '').toLowerCase();
  if (!on() || !TG.test(tg) || !R.test(r)) return null;
  return same(sig(tg, r), String(k || '').toLowerCase()) ? { tg, r } : null;
}
function keyOk(req) { return on() && same(req.get('X-Tg-Key'), secret()); }
module.exports = { on, sig, check, keyOk };
