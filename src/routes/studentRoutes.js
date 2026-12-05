const express = require('express');
const { requireAdmin, requireStudent } = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/rateLimiter');
const {
  createStudent,
  getStudents,
  updateStudent,
  resetDevice,
  deleteStudent,
  cleanupList,
  cleanupRun,
  deletedList,
  restoreDeleted,
  duplicateList,
  duplicateResolve,
  selfRegister,
  updateOwnDeviceToken,
} = require('../controllers/studentController');
const { getSyncState } = require('../controllers/syncStateController');
const { getQbankIndex, getQbankChapter } = require('../controllers/qbankController');
const { previewImport, runImport } = require('../controllers/studentImportController');

const router = express.Router();

// 5 registration attempts per IP per hour
const registerLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  max: 5,
  message: 'Too many registration attempts. Please try again after an hour.',
});

router.post('/register', registerLimiter, selfRegister); // public — no auth needed
router.get('/', requireAdmin, getStudents);
router.post('/', requireAdmin, createStudent);
// Admin › Students › 📥 Import (many students at once; preview first, nothing saved)
router.post('/import/preview', requireAdmin, previewImport);
router.post('/import', requireAdmin, runImport);
// one student by hand: the plan's price (nothing saved) / 🔁 a new plan or renewal (owner 2026-11-26)
router.post('/plan/preview', requireAdmin, require('../controllers/studentImportController').previewOne);
router.post('/:id/plan', requireAdmin, require('../controllers/studentImportController').renewOne);
// 🧹 साफ करा (list, then delete) · 🗑️ Deleted list · ♻️ Restore (owner 2026-11-30)
router.get('/cleanup', requireAdmin, cleanupList);
router.post('/cleanup', requireAdmin, cleanupRun);
router.get('/deleted', requireAdmin, deletedList);
router.get('/duplicates', requireAdmin, duplicateList);
router.post('/duplicates', requireAdmin, duplicateResolve);
router.post('/deleted/:id/restore', requireAdmin, restoreDeleted);
router.patch('/:id', requireAdmin, updateStudent);
router.delete('/:id', requireAdmin, deleteStudent);
router.post('/:id/reset-device', requireAdmin, resetDevice);

// ── Student: /api/student (self-service, own account only) ──────────────────
const selfRouter = express.Router();
selfRouter.patch('/device-token', requireStudent, updateOwnDeviceToken);
selfRouter.get('/sync-state', requireStudent, getSyncState);
// 🎁 the free days are over (4थी / 7वी): the Digital Teacher's first-payment offer
selfRouter.post('/free-end-offer', requireStudent, require('../controllers/studentController').freeEndOffer);
// 📦 the Digital Teacher's one call a day: the day's tests + what the phone needs back (owner 2026-12-04)
// at most 20 packets a child a day (the phone sends 1–8); more → refused (2026-12-04)
const dayPacketLimiter = createRateLimiter({ windowMs: 24 * 3600e3, max: 20, message: 'Too many day packets today', keyFn: req => (req.user?.student_code ? 'day:' + String(req.user.student_code).toUpperCase() : null) });
selfRouter.post('/day', requireStudent, dayPacketLimiter, require('../controllers/dayPacketController').dayPacket);
// 📱 a new phone: the child's own engine tests back (once per phone)
selfRouter.get('/day/history', requireStudent, dayPacketLimiter, require('../controllers/dayPacketController').dayHistory);
// the question bank one chapter at a time (controllers/qbankController.js)
selfRouter.get('/qbank/index', requireStudent, getQbankIndex);
selfRouter.get('/qbank/chapter', requireStudent, getQbankChapter);

module.exports = { router, selfRouter };
