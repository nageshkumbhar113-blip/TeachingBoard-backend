// /api/engine-config — the question engine's Admin switches (Digital Teacher plan P5)
const express = require('express');
const { requireAdmin } = require('../middleware/auth');
const asyncHandler = require('../utils/asyncHandler');
const EngineConfig = require('../models/EngineConfig');

const router = express.Router();
let _memo = null;   // one small document; every change goes through PUT below
const view = c => ({ teacher_tests: c ? c.teacher_tests !== false : true });

// GET /api/engine-config — read by the Teacher part of the app (no secret inside)
router.get('/', asyncHandler(async (req, res) => {
  if (!_memo) _memo = view(await EngineConfig.findOne({ key: 'main' }).lean());
  res.json({ success: true, data: _memo });
}));

// PUT /api/engine-config { teacher_tests: true | false } — Admin
router.put('/', requireAdmin, asyncHandler(async (req, res) => {
  const set = { updated_at: new Date() };
  if (typeof req.body?.teacher_tests === 'boolean') set.teacher_tests = req.body.teacher_tests;
  const c = await EngineConfig.findOneAndUpdate({ key: 'main' }, { $set: set }, { upsert: true, new: true }).lean();
  _memo = view(c);
  res.json({ success: true, data: _memo });
}));

module.exports = router;
