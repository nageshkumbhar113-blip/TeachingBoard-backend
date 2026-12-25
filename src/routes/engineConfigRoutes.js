// /api/engine-config — the question engine's Admin switches (Digital Teacher plan P5)
const express = require('express');
const { requireAdmin } = require('../middleware/auth');
const asyncHandler = require('../utils/asyncHandler');
const EngineConfig = require('../models/EngineConfig');

const router = express.Router();
let _memo = null;   // one small document; every change goes through PUT below
const practiceOf = p => Object.fromEntries(Object.entries(p && typeof p === 'object' ? p : {}).filter(([k]) => /^[0-9]{1,2}$|^[a-z]{2,8}[0-9]{1,2}$/.test(k)).map(([k, v]) => [k, { on: !!v?.on, per_day: Math.max(1, Math.min(10, parseInt(v?.per_day, 10) || 1)) }]));
// owner 2026-12-03: 4थी / 7वी practice papers ON, 2 a day, until the Admin changes them
// AISSEE Class 6 (2026-12-10): 2 practice papers a day = one full paper (Language + Maths + Intelligence + GK, the real share)
const DEFAULT_PRACTICE = { '4': { on: true, per_day: 2 }, '7': { on: true, per_day: 2 }, aissee6: { on: true, per_day: 2 }, nmms8: { on: true, per_day: 2 } };   // NMMS: MAT + SAT
const view = c => ({ teacher_tests: c ? c.teacher_tests !== false : true, practice: { ...DEFAULT_PRACTICE, ...practiceOf(c?.practice) } });

// GET /api/engine-config — read by the Teacher part of the app (no secret inside)
router.get('/', asyncHandler(async (req, res) => {
  if (!_memo) _memo = view(await EngineConfig.findOne({ key: 'main' }).lean());
  res.json({ success: true, data: _memo });
}));

// PUT /api/engine-config { teacher_tests?: bool, practice?: { '4': { on, per_day } } } — Admin
router.put('/', requireAdmin, asyncHandler(async (req, res) => {
  const set = { updated_at: new Date() };
  if (typeof req.body?.teacher_tests === 'boolean') set.teacher_tests = req.body.teacher_tests;
  // practice: { '4': { on, per_day } } — merged class by class
  for (const [k, v] of Object.entries(practiceOf(req.body?.practice))) set['practice.' + k] = v;
  const c = await EngineConfig.findOneAndUpdate({ key: 'main' }, { $set: set }, { upsert: true, new: true }).lean();
  _memo = view(c);
  res.json({ success: true, data: _memo });
}));

module.exports = router;
