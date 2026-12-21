// 🎬 /api/engine-videos — NKs's default video for each lesson Test 1–4 (see engineVideoController)
const express = require('express');
const { requireAdmin } = require('../middleware/auth');
const ctrl = require('../controllers/engineVideoController');

const router = express.Router();
router.get('/', ctrl.map);                               // app (no login)
router.post('/tool', ctrl.toolSave);                     // owner's PC (x-engine-video-key)
router.get('/admin', requireAdmin, ctrl.adminList);
router.post('/admin/hide', requireAdmin, ctrl.adminHide);
module.exports = router;
