const { mongoose } = require('../config/db');

// The question engine's Admin switches (Digital Teacher plan P5).
// teacher_tests: teachers see every lesson's Test 1–4 (to make their videos); Admin can switch it off.
const engineConfigSchema = new mongoose.Schema(
  {
    key:           { type: String, default: 'main', unique: true },
    teacher_tests: { type: Boolean, default: true },
    updated_at:    { type: Date, default: null },
  },
  { versionKey: false }
);

module.exports = mongoose.models.EngineConfig || mongoose.model('EngineConfig', engineConfigSchema);
