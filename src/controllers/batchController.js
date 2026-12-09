const asyncHandler = require('../utils/asyncHandler');
const AppError     = require('../utils/AppError');
const Question           = require('../models/Question');
const Batch              = require('../models/Batch');
const User               = require('../models/User');
const Word               = require('../models/Word');
const WordTest           = require('../models/WordTest');
const VocabSubjectConfig = require('../models/VocabSubjectConfig');
const VocabAttempt       = require('../models/VocabAttempt');
const WordTestAttempt    = require('../models/WordTestAttempt');
const FeeConfig          = require('../models/FeeConfig');
const FeeRecord          = require('../models/FeeRecord');
const Note               = require('../models/Note');
const Lesson             = require('../models/Lesson');
const Quiz               = require('../models/Quiz');
const YoutubeTeacherVideo        = require('../models/YoutubeTeacherVideo');
const YoutubeTeacherTeachingArea = require('../models/YoutubeTeacherTeachingArea');
const SLSQuestion = require('../models/SLSQuestion');
const Concept      = require('../models/Concept');
const PracticePaper = require('../models/PracticePaper');
const PassageBlock = require('../models/PassageBlock');
// Same composite chapterId scheme as SLS concepts/exercises — reused here
// (not reimplemented) so a subject/chapter rename can correctly remap it.
const { makeChapterId } = require('./youtubeTeacherController');
const { isChapterFree, listFreeChapters, invalidateContentAccessCache, freeWindowOver } = require('../utils/contentAccess');

/**
 * Shared merge logic behind GET /api/batches and the student-scoped
 * hierarchy endpoint below — factored out so both build the exact same
 * batch→subject→chapter list from:
 *   1. Explicitly-created batch catalog (Batch model)
 *   2. Batches derived from (legacy MCQ) question data
 */
async function _buildMergedBatches() {
  const [catalogDocs, rows] = await Promise.all([
    Batch.find().sort({ name: 1 }).lean(),
    Question.aggregate([
      { $match: { batch: { $exists: true, $ne: '' } } },
      {
        $group: {
          _id: { batch: '$batch', subject: '$subject', chapter: '$chapter' },
        },
      },
      {
        $group: {
          _id: '$_id.batch',
          subjects: {
            $addToSet: {
              $cond: [{ $ne: ['$_id.subject', ''] }, '$_id.subject', '$$REMOVE'],
            },
          },
          chapters: {
            $push: {
              $cond: [
                {
                  $and: [
                    { $ne: ['$_id.subject', ''] },
                    { $ne: ['$_id.chapter', ''] },
                  ],
                },
                { subject: '$_id.subject', name: '$_id.chapter' },
                '$$REMOVE',
              ],
            },
          },
        },
      },
      { $sort: { _id: 1 } },
    ]),
  ]);

  // Build merged map: catalog wins for name/icon, questions fill in structure
  const map = new Map();

  // Seed from explicit catalog
  for (const doc of catalogDocs) {
    const subjects = (doc.subjects || []).map(s => ({
      name: s.name,
      chapters: (s.chapters || []).map(c => c.name || c),
    }));
    map.set(doc.name, {
      name: doc.name,
      icon: doc.icon || '📚',
      subjects,
      chaptersFlat: subjects.flatMap(s => s.chapters.map(ch => ({ subject: s.name, name: ch }))),
      // Pricing — so Classes and Pricing tabs share one batch list; a batch
      // with no pricing configured yet just reports 0/0 (shown as "Unpriced").
      monthly_price: doc.monthly_price || 0,
      yearly_price: doc.yearly_price || 0,
      quarterly_price: doc.quarterly_price || 0,
      halfyearly_price: doc.halfyearly_price || 0,
      trial_days: doc.trial_days != null ? doc.trial_days : 1,
      // Descriptive-only (see Batch.js) — a batch that predates this or was
      // never backfilled just reports empty strings, same as "Unpriced" above.
      board: doc.board || '',
      medium: doc.medium || '',
      standard: doc.standard || '',
    });
  }

  // Merge question-derived data
  for (const row of rows) {
    const batchName = row._id;
    if (!batchName) continue;
    if (!map.has(batchName)) {
      map.set(batchName, {
        name: batchName, icon: '📚', subjects: [], chaptersFlat: [],
        monthly_price: 0, yearly_price: 0, trial_days: 1,
        board: '', medium: '', standard: '',
      });
    }
    const entry = map.get(batchName);
    const existingSubjectNames = new Set(entry.subjects.map(s => s.name));

    for (const subjectName of (row.subjects || []).filter(Boolean)) {
      if (!existingSubjectNames.has(subjectName)) {
        entry.subjects.push({ name: subjectName, chapters: [] });
        existingSubjectNames.add(subjectName);
      }
      const subjectObj = entry.subjects.find(s => s.name === subjectName);
      const qChapters = (row.chapters || []).filter(c => c.subject === subjectName).map(c => c.name);
      const existingChapters = new Set(subjectObj.chapters);
      for (const ch of qChapters) {
        if (!existingChapters.has(ch)) {
          subjectObj.chapters.push(ch);
          existingChapters.add(ch);
        }
      }
    }
  }

  const batches = [...map.values()].map(b => ({
    name: b.name,
    icon: b.icon,
    subjects: b.subjects.map(s => s.name),
    chapters: b.subjects.flatMap(s => s.chapters.map(ch => ({ subject: s.name, name: ch }))),
    monthly_price: b.monthly_price || 0,
    yearly_price: b.yearly_price || 0,
    quarterly_price: b.quarterly_price || 0,
    halfyearly_price: b.halfyearly_price || 0,
    trial_days: b.trial_days != null ? b.trial_days : 1,
    board: b.board || '',
    medium: b.medium || '',
    standard: b.standard || '',
  }));

  batches.sort((a, b) => a.name.localeCompare(b.name));
  return batches;
}

/**
 * GET /api/batches
 * Returns batch→subject→chapter hierarchy merged from:
 *   1. Explicitly-created batch catalog (Batch model)
 *   2. Batches derived from question data
 */
exports.getBatches = asyncHandler(async (req, res) => {
  const batches = await _buildMergedBatches();
  res.json({ success: true, data: batches });
});

/**
 * GET /api/batches/student/hierarchy
 *
 * Real bug fix (found live): the student app's local Subject/Chapter
 * dropdowns (Exercise tab, Home hierarchy) were built ONLY from
 * DB.syncHierarchyFromExisting() — a client-side repair pass that infers
 * batch/subject/chapter purely from locally-cached legacy MCQ Question/Quiz
 * data. A subject/chapter that only has Notes (Concept) or Exercise
 * (SLSQuestion) content — never an MCQ quiz — never made it into that local
 * table, so it silently never appeared in any dropdown ("Select Subject"
 * renders empty even though the batch itself is picked). GET /batches
 * already has the full, correct catalog, but it's teacher/admin-only and
 * returns pricing for every batch — not appropriate to open to students
 * as-is. This is the student-safe equivalent: same merged hierarchy,
 * filtered to the student's own assigned_batches (same isolation pattern
 * as getStudentExerciseQuestions etc.), pricing fields stripped.
 */
exports.getStudentBatchHierarchy = asyncHandler(async (req, res) => {
  const batches = await _buildMergedBatches();
  const assigned = Array.isArray(req.userDoc?.assigned_batches) ? req.userDoc.assigned_batches : [];
  const norm = s => String(s || '').trim().toLowerCase();
  const allowedNames = new Set(assigned.map(norm));
  const scoped = batches
    .filter(b => allowedNames.has(norm(b.name)))
    .map(b => ({ name: b.name, icon: b.icon, subjects: b.subjects, chapters: b.chapters, board: b.board, medium: b.medium, standard: b.standard }));
  res.json({ success: true, data: scoped });
});

/**
 * POST /api/batches
 * Create a new batch in the catalog.
 * Body: { name, icon? }
 */
// Shared: validate subscription pricing input (monthly/yearly + trial).
// All batches are paid (Jio/Hotstar style); the only free access is the trial.
// Returns { pricing_type, monthly_price, yearly_price, trial_days }.
function buildPricingFields(body) {
  const { PLANS } = require('../utils/plans');
  const out = { pricing_type: 'paid' };
  for (const p of PLANS) {
    const v = body[p.field] === undefined ? 0 : Number(body[p.field]);
    if (!Number.isFinite(v) || v < 0) throw new AppError(`${p.field} must be a number >= 0`, 400);
    out[p.field] = Math.round(v * 100) / 100;
  }
  if (!PLANS.some(p => out[p.field] > 0)) throw new AppError('Set at least one price (1, 3, 6 months or a year)', 400);
  const trial = body.trial_days === undefined ? 1 : Number(body.trial_days);
  if (!Number.isFinite(trial) || trial < 0) throw new AppError('trial_days must be a number >= 0', 400);
  out.trial_days = Math.floor(trial);
  return out;
}

exports.createBatch = asyncHandler(async (req, res) => {
  const name = String(req.body.name || '').trim();
  const icon = String(req.body.icon || '📚').trim() || '📚';
  if (!name) throw new AppError('name is required', 400);

  // Pricing is optional at creation; when monthly/yearly is provided, persist it.
  const hasPricing = ['monthly_price', 'quarterly_price', 'halfyearly_price', 'yearly_price'].some(k => req.body[k] !== undefined);
  const pricingFields = hasPricing ? buildPricingFields(req.body) : {};
  const description = req.body.description !== undefined ? String(req.body.description).trim() : undefined;
  // Board/Medium/Class — see Batch.js's own comment. Optional, descriptive
  // only; the admin's Board→Medium→Class picker sends the already-built
  // final `name` above, these three ride along just for later searching/
  // filtering (student subscribe picker, YouTube Teacher Teaching Areas).
  const board    = req.body.board    !== undefined ? String(req.body.board).trim()    : undefined;
  const medium   = req.body.medium   !== undefined ? String(req.body.medium).trim()   : undefined;
  const standard = req.body.standard !== undefined ? String(req.body.standard).trim() : undefined;
  const kind     = req.body.kind !== undefined ? require('../utils/courseKind').cleanKind(req.body.kind) : undefined;
  const cardColor = req.body.card_color !== undefined ? Math.max(-1, Math.min(7, parseInt(req.body.card_color, 10))) : undefined;
  const cardMode  = req.body.card_mode === 'image' || req.body.card_mode === 'card' ? req.body.card_mode : undefined;
  const publicName = req.body.public_name !== undefined ? String(req.body.public_name).trim().slice(0, 60) : undefined;

  const insertDoc = { name, icon, subjects: [], ...pricingFields };
  if (cardMode !== undefined) insertDoc.card_mode = cardMode;
  if (publicName !== undefined) insertDoc.public_name = publicName;
  if (cardColor !== undefined && !Number.isNaN(cardColor)) insertDoc.card_color = cardColor;
  if (kind        !== undefined) insertDoc.kind          = kind;
  if (description !== undefined) insertDoc.description = description;
  if (board       !== undefined) insertDoc.board        = board;
  if (medium      !== undefined) insertDoc.medium        = medium;
  if (standard    !== undefined) insertDoc.standard      = standard;

  const batch = await Batch.findOneAndUpdate(
    { name },
    { $setOnInsert: insertDoc },
    { upsert: true, new: true }
  );
  res.status(201).json({
    success: true,
    data: {
      name: batch.name,
      icon: batch.icon,
      pricing_type: batch.pricing_type,
      monthly_price: batch.monthly_price,
      yearly_price: batch.yearly_price,
      quarterly_price: batch.quarterly_price || 0,
      halfyearly_price: batch.halfyearly_price || 0,
      trial_days: batch.trial_days,
      description: batch.description,
      board: batch.board || '',
      medium: batch.medium || '',
      standard: batch.standard || '',
      kind: batch.kind || '',
    },
  });
});

/**
 * DELETE /api/batches/:name
 * Remove a batch and cascade-delete all related data:
 *   - Students' assigned_batches entry removed
 *   - Words, WordTests, VocabSubjectConfigs, VocabAttempts, WordTestAttempts deleted
 *   - FeeConfigs + their FeeRecords deleted
 *   - Notes and Lessons deleted
 *   - Questions batch field cleared (questions kept, just unlinked)
 */
exports.deleteBatch = asyncHandler(async (req, res) => {
  const name = decodeURIComponent(req.params.name || '').trim();
  if (!name) throw new AppError('name is required', 400);

  // Find FeeConfig IDs for this batch so we can delete their FeeRecords
  const feeConfigs = await FeeConfig.find({ batch: name }, { fee_config_id: 1 }).lean();
  const feeConfigIds = feeConfigs.map(f => f.fee_config_id);
  // an engine course (4थी / 7वी …, owner 2026-12-06): its old server questions / tests / notes are deleted with it,
  // not kept unlinked — the engine makes everything (साठा and the महा-Test engine questions are kept)
  const engineCourse = !!require('../utils/engineCourses').keyOf(name);
  const chapterIds = engineCourse ? ((await Batch.findOne({ name }, 'subjects.chapters._id').lean())?.subjects || []).flatMap(s => (s.chapters || []).map(c => String(c._id))) : [];

  await Promise.all([
    Batch.deleteOne({ name }),
    // Remove batch name from all students' assigned_batches arrays
    User.updateMany({ assigned_batches: name }, { $pull: { assigned_batches: name } }),
    // Delete batch-specific content
    Word.deleteMany({ batch: name }),
    WordTest.deleteMany({ batch: name }),
    VocabSubjectConfig.deleteMany({ batch: name }),
    VocabAttempt.deleteMany({ batch: name }),
    WordTestAttempt.deleteMany({ batch: name }),
    FeeConfig.deleteMany({ batch: name }),
    feeConfigIds.length ? FeeRecord.deleteMany({ fee_config_id: { $in: feeConfigIds } }) : Promise.resolve(),
    Note.deleteMany({ batch: name }),
    Lesson.deleteMany({ batch: name }),
    // Questions and Quizzes are shared content — just unlink from batch
    // rather than deleting. Quiz.batch was previously left untouched here,
    // which meant any quiz still tagged to the deleted batch would make
    // getBatches()'s question/quiz-derived aggregation resurrect a "ghost"
    // entry for it (and the admin app's local syncHierarchyFromExisting()
    // would do the same from its cached copy on next login).
    engineCourse ? Question.deleteMany({ batch: name }) : Question.updateMany({ batch: name }, { $set: { batch: '' } }),
    engineCourse ? Quiz.deleteMany({ batch: name }) : Quiz.updateMany({ batch: name }, { $set: { batch: '' } }),
    ...(engineCourse ? [require('../models/SLSQuestion').deleteMany({ batchId: name }), require('../models/PassageBlock').deleteMany({ batchId: name }),
      chapterIds.length ? require('../models/Concept').deleteMany({ chapterId: { $in: chapterIds } }) : Promise.resolve()] : []),
  ]);
  if (engineCourse) await require('../utils/engineCourses').refresh();

  res.json({ success: true, message: 'Batch deleted' });
});

/**
 * PUT /api/batches/:name
 * Rename a batch and update all references atomically. Also doubles as the
 * general "edit batch metadata" endpoint (icon/cover_image/board/medium/
 * standard) — pass the SAME current name back to update those without
 * renaming at all, which skips the whole cascade below entirely (see the
 * `oldName !== newName` guards). This is the deliberately safe path for
 * backfilling board/medium/standard on an EXISTING batch: send its name
 * unchanged and nothing downstream (chapterId, assigned_batches, or any of
 * the ~20 batch-scoped collections) is touched.
 * Body: { name: newName, icon?, cover_image?, board?, medium?, standard? }
 */
exports.renameBatch = asyncHandler(async (req, res) => {
  const oldName     = decodeURIComponent(req.params.name || '').trim();
  const newName     = String(req.body.name || '').trim();
  const icon        = req.body.icon !== undefined ? String(req.body.icon).trim() : undefined;
  const coverImage  = req.body.cover_image !== undefined ? String(req.body.cover_image).trim() : undefined;
  const board       = req.body.board !== undefined ? String(req.body.board).trim() : undefined;
  const medium      = req.body.medium !== undefined ? String(req.body.medium).trim() : undefined;
  const standard    = req.body.standard !== undefined ? String(req.body.standard).trim() : undefined;
  const kind        = req.body.kind !== undefined ? require('../utils/courseKind').cleanKind(req.body.kind) : undefined;
  const cardColor   = req.body.card_color !== undefined ? Math.max(-1, Math.min(7, parseInt(req.body.card_color, 10))) : undefined;
  const cardMode    = req.body.card_mode === 'image' || req.body.card_mode === 'card' ? req.body.card_mode : undefined;
  const publicName  = req.body.public_name !== undefined ? String(req.body.public_name).trim().slice(0, 60) : undefined;

  if (!oldName) throw new AppError('old name is required', 400);
  if (!newName) throw new AppError('new name is required', 400);

  if (oldName !== newName) {
    const conflict = await Batch.findOne({ name: newName });
    if (conflict) throw new AppError(`Batch "${newName}" already exists`, 409);
  }

  // Capture the batch's current subject/chapter structure BEFORE renaming —
  // needed to remap Concept/SLSQuestion chapterId below. Real bug found
  // live: chapterId embeds the batch name (see makeChapterId), and this
  // rename never remapped it — every existing Note/Exercise under a
  // renamed batch silently orphaned under the old chapterId even though
  // this cascade updated everything else correctly.
  const batchDocBefore = oldName !== newName ? await Batch.findOne({ name: oldName }).lean() : null;

  const updateFields = { name: newName };
  if (icon !== undefined) updateFields.icon = icon || '📚';
  if (coverImage !== undefined) updateFields.cover_image = coverImage;
  if (board !== undefined) updateFields.board = board;
  if (medium !== undefined) updateFields.medium = medium;
  if (standard !== undefined) updateFields.standard = standard;
  if (kind !== undefined) updateFields.kind = kind;
  if (cardColor !== undefined && !Number.isNaN(cardColor)) updateFields.card_color = cardColor;
  if (cardMode !== undefined) updateFields.card_mode = cardMode;
  if (publicName !== undefined) updateFields.public_name = publicName;

  await Promise.all([
    Batch.updateOne({ name: oldName }, { $set: updateFields }),
    // Update the batch name string in every collection that stores it
    ...(oldName !== newName ? [
      User.updateMany(
        { assigned_batches: oldName },
        { $set: { 'assigned_batches.$[el]': newName } },
        { arrayFilters: [{ el: oldName }] }
      ),
      Word.updateMany({ batch: oldName }, { $set: { batch: newName } }),
      WordTest.updateMany({ batch: oldName }, { $set: { batch: newName } }),
      VocabSubjectConfig.updateMany({ batch: oldName }, { $set: { batch: newName } }),
      VocabAttempt.updateMany({ batch: oldName }, { $set: { batch: newName } }),
      WordTestAttempt.updateMany({ batch: oldName }, { $set: { batch: newName } }),
      FeeConfig.updateMany({ batch: oldName }, { $set: { batch: newName } }),
      Note.updateMany({ batch: oldName }, { $set: { batch: newName } }),
      Lesson.updateMany({ batch: oldName }, { $set: { batch: newName } }),
      Question.updateMany({ batch: oldName }, { $set: { batch: newName } }),
      // Exercise questions, saved papers and tests also store the batch NAME; without
      // this a renamed batch could no longer save papers ("does not belong to this batch").
      SLSQuestion.updateMany({ batchId: oldName }, { $set: { batchId: newName } }),
      PracticePaper.updateMany({ batchId: oldName }, { $set: { batchId: newName } }),
      // Admin > Passages content (comprehension/poetry/nonverbal/writing) - same batchId-embeds-the-name
      // problem as SLSQuestion/Concept above; was missing here until a rename orphaned 112 real blocks.
      PassageBlock.updateMany({ batchId: oldName }, { $set: { batchId: newName } }),
      Quiz.updateMany({ batch: oldName }, { $set: { batch: newName } }),
      YoutubeTeacherVideo.updateMany({ batch_name: oldName }, { $set: { batch_name: newName } }),
      YoutubeTeacherTeachingArea.updateMany({ batch_name: oldName }, { $set: { batch_name: newName } }),
      ..._remapChapterIdsForBatch(oldName, newName, batchDocBefore),
    ] : []),
  ]);

  const updated = await Batch.findOne({ name: newName }).lean();
  await require('../utils/engineCourses').refresh();   // 🎓 a renamed engine course keeps its key
  res.json({
    success: true,
    data: {
      name: updated.name,
      icon: updated.icon,
      board: updated.board || '',
      medium: updated.medium || '',
      standard: updated.standard || '',
    },
  });
});

// Concept/SLSQuestion chapterId embeds the batch name — a batch rename must
// remap it for every existing subject+chapter, same technique as
// renameSubject/renameChapter below. Returns an array of promises (spread
// into the Promise.all above), not a single promise.
function _remapChapterIdsForBatch(oldBatchName, newBatchName, batchDoc) {
  const promises = [];
  for (const subjectDoc of (batchDoc?.subjects || [])) {
    for (const ch of (subjectDoc.chapters || [])) {
      const oldChapterId = makeChapterId(oldBatchName, subjectDoc.name, ch.name);
      const newChapterId = makeChapterId(newBatchName, subjectDoc.name, ch.name);
      promises.push(
        SLSQuestion.updateMany({ chapterId: oldChapterId }, { $set: { chapterId: newChapterId } }),
        Concept.updateMany({ chapterId: oldChapterId }, { $set: { chapterId: newChapterId } }),
        PassageBlock.updateMany({ chapterId: oldChapterId }, { $set: { chapterId: newChapterId } })
      );
    }
  }
  return promises;
}

// GET /api/batches/orphaned-chapter-ids
// Diagnostic companion to repair-chapter-ids below — finds every distinct
// chapterId batch-prefix used by an existing Concept/SLSQuestion that does
// NOT match any batch name in the current catalog, so a stale/orphaned
// prefix (from a rename before the chapterId cascade fix existed) can be
// found without having to already know/guess the old batch name.
exports.listOrphanedChapterIds = asyncHandler(async (_req, res) => {
  const norm = s => String(s || '').trim().toLowerCase().replace(/\s+/g, '-');
  const [allBatches, conceptCounts, questionCounts] = await Promise.all([
    Batch.find({}, 'name').lean(),
    Concept.aggregate([{ $group: { _id: { $arrayElemAt: [{ $split: ['$chapterId', '::'] }, 0] }, count: { $sum: 1 } } }]),
    SLSQuestion.aggregate([{ $group: { _id: { $arrayElemAt: [{ $split: ['$chapterId', '::'] }, 0] }, count: { $sum: 1 } } }]),
  ]);
  const validPrefixes = new Set(allBatches.map(b => norm(b.name)));

  const orphaned = new Map(); // prefix -> { concepts, questions }
  const get = prefix => {
    if (!orphaned.has(prefix)) orphaned.set(prefix, { concepts: 0, questions: 0 });
    return orphaned.get(prefix);
  };
  conceptCounts.forEach(row => { if (!validPrefixes.has(row._id)) get(row._id).concepts = row.count; });
  questionCounts.forEach(row => { if (!validPrefixes.has(row._id)) get(row._id).questions = row.count; });

  res.json({ success: true, orphaned: [...orphaned.entries()].map(([prefix, counts]) => ({ batch_prefix: prefix, ...counts })) });
});

// POST /api/batches/:name/repair-chapter-ids
// Body: { old_batch_name }
// One-time repair utility for batches renamed BEFORE the chapterId-cascade
// fix above existed (or any other historical mismatch) — finds every
// Concept/SLSQuestion whose chapterId still starts with the OLD batch's
// normalized prefix and rewrites that prefix to the CURRENT batch name,
// recovering content that got silently orphaned. Works regardless of
// whether the affected chapter still exists in the Batch catalog today
// (unlike the cascade above, which only knows about chapters present at
// rename time) — a prefix rewrite, not a per-chapter lookup. Safe to
// re-run: a no-op once nothing matches the old prefix anymore.
exports.repairBatchChapterIds = asyncHandler(async (req, res) => {
  const currentName = decodeURIComponent(req.params.name || '').trim();
  const oldName = String(req.body.old_batch_name || '').trim();
  if (!currentName) throw new AppError('batch name is required', 400);
  if (!oldName) throw new AppError('old_batch_name is required', 400);

  const norm = s => String(s || '').trim().toLowerCase().replace(/\s+/g, '-');
  const oldPrefix = `${norm(oldName)}::`;
  const newPrefix = `${norm(currentName)}::`;
  // Batch NAME references (SLSQuestion.batchId, PracticePaper.batchId, Quiz.batch) that
  // an older rename left on the previous name.
  const [exRepair, paperRepair, quizRepair, passageRepair] = await Promise.all([
    SLSQuestion.updateMany({ batchId: oldName }, { $set: { batchId: currentName } }),
    PracticePaper.updateMany({ batchId: oldName }, { $set: { batchId: currentName } }),
    Quiz.updateMany({ batch: oldName }, { $set: { batch: currentName } }),
    PassageBlock.updateMany({ batchId: oldName }, { $set: { batchId: currentName } }),
  ]);
  const nameRefs = {
    exercise_questions_renamed: exRepair.modifiedCount,
    papers_renamed: paperRepair.modifiedCount,
    quizzes_renamed: quizRepair.modifiedCount,
    passage_blocks_batch_renamed: passageRepair.modifiedCount,
  };

  if (oldPrefix === newPrefix) {
    return res.json({ success: true, message: 'old_batch_name normalizes the same as the current name — chapter ids need no repair', concepts_repaired: 0, questions_repaired: 0, passage_blocks_repaired: 0, ...nameRefs });
  }

  const escaped = oldPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp('^' + escaped);

  const [concepts, questions, passages] = await Promise.all([
    Concept.find({ chapterId: regex }, '_id chapterId').lean(),
    SLSQuestion.find({ chapterId: regex }, '_id chapterId').lean(),
    PassageBlock.find({ chapterId: regex }, '_id chapterId').lean(),
  ]);
  const rewrite = id => newPrefix + id.slice(oldPrefix.length);

  await Promise.all([
    ...concepts.map(c => Concept.updateOne({ _id: c._id }, { $set: { chapterId: rewrite(c.chapterId) } })),
    ...questions.map(q => SLSQuestion.updateOne({ _id: q._id }, { $set: { chapterId: rewrite(q.chapterId) } })),
    ...passages.map(p => PassageBlock.updateOne({ _id: p._id }, { $set: { chapterId: rewrite(p.chapterId) } })),
  ]);
  if (passages.length || passageRepair.modifiedCount) invalidateContentAccessCache();

  res.json({ success: true, concepts_repaired: concepts.length, questions_repaired: questions.length, passage_blocks_repaired: passages.length, ...nameRefs });
});

/**
 * POST /api/batches/:name/subjects
 * Add a subject to a batch.
 * Body: { subject }
 */
exports.addSubject = asyncHandler(async (req, res) => {
  const name    = decodeURIComponent(req.params.name || '').trim();
  const subject = String(req.body.subject || '').trim();
  if (!name)    throw new AppError('batch name is required', 400);
  if (!subject) throw new AppError('subject is required', 400);

  await Batch.findOneAndUpdate(
    { name },
    {
      $setOnInsert: { name, icon: '📚' },
      $addToSet: { subjects: { name: subject, chapters: [] } },
    },
    { upsert: true }
  );
  res.json({ success: true });
});

/**
 * PUT /api/batches/:name/subjects/:subject
 * Rename a subject. Body: { name: newSubjectName }
 * Cascades the subject-name string into every collection that stores it
 * (same convention as renameBatch above), and — because this subject's
 * chapters' chapterId (SLSQuestion/Concept) embeds the subject name —
 * remaps chapterId for every chapter under it too, so existing Notes/
 * Exercises don't get silently orphaned from the renamed subject.
 */
exports.renameSubject = asyncHandler(async (req, res) => {
  const batchName  = decodeURIComponent(req.params.name || '').trim();
  const oldSubject = decodeURIComponent(req.params.subject || '').trim();
  const newSubject = String(req.body.name || '').trim();
  if (!batchName || !oldSubject) throw new AppError('batch and subject are required', 400);
  if (!newSubject) throw new AppError('new name is required', 400);

  const batch = await Batch.findOne({ name: batchName, 'subjects.name': oldSubject });
  if (!batch) throw new AppError('Subject not found', 404);

  if (oldSubject !== newSubject && batch.subjects.some(s => s.name === newSubject)) {
    throw new AppError(`Subject "${newSubject}" already exists in this batch`, 409);
  }

  const subjectDoc = batch.subjects.find(s => s.name === oldSubject);
  const chapterNames = (subjectDoc.chapters || []).map(c => c.name);

  await Batch.updateOne(
    { name: batchName, 'subjects.name': oldSubject },
    { $set: { 'subjects.$.name': newSubject } }
  );

  if (oldSubject !== newSubject) {
    await Promise.all([
      Question.updateMany({ batch: batchName, subject: oldSubject }, { $set: { subject: newSubject } }),
      Note.updateMany({ batch: batchName, subject: oldSubject }, { $set: { subject: newSubject } }),
      Lesson.updateMany({ batch: batchName, subject: oldSubject }, { $set: { subject: newSubject } }),
      Word.updateMany({ batch: batchName, subject: oldSubject }, { $set: { subject: newSubject } }),
      WordTest.updateMany({ batch: batchName, subject: oldSubject }, { $set: { subject: newSubject } }),
      VocabSubjectConfig.updateMany({ batch: batchName, subject: oldSubject }, { $set: { subject: newSubject } }),
      VocabAttempt.updateMany({ batch: batchName, subject: oldSubject }, { $set: { subject: newSubject } }),
      WordTestAttempt.updateMany({ batch: batchName, subject: oldSubject }, { $set: { subject: newSubject } }),
      YoutubeTeacherVideo.updateMany({ batch_name: batchName, subject_name: oldSubject }, { $set: { subject_name: newSubject } }),
      YoutubeTeacherTeachingArea.updateMany({ batch_name: batchName, subject_name: oldSubject }, { $set: { subject_name: newSubject } }),
      ...chapterNames.map(chName => {
        const oldChapterId = makeChapterId(batchName, oldSubject, chName);
        const newChapterId = makeChapterId(batchName, newSubject, chName);
        return Promise.all([
          SLSQuestion.updateMany({ chapterId: oldChapterId }, { $set: { chapterId: newChapterId } }),
          Concept.updateMany({ chapterId: oldChapterId }, { $set: { chapterId: newChapterId } }),
        ]);
      }),
    ]);
  }

  res.json({ success: true });
});

/**
 * DELETE /api/batches/:name/subjects/:subject
 * Remove a subject (and its chapters) from a batch.
 */
exports.deleteSubject = asyncHandler(async (req, res) => {
  const name    = decodeURIComponent(req.params.name    || '').trim();
  const subject = decodeURIComponent(req.params.subject || '').trim();
  if (!name || !subject) throw new AppError('batch and subject are required', 400);

  await Batch.updateOne({ name }, { $pull: { subjects: { name: subject } } });
  res.json({ success: true });
});

/**
 * POST /api/batches/:name/subjects/:subject/chapters
 * Add a chapter to a subject.
 * Body: { chapter }
 */
exports.addChapter = asyncHandler(async (req, res) => {
  const name    = decodeURIComponent(req.params.name    || '').trim();
  const subject = decodeURIComponent(req.params.subject || '').trim();
  const chapter = String(req.body.chapter || '').trim();
  if (!name || !subject || !chapter) throw new AppError('batch, subject, and chapter are required', 400);

  const batch = await Batch.findOne({ name, 'subjects.name': subject });
  if (!batch) return res.json({ success: true });
  const subjectDoc = batch.subjects.find(s => s.name === subject);
  if (subjectDoc.chapters.some(c => c.name === chapter)) return res.json({ success: true });

  subjectDoc.chapters.push({ name: chapter, order: subjectDoc.chapters.length });
  await batch.save();
  res.json({ success: true });
});

/**
 * PUT /api/batches/:name/subjects/:subject/chapters/:chapter
 * Rename a chapter. Body: { name: newChapterName }
 * Cascades the chapter-name string, and remaps the composite chapterId
 * (SLSQuestion/Concept) so existing Notes/Exercises stay linked instead
 * of silently orphaning under the old name.
 */
exports.renameChapter = asyncHandler(async (req, res) => {
  const batchName  = decodeURIComponent(req.params.name || '').trim();
  const subject    = decodeURIComponent(req.params.subject || '').trim();
  const oldChapter = decodeURIComponent(req.params.chapter || '').trim();
  const newChapter = String(req.body.name || '').trim();
  if (!batchName || !subject || !oldChapter) throw new AppError('batch, subject and chapter are required', 400);
  if (!newChapter) throw new AppError('new name is required', 400);

  const batch = await Batch.findOne({ name: batchName, 'subjects.name': subject });
  if (!batch) throw new AppError('Subject not found', 404);
  const subjectDoc = batch.subjects.find(s => s.name === subject);
  if (!subjectDoc.chapters.some(c => c.name === oldChapter)) throw new AppError('Chapter not found', 404);

  if (oldChapter !== newChapter && subjectDoc.chapters.some(c => c.name === newChapter)) {
    throw new AppError(`Chapter "${newChapter}" already exists in this subject`, 409);
  }

  await Batch.updateOne(
    { name: batchName, 'subjects.name': subject },
    { $set: { 'subjects.$[s].chapters.$[c].name': newChapter } },
    { arrayFilters: [{ 's.name': subject }, { 'c.name': oldChapter }] }
  );

  if (oldChapter !== newChapter) {
    const oldChapterId = makeChapterId(batchName, subject, oldChapter);
    const newChapterId = makeChapterId(batchName, subject, newChapter);
    await Promise.all([
      Question.updateMany({ batch: batchName, subject, chapter: oldChapter }, { $set: { chapter: newChapter } }),
      Note.updateMany({ batch: batchName, subject, chapter: oldChapter }, { $set: { chapter: newChapter } }),
      YoutubeTeacherVideo.updateMany({ batch_name: batchName, subject_name: subject, chapter_name: oldChapter }, { $set: { chapter_name: newChapter } }),
      SLSQuestion.updateMany({ chapterId: oldChapterId }, { $set: { chapterId: newChapterId } }),
      Concept.updateMany({ chapterId: oldChapterId }, { $set: { chapterId: newChapterId } }),
    ]);
  }

  res.json({ success: true });
});

/**
 * PUT /api/batches/:name/subjects/:subject/chapters/reorder
 * Persist a new chapter display order.
 * Body: { order: [chapterName1, chapterName2, ...] }
 */
exports.reorderChapters = asyncHandler(async (req, res) => {
  const name    = decodeURIComponent(req.params.name    || '').trim();
  const subject = decodeURIComponent(req.params.subject || '').trim();
  const order   = Array.isArray(req.body.order) ? req.body.order : [];
  if (!name || !subject) throw new AppError('batch and subject are required', 400);
  if (!order.length) throw new AppError('order (array of chapter names) is required', 400);

  const batch = await Batch.findOne({ name, 'subjects.name': subject });
  if (!batch) return res.json({ success: true });
  const subjectDoc = batch.subjects.find(s => s.name === subject);

  order.forEach((chapterName, idx) => {
    const ch = subjectDoc.chapters.find(c => c.name === chapterName);
    if (ch) ch.order = idx;
  });
  await batch.save();
  invalidateContentAccessCache();
  res.json({ success: true });
});

/**
 * PUT /api/batches/:name/subjects/:subject/chapters/:chapter/free
 * Mark a chapter open (free) or locked (paid) for free-tier students.
 * The first chapter of every subject is always free; this flags extra ones.
 * Body: { is_free: boolean }
 */
exports.setChapterFree = asyncHandler(async (req, res) => {
  const name    = decodeURIComponent(req.params.name    || '').trim();
  const subject = decodeURIComponent(req.params.subject || '').trim();
  const chapter = decodeURIComponent(req.params.chapter || '').trim();
  if (!name || !subject || !chapter) throw new AppError('batch, subject and chapter are required', 400);
  const isFree = !!req.body.is_free;

  const batch = await Batch.findOne({ name });
  if (!batch) throw new AppError('Batch not found', 404);
  let subjectDoc = batch.subjects.find(s => s.name === subject);
  if (!subjectDoc) {
    batch.subjects.push({ name: subject, chapters: [] });
    subjectDoc = batch.subjects[batch.subjects.length - 1];
  }
  let ch = subjectDoc.chapters.find(c => c.name === chapter);
  if (!ch) {
    // Chapter known only from question data — add it to the catalog so the flag can live somewhere.
    const maxOrder = subjectDoc.chapters.reduce((m, c) => Math.max(m, c.order || 0), -1);
    subjectDoc.chapters.push({ name: chapter, order: maxOrder + 1, is_free: isFree });
  } else {
    ch.is_free = isFree;
  }
  await batch.save();
  invalidateContentAccessCache();
  res.json({ success: true, is_free: isFree });
});

/**
 * GET /api/batches/student/free-chapters
 * The free chapters of the student's own batches, so the app can show a lock
 * on everything else. Also reports the student's access level.
 */
exports.getStudentFreeChapters = asyncHandler(async (req, res) => {
  const assigned = new Set(
    (Array.isArray(req.userDoc?.assigned_batches) ? req.userDoc.assigned_batches : [])
      .map(b => String(b || '').trim().toLowerCase())
  );
  const all = freeWindowOver(req.userDoc) ? [] : await listFreeChapters();
  const free = all
    .filter(f => assigned.has(String(f.batch).trim().toLowerCase()))
    .map(({ batch, subject, chapter }) => ({ batch, subject, chapter }));
  res.json({ success: true, data: free });
});

/**
 * GET /api/batches/:name/subjects/:subject/chapters
 * Public — returns chapter names in display order, so any client
 * (including students, who never call the admin-only GET /batches)
 * can sort a locally-derived chapter list to match the admin's chosen order.
 */
exports.getSubjectChapters = asyncHandler(async (req, res) => {
  const name    = decodeURIComponent(req.params.name    || '').trim();
  const subject = decodeURIComponent(req.params.subject || '').trim();
  if (!name || !subject) throw new AppError('batch and subject are required', 400);

  const batch = await Batch.findOne({ name, 'subjects.name': subject }).lean();
  const subjectDoc = batch?.subjects.find(s => s.name === subject);
  const chapters = (subjectDoc?.chapters || [])
    .map(c => ({ name: c.name, order: c.order || 0, is_free: c.is_free === true }))
    .sort((a, b) => a.order - b.order);

  // `free` = what a free-tier student can actually open (first chapter,
  // flagged chapters, or a free batch) — computed by the shared access rules.
  for (const c of chapters) c.free = await isChapterFree(name, subject, c.name);

  res.json({ success: true, data: chapters });
});

/**
 * DELETE /api/batches/:name/subjects/:subject/chapters/:chapter
 * Remove a chapter from a subject.
 */
exports.deleteChapter = asyncHandler(async (req, res) => {
  const name    = decodeURIComponent(req.params.name    || '').trim();
  const subject = decodeURIComponent(req.params.subject || '').trim();
  const chapter = decodeURIComponent(req.params.chapter || '').trim();
  if (!name || !subject || !chapter) throw new AppError('batch, subject, and chapter are required', 400);

  await Batch.updateOne(
    { name, 'subjects.name': subject },
    { $pull: { 'subjects.$.chapters': { name: chapter } } }
  );
  res.json({ success: true });
});

/**
 * PUT /api/batches/:name/pricing
 * Update batch pricing (free/paid, base price, discount, discounted price)
 * Body: {
 *   pricing_type: 'free' | 'paid',
 *   base_price?: number,
 *   discount?: { type: 'fixed' | 'percentage', value: number },
 *   description?: string
 * }
 */
exports.updateBatchPricing = asyncHandler(async (req, res) => {
  const name = decodeURIComponent(req.params.name || '').trim();
  if (!name) throw new AppError('batch name is required', 400);

  const updateData = buildPricingFields(req.body);

  if (req.body.description !== undefined) {
    updateData.description = String(req.body.description).trim();
  }

  // Upsert: a batch shown in the Pricing tab may only exist as a
  // question-derived "virtual" entry (no real Batch document yet, e.g.
  // "Live Server") — setting its price should create the document instead
  // of 404ing, since the whole point is "add pricing to Classes batches".
  const batch = await Batch.findOneAndUpdate(
    { name },
    { $set: updateData, $setOnInsert: { name, icon: '📚' } },
    { new: true, lean: true, upsert: true }
  );

  res.json({
    success: true,
    data: {
      name: batch.name,
      pricing_type: batch.pricing_type,
      monthly_price: batch.monthly_price,
      yearly_price: batch.yearly_price,
      quarterly_price: batch.quarterly_price || 0,
      halfyearly_price: batch.halfyearly_price || 0,
      trial_days: batch.trial_days,
      description: batch.description,
    },
  });
});

/**
 * GET /api/batches/:name/pricing
 * Get pricing details for a batch
 */
exports.getBatchPricing = asyncHandler(async (req, res) => {
  const name = decodeURIComponent(req.params.name || '').trim();
  if (!name) throw new AppError('batch name is required', 400);

  const batch = await Batch.findOne({ name }).lean();

  // Batches derived only from Questions/Quizzes (no real Batch doc yet, e.g.
  // freshly used in a chapter but never priced) previously 404'd here,
  // which silently killed the admin's "Setup Pricing" button — the fetch
  // failed and the modal never opened. Return sane unpriced defaults
  // instead; submitting the form upserts the real Batch doc.
  if (!batch) {
    return res.json({
      success: true,
      data: {
        name,
        icon: '📚',
        pricing_type: 'paid',
        monthly_price: 0,
        yearly_price: 0,
        trial_days: 1,
        description: '',
        is_active: true,
      },
    });
  }

  res.json({
    success: true,
    data: {
      name: batch.name,
      icon: batch.icon,
      pricing_type: batch.pricing_type || 'paid',
      monthly_price: batch.monthly_price || 0,
      yearly_price: batch.yearly_price || 0,
      quarterly_price: batch.quarterly_price || 0,
      halfyearly_price: batch.halfyearly_price || 0,
      trial_days: batch.trial_days != null ? batch.trial_days : 1,
      description: batch.description || '',
      is_active: batch.is_active,
    },
  });
});

/**
 * GET /api/batches/pricing/all
 * Get pricing for all batches (for student view)
 */
exports.getAllBatchesPricing = asyncHandler(async (req, res) => {
  const batches = await Batch.find({ is_active: true })
    .select('name icon cover_image pricing_type monthly_price quarterly_price halfyearly_price yearly_price trial_days description board medium standard kind card_color card_mode public_name engine_key subjects.name')
    .lean();
  const { kindOf } = require('../utils/courseKind');
  const facts = await require('../utils/courseFacts').courseFacts().catch(() => ({}));

  const SI = require('../utils/seriesInfo');
  const series = {};
  await Promise.all(batches.map(async b => { series[b.name] = await SI.seriesInfo(b.name).catch(() => null); }));
  const data = batches.map(b => ({
    name: b.name,
    icon: b.icon,
    cover_image: b.cover_image || '',
    pricing_type: b.pricing_type || 'paid',
    monthly_price: b.monthly_price || 0,
    yearly_price: b.yearly_price || 0,
    quarterly_price: b.quarterly_price || 0,
    halfyearly_price: b.halfyearly_price || 0,
    trial_days: b.trial_days != null ? b.trial_days : 1,
    description: b.description || '',
    // Descriptive only (see Batch.js) — powers the Board/Medium search
    // filter on the student "Choose Plan" picker; empty for a batch never
    // backfilled, which just behaves as before (unfiltered/always shown).
    board: b.board || '',
    medium: b.medium || '',
    standard: b.standard || '',
    // the course card (core/courseCard.js) is drawn from these: the type and the subjects there are now
    kind: kindOf(b),
    engine_key: b.engine_key || require('../utils/engineCourses').keyOf(b.name) || '',
    engine_group: require('../utils/engineCourses').groupOfName(b.name),   // 🎒 school / 🎯 exam: the app's two sections
    subjects: (b.subjects || []).map(s => s.name).filter(Boolean),
    // what the course holds (subjects, chapters, Notes, answers, free part) for the card's moving line
    facts: facts[b.name] || null,
    card_color: Number.isInteger(b.card_color) ? b.card_color : -1,
    card_mode: b.card_mode === 'image' ? 'image' : 'card',
    public_name: b.public_name || '',
    // 🎯 the Test Series for the course details (the same lines as the WhatsApp bot and the pay page)
    series_name: series[b.name]?.name || '',
    series_lines: series[b.name]?.lines || [],
  }));
  // 🎒 / 🎯 sections: every course key's group + the "लवकरच" lists (the phone keeps them; no extra call)
  const EC = require('../utils/engineCourses');
  res.json({ success: true, data, engine: { groups: EC.groupsObject(), coming_soon: EC.comingSoon() } });
});


// ── 🎓 Engine courses (owner 2026-12-05) ──
// GET /api/batches/engine-courses → the 6 fixed courses and the class each is linked to
exports.listEngineCourses = asyncHandler(async (req, res) => {
  const EC = require('../utils/engineCourses');
  const rows = await Batch.find({ engine_key: { $in: EC.KEYS } }, 'name engine_key is_active monthly_price quarterly_price halfyearly_price yearly_price subjects.name subjects.chapters.name').lean();
  const all = await Batch.find({}, 'name engine_key').lean();
  res.json({ success: true, data: EC.COURSES.map(c => { const b = rows.find(r => r.engine_key === c.key);
    return { ...c, linked: b ? { name: b.name, active: b.is_active !== false, prices: require('../utils/plans').pricesOf(b), subjects: (b.subjects || []).map(s => ({ name: s.name, chapters: (s.chapters || []).length })) } : null,
      guess: b ? '' : (all.find(x => !x.engine_key && EC.keyOf(x.name) === c.key)?.name || '') }; }), batches: all.map(b => b.name) });
});
// POST /api/batches/engine-courses { key, link?: existing class name, name?: new class name, subjects: [{ name, chapters: [..] }] }
// link → that class gets the key (students, payments, prices stay); else a new class is made. Subjects / lessons from the
// engine (sent by the Admin page, which has the engine) are added — never removed or renamed (a later engine adds new ones).
// 🌐 the engine's sample questions for the website / ads (text only, 4 options) — sent by the Admin page
function cleanSamples(list) {
  const s = (v, n) => String(v ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
  return (Array.isArray(list) ? list : []).map(x => ({ q: s(x?.q, 160), options: (Array.isArray(x?.options) ? x.options : []).slice(0, 4).map(o => s(o, 40)), answer: Math.max(0, Math.min(3, Number(x?.answer) || 0)), why: s(x?.why, 160), subject: s(x?.subject, 40) }))
    .filter(x => x.q && x.options.length === 4 && x.options.every(Boolean)).slice(0, 24);
}
exports.saveEngineCourse = asyncHandler(async (req, res) => {
  const EC = require('../utils/engineCourses'), c = EC.courseOf(String(req.body.key || ''));
  if (!c) throw new AppError('Unknown engine course', 400);
  const subs = Array.isArray(req.body.subjects) ? req.body.subjects : [];
  const cleanSubs = subs.map(s => ({ name: String(s?.name || '').trim().slice(0, 80), aliases: (Array.isArray(s?.aliases) ? s.aliases : []).map(x => String(x || '').trim().toLowerCase()).filter(Boolean).slice(0, 8), chapters: (Array.isArray(s?.chapters) ? s.chapters : []).map(x => String(x || '').trim().slice(0, 160)).filter(Boolean).slice(0, 80) })).filter(s => s.name).slice(0, 8);
  if (!cleanSubs.length) throw new AppError('Engine subjects missing', 400);
  const other = await Batch.findOne({ engine_key: c.key }, 'name').lean();
  let batch;
  const link = String(req.body.link || '').trim();
  if (link) {
    batch = await Batch.findOne({ name: link });
    if (!batch) throw new AppError('Class not found', 404);
    if (other && other.name !== batch.name) throw new AppError(`${c.key} is already linked to ${other.name}`, 409);
    if (batch.engine_key && batch.engine_key !== c.key) throw new AppError(`${batch.name} is already ${batch.engine_key}`, 409);
  } else if (other) {
    batch = await Batch.findOne({ name: other.name });   // already made: only the lessons are updated
  } else {
    const name = String(req.body.name || c.name).trim();
    if (await Batch.exists({ name })) throw new AppError('A class with this name exists — link it instead', 409);
    batch = new Batch({ name, icon: '🎓', kind: 'exam', standard: c.standard, medium: c.medium, board: 'Maharashtra', pricing_type: 'paid', ...EC.START_PRICES });
  }
  // a linked course with no price yet gets the starting price too (the owner changes it in Pricing)
  if (!require('../utils/plans').PLANS.some(p => Number(batch[p.field]) > 0)) Object.assign(batch, EC.START_PRICES);
  batch.engine_key = c.key;
  if (!batch.kind) batch.kind = 'exam';
  const samples = cleanSamples(req.body.samples); if (samples.length) batch.engine_samples = samples;
  if (Number(req.body.kinds) > 0) batch.engine_kinds = Math.min(5000, Math.round(Number(req.body.kinds)));
  let added = 0;
  for (const s of cleanSubs) {
    // the class may already call it by another name (English / इंग्रजी, Maths / गणित …): use that subject
    let sd = batch.subjects.find(x => x.name === s.name) || batch.subjects.find(x => s.aliases.includes(String(x.name).toLowerCase()));
    if (!sd) { batch.subjects.push({ name: s.name, chapters: [] }); sd = batch.subjects[batch.subjects.length - 1]; added++; }
    for (const ch of s.chapters) if (!sd.chapters.some(x => x.name === ch)) { sd.chapters.push({ name: ch, order: sd.chapters.length }); added++; }
  }
  await batch.save();
  await EC.refresh(); require('./guestController').resetFreeTestCounts(); require('../utils/courseFacts').resetCourseFacts?.();
  res.json({ success: true, data: { name: batch.name, key: c.key, added } });
});

// POST /api/batches/engine-courses/clean { key, subjects: [{ name, chapters }] } (owner 2026-12-06)
// The engine course becomes engine-only: the old server tests / questions / notes of the course and of its OLD courses
// (same key by name, not linked — e.g. "4थी … ( मराठी माध्यम )") are deleted, the course keeps only the engine's
// subjects and lessons, and an old course with no student is deleted (its name keeps working: engineCourses.resolveName).
// Never touched: साठा (SchStock), the महा-Test engine questions, teachers' papers, results, payments.
exports.cleanEngineCourse = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await engineClean(req.body || {}) });
});
// the cleaning itself (also run by the server when it makes an engine course by itself — utils/engineCourses.ensureCourses)
async function engineClean(body) {
  const req = { body };
  const EC = require('../utils/engineCourses'), c = EC.courseOf(String(req.body.key || ''));
  if (!c) throw new AppError('Unknown engine course', 400);
  await EC.refresh();
  const linked = await Batch.findOne({ engine_key: c.key });
  if (!linked) throw new AppError('Make or link the course first', 409);
  const subs = (Array.isArray(req.body.subjects) ? req.body.subjects : []).map(s => ({ name: String(s?.name || '').trim(), chapters: (Array.isArray(s?.chapters) ? s.chapters : []).map(x => String(x || '').trim()).filter(Boolean) })).filter(s => s.name && s.chapters.length);
  if (!subs.length) throw new AppError('Engine subjects missing', 400);
  const all = await Batch.find({}, 'name engine_key').lean();
  const old = all.filter(b => b.name !== linked.name && !b.engine_key && EC.keyOf(b.name) === c.key).map(b => b.name);
  const names = [linked.name, ...old];
  const User = require('../models/User');
  const M = n => require('../models/' + n);
  const chapterIds = (await Batch.find({ name: { $in: names } }, 'subjects.chapters._id').lean()).flatMap(b => (b.subjects || []).flatMap(s => (s.chapters || []).map(x => String(x._id))));
  const del = {};
  for (const [model, field] of [['Question', 'batch'], ['Quiz', 'batch'], ['Note', 'batch'], ['Lesson', 'batch'], ['SLSQuestion', 'batchId'], ['PassageBlock', 'batchId']]) {
    del[model] = (await M(model).deleteMany({ [field]: { $in: names } })).deletedCount || 0;
  }
  del.Concept = chapterIds.length ? ((await M('Concept').deleteMany({ chapterId: { $in: chapterIds } })).deletedCount || 0) : 0;
  // the course keeps only the engine's subjects and lessons, in the engine's order
  linked.subjects = subs.map(s => {
    const had = linked.subjects.find(x => x.name === s.name);
    return { ...(had ? { _id: had._id } : {}), name: s.name, chapters: s.chapters.map((ch, i) => { const h = had?.chapters?.find(x => x.name === ch); return { ...(h ? { _id: h._id } : {}), name: ch, order: i }; }) };
  });
  const samples = cleanSamples(req.body.samples); if (samples.length) linked.engine_samples = samples;
  if (Number(req.body.kinds) > 0) linked.engine_kinds = Math.min(5000, Math.round(Number(req.body.kinds)));
  await linked.save();
  // what still points at an old name moves to the engine course: leads, exam dates, महा-Test schedules, the महा-Test
  // engine questions, teachers' videos, the exam page, demo / shop links that keep the class name
  const moved = {};
  if (old.length) for (const [model, field] of [['GuestLead', 'batch'], ['GuestLead', 'link_batch'], ['ExamDate', 'batch'], ['WeeklySchedule', 'batch'], ['WeeklyEvent', 'batch'], ['EngineQuestion', 'batch'], ['TeacherVideo', 'batch'], ['SiteExam', 'batch']]) {
    try { const r = await M(model).updateMany({ [field]: { $in: old } }, { $set: { [field]: linked.name } }); if (r.modifiedCount) moved[`${model}.${field}`] = r.modifiedCount; } catch (e) { /* model without that field */ }
  }
  // old courses: deleted when no student has them (else kept, reported)
  const kept = [], removed = [];
  for (const n of old) {
    const st = await User.countDocuments({ role: 'student', assigned_batches: n });
    if (st) kept.push(`${n} (${st} students)`); else { await Batch.deleteOne({ name: n }); removed.push(n); }
  }
  await EC.refresh(); require('./guestController').resetFreeTestCounts(); require('../utils/courseFacts').resetCourseFacts?.();
  return { name: linked.name, key: c.key, deleted: del, moved, old_removed: removed, old_kept: kept };
}
exports.engineClean = engineClean;
