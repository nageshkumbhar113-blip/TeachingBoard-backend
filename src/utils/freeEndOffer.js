// 🎁 The free days are over (4थी / 7वी शिष्यवृत्ती, owner 2026-12-03): the Digital Teacher gives the student a
// first-payment offer — Admin › 🎁 सूट settings: on/off, % (30) and hours (24). It starts the first time the student
// opens the app after the free days, and is saved on the student (percent + end) so a promise is kept even if the
// Admin changes the numbers later. Only the first payment (never a renewal); "🛑 सगळ्या थांबवा" stops it too.
const OC = require('./offerConfig');
const { freeWindowOver, isEngineClass } = require('./contentAccess');

const H = 3600e3;

// the offer running now for this student, or null
function freeEndNow(student, now = Date.now(), cfg = OC.current()) {
  const o = student?.free_end_offer;
  if (!o?.ends || !o.percent) return null;
  if (cfg.stop_all_at && o.at && new Date(o.at).getTime() < new Date(cfg.stop_all_at).getTime()) return null;
  const e = new Date(o.ends).getTime();
  return now < e ? { percent: o.percent, ends: new Date(e) } : null;
}

// may this student be given the offer now? (the free days over, 4थी / 7वी, never paid, the Admin's switch on)
function mayGive(student, cfg = OC.current()) {
  if (!student || student.role !== 'student' || student.free_tier !== true) return false;
  if (student.free_end_offer?.at) return false;                   // once per student
  if (!cfg.free_end_enabled || !(cfg.free_end_percent > 0) || !(cfg.free_end_hours > 0)) return false;
  if (!isEngineClass((student.assigned_batches || [])[0])) return false;
  return freeWindowOver(student);
}

function newOffer(cfg = OC.current(), now = Date.now()) {
  return { at: new Date(now), percent: cfg.free_end_percent, ends: new Date(now + cfg.free_end_hours * H) };
}

module.exports = { freeEndNow, mayGive, newOffer };
