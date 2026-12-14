const Batch = require('../models/Batch');
const Question = require('../models/Question');
const PassageBlock = require('../models/PassageBlock');
const { isExpiredDate, normalizeExpiryDate } = require('./accountStatus');

// "Free chapter + paid" access rules.
//
// A student has FULL access unless they are on the free tier (self-registered
// and never paid) or their paid/admin-granted period has expired. Everyone
// else who is not a student (teacher, admin, parent, youtube_teacher) is never
// gated. Free-tier / expired students may only open FREE chapters: the first
// chapter (lowest `order`) of every subject, any chapter an admin flagged
// `is_free`, and every chapter of a batch whose pricing_type is 'free'.

// Byte-identical to youtubeTeacherController.makeChapterId (duplicated here so
// this util does not depend on a controller module).
function _norm(s) {
  return String(s || '').trim().toLowerCase().replace(/\s+/g, '-');
}

function makeChapterId(batch, subject, chapter) {
  return `${_norm(batch)}::${_norm(subject)}::${_norm(chapter)}`;
}

const _CACHE_TTL = 60_000;
let _cache = null; // { at, freeChapterIds:Set, freeBatches:Set, freeList:[] }

async function _load() {
  const now = Date.now();
  if (_cache && now - _cache.at < _CACHE_TTL) return _cache;

  const [batches, derived, derivedFromPassages] = await Promise.all([
    Batch.find({}, 'name pricing_type subjects').lean(),
    // Chapters that exist only through MCQ question data (never added to the
    // Batch catalog) still count: they follow the catalog chapters, A-Z.
    Question.aggregate([
      { $match: { batch: { $ne: '' }, subject: { $ne: '' }, chapter: { $ne: '' } } },
      { $group: { _id: { batch: '$batch', subject: '$subject', chapter: '$chapter' } } },
    ]),
    // A chapter that exists only through a PassageBlock's chapterId (batch::subject::chapter,
    // same composite scheme as SLSQuestion) — the rare case of a lesson-tied passage on a
    // chapter never added to the Batch catalog. Most passage blocks have chapterId '' (unseen
    // pool) and never reach here.
    PassageBlock.aggregate([
      { $match: { chapterId: { $ne: '' } } },
      { $group: { _id: '$chapterId' } },
    ]),
  ]);

  const freeChapterIds = new Set();
  const freeBatches = new Set();
  const freeList = [];
  const addFree = (batch, subject, chapter) => {
    const id = makeChapterId(batch, subject, chapter);
    if (freeChapterIds.has(id)) return;
    freeChapterIds.add(id);
    freeList.push({ batch, subject, chapter, chapterId: id });
  };

  // subjects keyed by normalized batch|subject: { batch, subject, catalog:[{name,order,idx,is_free}], derived:Set }
  const subjects = new Map();
  const slot = (batch, subject) => {
    const key = `${_norm(batch)}|${_norm(subject)}`;
    if (!subjects.has(key)) subjects.set(key, { batch, subject, catalog: [], derived: new Map() });
    return subjects.get(key);
  };

  for (const b of batches) {
    if (b.pricing_type === 'free') freeBatches.add(_norm(b.name));
    for (const s of b.subjects || []) {
      const sl = slot(b.name, s.name);
      (s.chapters || []).forEach((c, i) => sl.catalog.push({ name: c.name, order: c.order || 0, idx: i, is_free: c.is_free === true }));
    }
  }
  for (const d of derived) {
    const { batch, subject, chapter } = d._id;
    const sl = slot(batch, subject);
    const known = sl.catalog.some(c => _norm(c.name) === _norm(chapter));
    if (!known) sl.derived.set(_norm(chapter), chapter);
  }
  for (const d of derivedFromPassages) {
    const [batchPart, subjectPart, chapterPart] = String(d._id).split('::');
    // These parts are already normalized (makeChapterId lower-cases + dashes them), so this
    // entry can only ever match by chapterId, never rejoin a catalog entry by display name —
    // fine, since its only job is to make isChapterIdFree/canAccessChapterId see it at all.
    for (const b of batches) {
      if (_norm(b.name) !== batchPart) continue;
      for (const s of b.subjects || []) {
        if (_norm(s.name) !== subjectPart) continue;
        const sl = slot(b.name, s.name);
        const known = sl.catalog.some(c => _norm(c.name) === chapterPart) || sl.derived.has(chapterPart);
        if (!known) sl.derived.set(chapterPart, chapterPart);
      }
    }
  }

  for (const sl of subjects.values()) {
    sl.catalog.sort((a, z) => a.order - z.order || a.idx - z.idx);
    const derivedSorted = [...sl.derived.values()].sort((a, z) => a.localeCompare(z));
    const ordered = [
      ...sl.catalog.map(c => ({ name: c.name, is_free: c.is_free })),
      ...derivedSorted.map(name => ({ name, is_free: false })),
    ];
    ordered.forEach((c, idx) => {
      if (idx === 0 || c.is_free) addFree(sl.batch, sl.subject, c.name);
    });
  }

  _cache = { at: now, freeChapterIds, freeBatches, freeList };
  return _cache;
}

// [{ batch, subject, chapter, chapterId }] of every free chapter — used so the
// app can show the right lock icons.
async function listFreeChapters() {
  const c = await _load();
  return c.freeList;
}

function invalidateContentAccessCache() {
  _cache = null;
}

// Pure check on the (cached) user document — no DB access.
function hasFullAccess(userDoc) {
  if (!userDoc || userDoc.role !== 'student') return true;
  if (userDoc.free_tier === true) return false;
  const expiry = normalizeExpiryDate(userDoc.expiry_date);
  if (expiry && isExpiredDate(expiry)) return false;
  return true;
}

// ── 5-day free window (owner 2026-11-15) ──
// A self-registered, never-paid student (free_tier) may use the free part for FREE_DAYS days
// from sign-up; after that every chapter / test is locked (महा-Test stays open, see
// weeklyController). Accounts that already existed when this started get GRACE_DAYS more
// from FREE_LOCK_START. Paid, admin/teacher-made (not free_tier) and exempt codes are never
// touched. Kill switch: FREE_WINDOW=off.
const DAY = 864e5;
// 4थी / 7वी शिष्यवृत्ती (every medium: मराठी, English, सेमी) — the classes the question engine serves — had 2 free days
// (owner 2026-12-03); owner 2026-12-10: 5; owner 2026-12-15: 3 (8th NMMS keeps FREE_DAYS 5). Env FREE_DAYS_ENGINE changes it.
function isEngineClass(batch) {
  return !!require('./engineCourses').keyOf(batch);   // the course's engine key (older courses: by their name)
}
function freeUntil(userDoc) {
  if (!userDoc || userDoc.role !== 'student' || userDoc.free_tier !== true) return null;
  if (String(process.env.FREE_WINDOW || '').toLowerCase() === 'off') return null;
  const exempt = String(process.env.LOCK_EXEMPT_CODES || '').split(',').map(x => x.trim().toUpperCase()).filter(Boolean);
  if (exempt.includes(String(userDoc.student_code || '').toUpperCase())) return null;
  const created = userDoc.created_at ? new Date(userDoc.created_at).getTime() : NaN;
  if (!Number.isFinite(created)) return null;
  const b0 = (userDoc.assigned_batches || [])[0];
  // 🎯 an exam-group course (MAHATET …, owner 2026-12-09): FREE_DAYS_EXAM (2) — read from the course registry's group
  // a course line may name its own free days (AISSEE: 5, owner 2026-12-10) — before the group / engine-class rules
  const own = Number(require('./engineCourses').courseOf(require('./engineCourses').keyOf(b0))?.free_days) || 0;
  const days = own > 0 ? own : require('./engineCourses').groupOfName(b0) === 'exam'
    ? (Number(process.env.FREE_DAYS_EXAM) > 0 ? Number(process.env.FREE_DAYS_EXAM) : 2)
    : isEngineClass(b0)
      ? (Number(process.env.FREE_DAYS_ENGINE) > 0 ? Number(process.env.FREE_DAYS_ENGINE) : 3)   // owner 2026-12-15: engine school courses 3 days (was 5)
      : (Number(process.env.FREE_DAYS) > 0 ? Number(process.env.FREE_DAYS) : 5);
  const start = new Date(process.env.FREE_LOCK_START || '2026-11-15T22:00:00+05:30').getTime();
  const grace = Number(process.env.FREE_GRACE_DAYS) >= 0 && process.env.FREE_GRACE_DAYS !== undefined && process.env.FREE_GRACE_DAYS !== '' ? Number(process.env.FREE_GRACE_DAYS) : 2;
  // 📨 free days given on top (a Telegram friend's 3rd day, Telegram rewards — controllers/tgController.js)
  const extra = userDoc.free_extra_until ? new Date(userDoc.free_extra_until).getTime() : 0;
  return new Date(Math.max(created + days * DAY, start + grace * DAY, Number.isFinite(extra) ? extra : 0));
}
function freeWindowOver(userDoc) {
  const t = freeUntil(userDoc);
  return !!t && Date.now() >= t.getTime();
}

// userDoc (optional): a student whose free window is over has no free chapters left.
async function isChapterIdFree(chapterId, userDoc = null) {
  if (userDoc && freeWindowOver(userDoc)) return false;
  const c = await _load();
  const id = String(chapterId || '');
  if (c.freeChapterIds.has(id)) return true;
  const batchPart = id.split('::')[0];
  return c.freeBatches.has(batchPart);
}

async function isChapterFree(batch, subject, chapter, userDoc = null) {
  return isChapterIdFree(makeChapterId(batch, subject, chapter), userDoc);
}

async function canAccessChapterId(userDoc, chapterId) {
  if (hasFullAccess(userDoc)) return true;
  return isChapterIdFree(chapterId, userDoc);
}

async function canAccessChapter(userDoc, batch, subject, chapter) {
  if (hasFullAccess(userDoc)) return true;
  return isChapterFree(batch, subject, chapter, userDoc);
}

// A quiz is locked for a free-tier / expired student unless it belongs to
// exactly one chapter and that chapter is free. Mixed quizzes (several
// chapters, or paper_mode 'mixed') are always locked.
async function isQuizLocked(userDoc, quiz) {
  if (hasFullAccess(userDoc)) return false;
  if (freeWindowOver(userDoc)) return true;
  const src = typeof quiz.toObject === "function" ? quiz.toObject() : quiz;
  if (src.paper_mode === "mixed") return true;
  const refs = new Set([`${src.batch}|${src.subject}|${src.chapter}`]);
  for (const s of src.sections || []) {
    if (s.source_batch || s.subject || s.chapter) {
      refs.add(`${s.source_batch || src.batch}|${s.subject || src.subject}|${s.chapter || src.chapter}`);
    }
  }
  if (refs.size > 1) return true;
  return !(await isChapterFree(src.batch, src.subject, src.chapter));
}

// Standard 403 body for a locked item so the student app can show the
// "Subscribe" popup instead of a generic error.
function chapterLockedBody() {
  return {
    success: false,
    message: 'This chapter is locked. Subscribe to unlock all chapters.',
    code: 'CHAPTER_LOCKED',
  };
}

module.exports = {
  makeChapterId,
  hasFullAccess,
  freeUntil,
  isEngineClass,
  freeWindowOver,
  isChapterFree,
  isChapterIdFree,
  listFreeChapters,
  canAccessChapter,
  canAccessChapterId,
  isQuizLocked,
  chapterLockedBody,
  invalidateContentAccessCache,
};
