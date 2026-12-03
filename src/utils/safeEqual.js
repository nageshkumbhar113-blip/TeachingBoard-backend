// a secret compared in constant time (cron / shared keys) — 2026-12-04
const crypto = require('crypto');
module.exports = function safeEqual(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  if (!x.length || x.length !== y.length) return false;
  return crypto.timingSafeEqual(x, y);
};
