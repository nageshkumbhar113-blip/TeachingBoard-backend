// 📨 the Telegram worker's one call to Render (a reward earned) — see controllers/tgController.js
const router = require('express').Router();
const { reward } = require('../controllers/tgController');
router.post('/reward', reward);
module.exports = router;
