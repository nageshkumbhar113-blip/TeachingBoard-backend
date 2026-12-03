const { mongoose } = require('../config/db');

// महा-Test questions made by the question engine (Digital Teacher plan P7, owner 2026-12-03).
// Admin › 📝 Test 1–4 › "🏆 महा-Test साठी इंजिन प्रश्न" makes them in the Admin's browser (pictures uploaded
// once, like any bank question) and keeps them here — NOT in the class's Question Bank, so students never see
// them before the test. A महा-Test schedule with question_source 'engine' draws its papers from here
// (utils/weeklyTests.js questionPool; questions already used in earlier weeks are skipped as usual).
const engineQuestionSchema = new mongoose.Schema(
  {
    batch:         { type: String, required: true, trim: true },
    subject:       { type: String, required: true, trim: true },
    chapter:       { type: String, default: '', trim: true },
    q_id:          { type: String, required: true, trim: true },
    type:          { type: String, default: 'mcq' },
    question:      { type: String, required: true },
    options:       { type: mongoose.Schema.Types.Mixed, default: {} },
    option_images: { type: mongoose.Schema.Types.Mixed, default: {} },
    answer:        { type: String, required: true },
    explanation:   { type: String, default: '' },
    image:         { type: String, default: null },
    difficulty:    { type: String, default: 'medium' },
    tags:          { type: [String], default: [] },
    set:           { type: Number, default: 0 },   // one whole paper (exam pattern) made at once; a महा-Test takes the next unused set
    seq:           { type: Number, default: 0 },   // its place in that paper
  },
  { versionKey: false, timestamps: { createdAt: 'created_at', updatedAt: false } }
);
engineQuestionSchema.index({ batch: 1, subject: 1 });
engineQuestionSchema.index({ q_id: 1 }, { unique: true });

module.exports = mongoose.models.EngineQuestion || mongoose.model('EngineQuestion', engineQuestionSchema);
