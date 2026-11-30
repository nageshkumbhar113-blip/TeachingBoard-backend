const express = require('express');
const { requireAdmin, requireTeacher } = require('../middleware/auth');
const {
  getTeachers,
  createTeacher,
  updateTeacher,
  deleteTeacher,
  getUnassignedStudents,
  registerTeacher,
  getMyStudents,
  getStudentAttempts,
  updateDeviceToken,
  getWeeklyAnalytics,
  getMonthlyAnalytics,
  getWeakTopics,
  getStrongTopics,
  getRanking,
} = require('../controllers/teacherController');
const {
  sendNotification,
  getNotificationHistory,
} = require('../controllers/notificationController');
const { getTeacherVocabScores } = require('../controllers/wordController');
const { createRateLimiter } = require('../middleware/rateLimiter');
const {
  getMyPaperQuota,
  getQuotaConfig,
  setQuotaConfig,
  listQuotas,
  setOverride,
} = require('../controllers/paperQuotaController');

const registerLimiter = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 10, message: 'Too many registration attempts, please try again later' });

// ── Admin CRUD: mounted at /api/teachers ──────────────────────────────────────
const adminRouter = express.Router();
adminRouter.get('/',                     requireAdmin, getTeachers);
adminRouter.get('/unassigned-students',  requireAdmin, getUnassignedStudents);
// 📊 make the weekly class reports now (back = weeks before this one too; teacher_code = only one teacher)
adminRouter.post('/weekly-report/build', requireAdmin, require('../utils/asyncHandler')(async (req, res) => {
  const back = Math.min(11, Math.max(0, parseInt(req.body?.back) || 0));
  const out = await require('../utils/teacherWeekly').buildAll({ back, teacherCode: String(req.body?.teacher_code || '').trim() });
  res.json({ success: true, data: out });
}));
adminRouter.post('/register',            registerLimiter, registerTeacher);
adminRouter.get('/paper-quota',          requireAdmin, listQuotas);
adminRouter.get('/paper-quota/config',   requireAdmin, getQuotaConfig);
adminRouter.put('/paper-quota/config',   requireAdmin, setQuotaConfig);
adminRouter.put('/:id/paper-quota-override', requireAdmin, setOverride);
adminRouter.post('/',                    requireAdmin, createTeacher);
adminRouter.patch('/:id',                requireAdmin, updateTeacher);
adminRouter.delete('/:id',               requireAdmin, deleteTeacher);

// ── Teacher dashboard: mounted at /api/teacher ───────────────────────────────
const teacherRouter = express.Router();
teacherRouter.get('/students',                    requireTeacher, getMyStudents);
teacherRouter.get('/paper-quota',                requireTeacher, getMyPaperQuota);
teacherRouter.get('/students/:code/attempts',     requireTeacher, getStudentAttempts);
teacherRouter.patch('/device-token',              requireTeacher, updateDeviceToken);
teacherRouter.get('/analytics/weekly',            requireTeacher, getWeeklyAnalytics);
teacherRouter.get('/analytics/monthly',           requireTeacher, getMonthlyAnalytics);
teacherRouter.get('/analytics/weak-topics',       requireTeacher, getWeakTopics);
teacherRouter.get('/analytics/strong-topics',     requireTeacher, getStrongTopics);
teacherRouter.get('/analytics/ranking',           requireTeacher, getRanking);
teacherRouter.post('/send-notification',          requireTeacher, sendNotification);
teacherRouter.get('/notification-history',        requireTeacher, getNotificationHistory);
teacherRouter.get('/vocab-scores',                requireTeacher, getTeacherVocabScores);
// 📊 weekly class report (made on Sunday evening, only read here). First time: the last 4 weeks are made once.
teacherRouter.get('/weekly-report', requireTeacher, require('../utils/asyncHandler')(async (req, res) => {
  const TW = require('../utils/teacherWeekly');
  const me = req.userDoc || await require('../models/User').findOne({ user_id: req.user.id }).lean();
  if (!me?.teacher_code) return res.status(404).json({ success: false, message: 'Teacher not found' });
  let reports = await TW.reportsFor(me.teacher_code, Number(req.query.weeks) || 12);
  if (!reports.length && (me.assigned_students || []).length) { await TW.buildAll({ back: 3, teacherCode: me.teacher_code }); reports = await TW.reportsFor(me.teacher_code, Number(req.query.weeks) || 12); }
  res.json({ success: true, data: reports });
}));

module.exports = { adminRouter, teacherRouter };
