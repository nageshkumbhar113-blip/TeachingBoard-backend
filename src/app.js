require("dotenv").config();

if (!process.env.JWT_SECRET && !process.env.AUTH_SECRET) {
  console.error('FATAL: JWT_SECRET environment variable is not set. Server will not start.');
  process.exit(1);
}

const path    = require("path");
const express = require("express");
const cors    = require("cors");
const compression = require("compression");

const authRoutes     = require("./routes/authRoutes");
const quizRoutes     = require("./routes/quizRoutes");
const quizPatternRoutes = require("./routes/quizPatternRoutes");
const attemptRoutes  = require("./routes/attemptRoutes");
const lessonRoutes   = require("./routes/lessonRoutes");
const questionRoutes = require("./routes/questionRoutes");
const { router: studentRoutes, selfRouter: studentSelfRoutes } = require("./routes/studentRoutes");
const batchRoutes    = require("./routes/batchRoutes");
const { adminRouter: teacherAdminRoutes, teacherRouter: teacherDashRoutes } = require("./routes/teacherRoutes");
const { adminRouter: parentAdminRoutes,  parentRouter: parentDashRoutes  } = require("./routes/parentRoutes");
const appVersionRoutes = require("./routes/appVersionRoutes");
const { adminWordRouter, vocabRouter, studentWordRouter } = require("./routes/wordRoutes");
const { adminRouter: wordTestAdminRouter, studentRouter: wordTestStudentRouter } = require("./routes/wordTestRoutes");
const feeRoutes                         = require("./routes/feeRoutes");
const { router: paymentRoutes, webhook: paymentWebhook } = require("./routes/paymentRoutes");
const { adminRouter: noteAdminRouter, studentRouter: noteStudentRouter } = require("./routes/noteRoutes");
const { adminRouter: slsAdminRouter, studentRouter: slsStudentRouter, slsRouter } = require("./routes/slsRoutes");
const { teacherRouter: youtubeTeacherRouter, adminRouter: youtubeTeacherAdminRouter } = require("./routes/youtubeTeacherRoutes");
const { adminRouter: bannerAdminRouter, studentRouter: bannerStudentRouter } = require("./routes/bannerRoutes");
const { notFoundHandler, errorHandler } = require("./middleware/errorHandler");
const { createRateLimiter }             = require("./middleware/rateLimiter");

const app = express();

// Render sits behind a reverse proxy — without this, req.ip resolves to the
// proxy's own address for every request, so every per-IP rate limiter in
// this app (login, registration, payment preview/order, etc.) ends up
// keying on the SAME value for all users and becomes one shared global
// budget instead of a per-user one. `1` trusts exactly one hop (Render's own
// proxy), which is correct for Render's single-proxy setup.
app.set('trust proxy', 1);

// ── Security headers ─────────────────────────────────────────
app.disable('x-powered-by');
app.use((req, res, next) => {
  // HTTPS only from now on for this server (security audit 2026-11-22); not on local http
  if (req.secure || String(req.headers['x-forwarded-proto'] || '').startsWith('https')) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  // the hiring page records a 30-second voice (job.html) — the microphone only there
  res.setHeader('Permissions-Policy', `geolocation=(), microphone=${req.path === '/job.html' || req.path === '/job' ? '(self)' : '()'}, camera=()`);
  next();
});

// ── Response compression (gzip) ─────────────────────────────
// JSON only: the student sync payloads (full quiz lists with questions) are
// the bulk of our bandwidth and shrink ~70-80%. Everything else — the
// streamed Notes PDF (already compressed, and it forwards Content-Length),
// images, static files — is left exactly as before. Kill switch:
// DISABLE_COMPRESSION=1 in the Render env turns this off without a deploy.
if (process.env.DISABLE_COMPRESSION !== '1') {
  app.use(compression({
    threshold: 1024,
    filter: (_req, res) => /^application\/json\b/i.test(String(res.getHeader('Content-Type') || '')),
  }));
}

// ── CORS ────────────────────────────────────────────────────
// Set CORS_ORIGIN in env: comma-separated list of allowed origins.
// e.g. CORS_ORIGIN=https://teachingboard-frontend.vercel.app,https://teachingboard-backend.onrender.com
const allowedOrigins = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(",").map(o => o.trim()).filter(Boolean)
  : null;

// Capacitor Android sends capacitor://localhost (production) or https://localhost (dev)
const CAPACITOR_ORIGINS = new Set(['capacitor://localhost', 'https://localhost', 'http://localhost']);

app.use(cors({
  origin: (origin, cb) => {
    if (!origin) return cb(null, true); // server-to-server / curl / Render health checks
    if (CAPACITOR_ORIGINS.has(origin)) return cb(null, true);
    if (allowedOrigins && allowedOrigins.includes(origin)) return cb(null, true);
    cb(new Error(`CORS: origin '${origin}' not allowed`));
  },
  credentials: true,
}));

// ── Body parsing ────────────────────────────────────────────
// Admin › Ads › "Meta वर पाठवा": the ad's video / thumbnail bytes, passed straight on to Meta
app.use('/api/guest/admin/meta/upload', require('./middleware/auth').requireAdmin, express.raw({ type: () => true, limit: '40mb' }));   // admin first, then the bytes — only the studio's own ≈20 s videos now (a ready-made MP4 goes straight into Meta: 100 MB here ran the server out of memory, 2026-11-26)
// Higher limit for PDF note uploads only (base64 of 10MB PDF ≈ 13.5MB JSON)
app.use('/api/admin/notes/upload', express.json({ limit: '15mb' }));
// 👔 nkseduorbit.in/job: a 30-second voice + an optional resume (≤ 4 MB) as base64
app.use('/api/jobs/apply', express.json({ limit: '9mb' }));
// Capture the raw body so the Razorpay webhook can verify its signature.
app.use(express.json({
  limit: "2mb",
  verify: (req, _res, buf) => { req.rawBody = buf; },
}));
app.use(express.urlencoded({ extended: false }));

// ── No-cache for service worker and env config ───────────────
app.use((req, res, next) => {
  if (/\/(sw\.js|env\.js)(\?.*)?$/.test(req.path)) {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }
  next();
});

// ── Static frontend ─────────────────────────────────────────
// Try repo root first (works locally and on most hosts).
// FRONTEND_ROOT env var allows override when rootDir limits parent access (e.g. Render).
const FRONTEND_ROOT = process.env.FRONTEND_ROOT
  ? path.resolve(process.env.FRONTEND_ROOT)
  : path.resolve(__dirname, "../..");

app.use(express.static(FRONTEND_ROOT));

// ── Utility endpoints ────────────────────────────────────────
app.get("/ping",         (_req, res) => res.json({ message: "pong" }));
app.get("/api/health",   (_req, res) => res.json({ status: "ok", ts: Date.now() }));

// ── Short-URL redirects (works on Render without vercel.json) ──
app.get("/student", (req, res) => {
  const qs = req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";
  res.redirect(302, "/student-app/index.html" + qs);
});
app.get("/admin", (req, res) => res.redirect(302, "/admin-app/admin.html"));
app.get("/get-app", (req, res) => res.redirect(302, "/get-app.html"));
app.get("/teachers", (req, res) => res.redirect(302, "/teacher-portal/index.html"));

// ── Explicit HTML fallbacks (in case static path misses on Render) ──
function _sendFrontend(rel) {
  return (_req, res) => res.sendFile(path.join(FRONTEND_ROOT, rel));
}
app.get("/admin-app/admin.html",    _sendFrontend("admin-app/admin.html"));
app.get("/student-app/",            _sendFrontend("student-app/index.html"));
app.get("/student-app/index.html",  _sendFrontend("student-app/index.html"));
app.get("/favicon.ico",  (_req, res) => res.status(204).end());

// Login rate limiting lives in routes/authRoutes.js (POST /login only).

const vocabLimiter = createRateLimiter({
  windowMs: 60 * 1000,  // 1 minute
  max:      60,         // 60 requests per IP per minute
  message:  'Too many requests — please slow down',
});

// ── API routes ───────────────────────────────────────────────
app.use("/api/auth",      authRoutes);
app.use("/api/quizzes",   quizRoutes);
app.use("/api/quiz-patterns", quizPatternRoutes);
app.use("/api/attempts",  attemptRoutes);
app.use("/api/lessons",   lessonRoutes);
app.use("/api/questions", questionRoutes);
app.use("/api/students",  studentRoutes);
app.use("/api/student",   studentSelfRoutes);
app.use("/api/question-reports", require("./routes/questionReportRoutes"));   // ⚠️ "चूक कळवा" from the test player
app.use("/api/batches",   batchRoutes);
app.use("/api/teachers",  teacherAdminRoutes);
app.use("/api/teacher",   teacherDashRoutes);
app.use("/api/parents",      parentAdminRoutes);
app.use("/api/parent",       parentDashRoutes);
app.use("/api/app-version",  appVersionRoutes);
app.get("/api/admin/sync-state", require("./middleware/auth").requireAdmin, require("./controllers/syncStateController").getAdminSyncState);   // 🔄 Admin: download only what changed (audit 2026-11-27)
app.use("/api/admin/import",     require("./routes/importRoutes"));
app.use("/api/admin/security",   require("./routes/adminSecurityRoutes"));
app.use("/api/admin/words",      adminWordRouter);
app.use("/api/admin/word-tests", wordTestAdminRouter);
app.use("/api/vocab",            vocabLimiter, vocabRouter);
app.use("/api/student",          vocabLimiter, studentWordRouter);
app.use("/api/word-tests",       vocabLimiter, wordTestStudentRouter);
app.use("/api/fee",              feeRoutes);
app.post("/api/payment/webhook", paymentWebhook); // raw-body signature verify inside
app.use("/api/payment",          paymentRoutes);
app.use("/api/partners",         require("./routes/partnerRoutes"));
app.use("/api/referrals",        require("./routes/referralRoutes"));
app.use("/api/guest",            require("./routes/guestRoutes"));
app.use("/api/team",             require("./routes/teamRoutes"));   // 👥 the NKs Team app (CRM only)
app.use("/api/site",             require("./routes/siteRoutes"));   // Admin › Site / Exams + the public exam pages' data
app.use("/api/weekly",           require("./routes/weeklyRoutes"));
app.use("/api/shop",             require("./routes/shopRoutes"));
app.use("/api/usage",            require("./routes/usageRoutes"));
app.use("/api/help",             require("./routes/helpRoutes"));
app.use("/api/teacher-rules",    require("./routes/teacherRulesRoutes")); // 📜 rules a teacher accepts after a bulk import
app.use("/api/teacher-connect",  require("./routes/teacherConnectRoutes"));
app.use("/api/passage-blocks",   require("./routes/passageBlockRoutes"));
app.use("/api/tg",               require("./routes/tgRoutes"));   // 📨 the Telegram worker: a reward earned (X-Tg-Key)
app.use("/api/study-plan",       require("./routes/studyPlanRoutes"));
app.use("/api/admin/notes",     noteAdminRouter);
app.use("/api/notes",           noteStudentRouter);
app.use("/api/admin/sls",       slsAdminRouter);
app.use("/api/sls",             slsStudentRouter);
app.use("/api/sls",             slsRouter);
// Register/login rate-limiting is applied inside youtubeTeacherRoutes.js
// itself (only on those two routes) — the rest of the router (dashboard,
// video CRUD) shouldn't share that tight 30-req/15min budget.
app.use("/api/youtube-teacher", youtubeTeacherRouter);
app.use("/api/teacher-videos",  require("./routes/teacherVideoRoutes"));
app.use("/api/sch-stock",       require("./routes/schStockRoutes"));   // 📚 admin: scholarship generator stock
app.use("/api/engine-config",   require("./routes/engineConfigRoutes"));   // 🧑‍🏫 question engine switches (teachers see Test 1–4)
app.use("/api/notify-schedule", require("./routes/notifyScheduleRoutes"));   // 🔔 Admin › Notifications
app.use("/api/teacher-orders",  require("./routes/teacherOrderRoutes"));     // ➕ a teacher makes + pays for student accounts
app.use("/api/jobs",            require("./routes/jobRoutes"));            // 👔 hiring: nkseduorbit.in/job → Admin › भरती
app.use("/api/teacher-demo",    require("./routes/teacherDemoRoutes"));      // 🎯 teacher demo booked from an ad   // 🎬 a school teacher's videos for their own students
app.use("/api/admin",           youtubeTeacherAdminRouter);
app.use("/api/admin/banners",   bannerAdminRouter);
app.use("/api/banners",         bannerStudentRouter);

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
