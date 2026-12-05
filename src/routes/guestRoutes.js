const T = require('../controllers/teamController');   // admin or a team member (CRM)
const express = require('express');
const c = require('../controllers/guestController');
const B = require('../controllers/botController');
const { attachUserIfPresent, requireAdmin } = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/rateLimiter');

const router = express.Router();

// New guest sessions per IP — a whole class on one school Wi-Fi must fit.
const sessionLimiter = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 120, message: 'Too many requests — please try again later' });
const writeLimiter   = createRateLimiter({ windowMs: 60 * 1000, max: 60, message: 'Too many requests — please try again later' });

router.get('/batches', c.listBatches);
router.post('/session', sessionLimiter, attachUserIfPresent, c.createSession);
router.post('/event',   writeLimiter, attachUserIfPresent, c.requireGuest, c.recordEvent);
// an engine-course test by a visitor (made on the phone): counted for the family (bot, offer) — owner 2026-12-06
router.post('/engine-test', writeLimiter, attachUserIfPresent, c.requireGuest, c.engineTest);
router.post('/contact', writeLimiter, attachUserIfPresent, c.requireGuest, c.saveContact);
router.post('/device-token', writeLimiter, attachUserIfPresent, c.requireGuest, c.saveDeviceToken);
router.post('/offer',   writeLimiter, attachUserIfPresent, c.requireGuest, c.claimOffer);
router.get('/public/:gid', writeLimiter, c.publicSummary);
router.post('/checkout', writeLimiter, attachUserIfPresent, c.checkout);
router.get('/rank/:quizId', attachUserIfPresent, c.requireGuest, c.getRank);

router.get('/exams', c.nextExam);
router.get('/admin/exams', requireAdmin, c.adminListExams);
router.post('/admin/exams', requireAdmin, c.adminAddExam);
router.delete('/admin/exams/:id', requireAdmin, c.adminDeleteExam);
router.get('/admin/leads',  requireAdmin, c.adminLeads);
router.post('/admin/lead-pin', T.requireAdminOrStaff, c.adminLeadPin);
router.post('/admin/bot-backfill', requireAdmin, c.adminBotBackfill);
router.post('/admin/leads-add', T.requireAdminOrStaff, c.adminLeadsAdd);
router.get('/admin/mt-list', T.requireAdminOrStaff, c.adminMtList);
router.post('/admin/lead-paid', requireAdmin, c.adminLeadPaid);
router.post('/admin/team-offer', T.requireAdminOrStaff, c.adminTeamOffer);
router.post('/admin/stop-offer', T.requireAdminOrStaff, c.adminStopOffer);
router.get('/admin/offer-config', requireAdmin, c.adminOfferConfig);
router.put('/admin/offer-config', requireAdmin, c.adminSaveOfferConfig);
router.get('/offer-config', c.offerConfig);
router.post('/admin/app-students-backfill', requireAdmin, c.adminAppStudentsBackfill);
router.post('/admin/mt-reminded', T.requireAdminOrStaff, c.adminMtReminded);
// WhatsApp bot (Cloudflare Worker, wa-worker/): the child's facts, its requests, and Admin › CRM's token
router.get('/bot-config', B.config);
router.post('/bot/wa-login', B.requireBotKey, B.waLogin);
router.get('/bot/lead/:gid', B.requireBotKey, B.lead);
router.post('/bot/action', B.requireBotKey, B.action);
router.post('/bot/usage', B.requireBotKey, B.usage);
router.get('/bot/course-info', B.requireBotKey, B.courseInfo);
router.get('/bot/paid-mobiles', B.requireBotKey, B.paidMobiles);
router.get('/admin/bot-token', T.requireAdminOrStaff, B.adminToken);
router.get('/admin/funnel', requireAdmin, c.adminFunnel);
router.get('/admin/ad-content', requireAdmin, c.adminAdContent);
router.get('/admin/meta', requireAdmin, c.adminMeta);
router.post('/admin/meta/upload', requireAdmin, c.adminMetaUpload);
router.post('/admin/meta/ad', requireAdmin, c.adminMetaCreateAd);
router.get('/admin/meta/videos', requireAdmin, c.adminMetaVideos);
router.get('/admin/meta/adsets', requireAdmin, c.adminMetaAdsets);   // 🎯 who each ad set reaches   // 📚 videos uploaded straight into Meta
router.post('/admin/meta/action', requireAdmin, c.adminMetaAction);
router.get('/admin/google', requireAdmin, c.adminGoogle);
router.post('/admin/google/action', requireAdmin, c.adminGoogleAction);
router.post('/admin/google/topup', requireAdmin, c.adminGoogleTopup);
router.get('/admin/ad-scripts', requireAdmin, c.adminAdScripts);
router.post('/admin/ad-scripts', requireAdmin, c.adminAdScriptSave);
router.delete('/admin/ad-scripts/:sid', requireAdmin, c.adminAdScriptDelete);
// 🗣️ Ad Studio: a script scene's line in Edge's free Marathi voice (admin only)
const adVoiceLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 60, message: 'थोडं थांबा आणि पुन्हा प्रयत्न करा' });
router.post('/admin/ad-voice', requireAdmin, adVoiceLimiter, c.adminAdVoice);
router.delete('/admin/google/topup/:i', requireAdmin, c.adminGoogleTopupDelete);

module.exports = router;
