const Quiz = require("../models/Quiz");
const asyncHandler = require("../utils/asyncHandler");
const AppError = require("../utils/AppError");
const { QUIZ_STATUSES, buildQuizDocument, serializeQuiz } = require("../utils/quizPayload");
const { notifyBatch } = require("../utils/studentNotify");
const { isQuizLocked, chapterLockedBody } = require("../utils/contentAccess");

const MAX_SECTION_COUNT = 200;
const MAX_SECTIONS_PER_REQUEST = 20;

// Same "populated options / resolvable answer" rule normalizeQuestions
// enforces at publish time — filtered out here so a bad bank question never
// makes it into a generated section only to 400 later at publish.
function isPublishable(question) {
  const options = question.options || {};
  const populatedKeys = ["A", "B", "C", "D"].filter(
    key => (options[key] && String(options[key]).trim()) || (question.option_images && question.option_images[key])
  );
  if (populatedKeys.length < 2) return false;
  const answer = String(question.answer || "").trim().toUpperCase();
  return populatedKeys.includes(answer);
}

// Fisher-Yates — guarantees a properly interleaved order regardless of how
// the aggregation pipeline happened to stream results in.
function _shuffleArray(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function isAdminRequest(req) {
  return req.user?.role === "admin";
}

function getAllowedBatches(req) {
  if (req.user?.role !== 'student') return null;
  return Array.isArray(req.userDoc?.assigned_batches)
    ? req.userDoc.assigned_batches.map(item => String(item || '').trim()).filter(Boolean)
    : [];
}

// Metadata only — no questions/answers — so a locked quiz can still be listed
// with a lock icon without leaking its content.
function serializeLockedQuiz(quiz) {
  const full = serializeQuiz(quiz, { includeAnswers: false });
  return {
    quiz_id: full.quiz_id,
    title: full.title,
    subject: full.subject,
    chapter: full.chapter,
    batch: full.batch,
    status: full.status,
    updated_at: full.updated_at,
    version: full.version,
    question_count: (full.questions || []).length,
    questions: [],
    locked: true
  };
}

function requireLogin(req, res) {
  if (!req.user && require('../middleware/auth').noTokenDuringDbTrouble(req, res)) return false;   // DB trouble: "try again", not "log in"
  if (!req.user) {
    res.status(401).json({ success: false, message: "Login required" });
    return false;
  }
  return true;
}

function parseStatusFilter(rawStatus, isAdmin) {
  if (rawStatus === undefined) {
    return null;
  }

  const status = String(rawStatus).trim().toLowerCase();

  if (!QUIZ_STATUSES.has(status)) {
    throw new AppError('status must be either "draft" or "published"', 400);
  }

  // Non-admins must not be able to fetch draft quizzes
  if (status === 'draft' && !isAdmin) {
    throw new AppError('Quiz not found', 404);
  }

  return status;
}

exports.createQuiz = asyncHandler(async (req, res) => {
  const existingQuiz = req.body.quiz_id
    ? await Quiz.findOne({ quiz_id: String(req.body.quiz_id).trim() })
    : null;
  const wasPublished = existingQuiz?.status === 'published';

  const quizPayload = buildQuizDocument(req.body, existingQuiz);
  let quiz;

  if (existingQuiz) {
    Object.assign(existingQuiz, quizPayload);
    quiz = await existingQuiz.save();
  } else {
    quiz = await Quiz.create(quizPayload);
  }

  // Only the draft→published transition — not every autosave/edit — should
  // reach students, and only once per quiz (repeat edits after publishing
  // stay silent since wasPublished is already true by then).
  if (quiz.status === 'published' && !wasPublished) {
    notifyBatch(
      quiz.batch,
      '📝 नवीन Test उपलब्ध!',
      `${quiz.subject} — "${quiz.title}" आत्ताच द्या`,
      { type: 'new_test', quiz_id: quiz.quiz_id, batch: quiz.batch }
    ).catch(err => console.warn('quiz-publish notify failed:', err.message));
  }

  res.status(existingQuiz ? 200 : 201).json({
    success: true,
    data: serializeQuiz(quiz, { includeAnswers: true })
  });
});

exports.getQuizzes = asyncHandler(async (req, res) => {
  if (req.authDenied) {
    return res.status(403).json({
      success: false,
      message: req.authDenied.message,
      code: req.authDenied.code,
      expiryDate: req.authDenied.expiryDate || '',
    });
  }
  if (!requireLogin(req, res)) return;

  const isAdmin = isAdminRequest(req);
  const statusFilter = parseStatusFilter(req.query.status, isAdmin);
  const filter = {};

  if (statusFilter) {
    filter.status = statusFilter;
  } else if (!isAdmin) {
    filter.status = "published";
  }

  const allowedBatches = getAllowedBatches(req);
  if (allowedBatches && !allowedBatches.length) {
    return res.json({ success: true, count: 0, data: [] });
  }
  if (allowedBatches) {
    filter.batch = { $in: allowedBatches };
  }

  // ?batch=<class> (index audit 2026-11-27): one class only (Teacher › competitive paper used to download every
  // published test and keep one class). Never widens what this login may see.
  const oneBatch = String(req.query.batch || '').trim();
  if (oneBatch) {
    if (allowedBatches && !allowedBatches.includes(oneBatch)) return res.json({ success: true, count: 0, data: [] });
    filter.batch = oneBatch;
  }

  // Tests "only what changed" (owner 2026-11-27, new apps): ?versions=1 → { quiz_id: "updated|version|L/U" } for every
  // test this login gets (a few KB, no questions); the app then asks ?ids=a,b,c for just the new / changed / newly
  // locked or unlocked ones (the same items as the full list). Old apps never send these and get the full list.
  if (req.query.versions === '1') {
    const rows = await Quiz.find(filter)
      .select('quiz_id updated_at version batch subject chapter paper_mode sections.source_batch sections.subject sections.chapter status')
      .lean();
    const versions = {};
    for (const q of rows) {
      const locked = await isQuizLocked(req.userDoc, q);
      versions[q.quiz_id] = `${q.updated_at ? new Date(q.updated_at).getTime() : 0}|${q.version || 0}|${locked ? 'L' : 'U'}`;
    }
    return res.json({ success: true, count: rows.length, versions });
  }
  if (req.query.ids !== undefined) {
    const ids = String(req.query.ids || '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 100);
    if (!ids.length) return res.json({ success: true, count: 0, data: [] });
    filter.quiz_id = { $in: ids };
  }

  // Server memory (Admin audit 2026-11-27): the whole list used to be loaded at once — 445 tests with every question
  // ≈ 20 MB of JSON and +110–160 MB of server memory per call (Render restarted at 512 MB). Now the tests are read one
  // at a time from the database and written out as they come: the same JSON (same items, same order, same fields —
  // only "count" now comes after "data"), with the memory of one test instead of all of them.
  // Kill switch: QUIZ_LIST_STREAM=0 → the old way.
  if (process.env.QUIZ_LIST_STREAM === '0') {
    const quizzes = await Quiz.find(filter).sort({ updated_at: -1 });
    const data = [];
    for (const quiz of quizzes) {
      data.push(
        (await isQuizLocked(req.userDoc, quiz))
          ? serializeLockedQuiz(quiz)
          : serializeQuiz(quiz, {
              // Student clients cache full quizzes for offline play and local scoring.
              includeAnswers: true
            })
      );
    }
    return res.json({ success: true, count: data.length, data });
  }

  const cursor = Quiz.find(filter).sort({ updated_at: -1 }).cursor({ batchSize: 20 });
  let n = 0, started = false;
  try {
    for await (const quiz of cursor) {
      const item = (await isQuizLocked(req.userDoc, quiz))
        ? serializeLockedQuiz(quiz)
        : serializeQuiz(quiz, { includeAnswers: true });   // students cache full quizzes for offline play and scoring
      if (!started) { res.status(200).type('application/json'); res.write('{"success":true,"data":['); started = true; }
      else res.write(',');
      // a slow phone: wait until the network has taken what was written (memory stays small)
      if (!res.write(JSON.stringify(item))) await new Promise(r => { res.once('drain', r); res.once('close', r); });
      n++;
      if (res.destroyed || res.writableEnded) { await cursor.close().catch(() => {}); return; }   // the phone went away
    }
  } catch (err) {
    await cursor.close().catch(() => {});
    if (!started) throw err;              // nothing sent yet: the usual error answer
    return res.destroy(err);              // half-sent: cut it (the app retries; never a broken "success")
  }
  if (!started) { res.status(200).type('application/json'); res.write('{"success":true,"data":['); }
  res.end(`],"count":${n}}`);
});

exports.getQuizById = asyncHandler(async (req, res) => {
  if (req.authDenied) {
    return res.status(403).json({
      success: false,
      message: req.authDenied.message,
      code: req.authDenied.code,
      expiryDate: req.authDenied.expiryDate || '',
    });
  }
  if (!requireLogin(req, res)) return;

  const isAdmin = isAdminRequest(req);
  const quiz = await Quiz.findOne({ quiz_id: req.params.id });

  if (!quiz) {
    throw new AppError("Quiz not found", 404);
  }

  if (!isAdmin && quiz.status !== "published") {
    throw new AppError("Quiz not found", 404);
  }

  const allowedBatches = getAllowedBatches(req);
  if (allowedBatches && (!quiz.batch || !allowedBatches.includes(quiz.batch))) {
    throw new AppError("Quiz not found", 404);
  }

  if (await isQuizLocked(req.userDoc, quiz)) {
    return res.status(403).json(chapterLockedBody());
  }

  res.json({
    success: true,
    data: serializeQuiz(quiz, {
      includeAnswers: true
    })
  });
});

exports.generateQuestions = asyncHandler(async (req, res) => {
  const sections = Array.isArray(req.body?.sections) ? req.body.sections : null;
  if (!sections || sections.length === 0) {
    throw new AppError("sections must be a non-empty array", 400);
  }
  if (sections.length > MAX_SECTIONS_PER_REQUEST) {
    throw new AppError(`sections cannot exceed ${MAX_SECTIONS_PER_REQUEST}`, 400);
  }

  const results = await Promise.all(
    sections.map(async (section, index) => {
      const key = String(section?.key || "").trim() || `sec_${index}`;
      const batch = String(section?.source_batch || "").trim();
      const subject = String(section?.subject || "").trim();
      const chapter = String(section?.chapter || "").trim();
      const count = Math.min(Math.max(parseInt(section?.count, 10) || 0, 0), MAX_SECTION_COUNT);
      const excludeQIds = Array.isArray(section?.exclude_q_ids)
        ? section.exclude_q_ids.map(id => String(id).trim()).filter(Boolean)
        : [];

      if (!batch || !subject) {
        throw new AppError(`sections[${index}] requires source_batch and subject`, 400);
      }
      if (count <= 0) {
        throw new AppError(`sections[${index}].count must be a positive number`, 400);
      }

      // Source: questions already embedded in existing PUBLISHED quizzes for
      // this batch+subject — not the mostly-empty standalone Question bank.
      // Teachers already author real content by building chapter tests; this
      // reuses that content instead of asking them to build a second bank.
      // chapter omitted = subject-wide (all chapters of this subject), the
      // normal case for scholarship/NMMS-style papers.
      const matchQuiz = { status: "published", batch, subject };
      if (chapter) matchQuiz.chapter = chapter;

      const basePipeline = [
        { $match: matchQuiz },
        { $unwind: "$questions" },
        { $replaceRoot: { newRoot: "$questions" } },
        ...(excludeQIds.length ? [{ $match: { q_id: { $nin: excludeQIds } } }] : []),
        // Dedupe — the same bank question can end up embedded in more than
        // one quiz; `available`/the picked set should count it once.
        { $group: { _id: "$q_id", doc: { $first: "$$ROOT" } } },
        { $replaceRoot: { newRoot: "$doc" } }
      ];

      // Over-sample so filtering out unpublishable questions after the
      // fact still leaves close to `count` results.
      const sampleSize = Math.min(count * 3, MAX_SECTION_COUNT * 3);

      const [sampled, availableAgg] = await Promise.all([
        Quiz.aggregate([...basePipeline, { $sample: { size: sampleSize } }]),
        Quiz.aggregate([...basePipeline, { $count: "total" }])
      ]);
      const available = availableAgg[0]?.total || 0;

      // $sample right after a $group stage (needed above to dedupe q_id)
      // reliably randomizes *which* docs get picked, but in practice the
      // *order* they come back in still tends to cluster by source quiz —
      // i.e. by chapter, since a subject-wide pick draws from several
      // chapter-specific quizzes in turn. Explicit shuffle guarantees a
      // properly interleaved order regardless of that pipeline quirk.
      const questions = _shuffleArray(sampled.filter(isPublishable)).slice(0, count);

      return {
        key,
        requested: count,
        available,
        returned: questions.length,
        questions: questions.map(q => ({
          q_id: q.q_id,
          question: q.question,
          options: q.options,
          answer: q.answer,
          image: q.image || null,
          option_images: q.option_images || {},
          type: "mcq"
        }))
      };
    })
  );

  res.json({ success: true, data: results });
});

exports.deleteQuiz = asyncHandler(async (req, res) => {
  const quiz = await Quiz.findOneAndDelete({ quiz_id: req.params.id });

  if (!quiz) {
    throw new AppError("Quiz not found", 404);
  }

  res.json({
    success: true,
    data: {
      quiz_id: quiz.quiz_id
    }
  });
});
