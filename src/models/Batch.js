const { mongoose } = require('../config/db');

const chapterSchema = new mongoose.Schema(
  {
    name:  { type: String, required: true, trim: true },
    order: { type: Number, default: 0 },
    // Admin override: chapter stays open to free-tier students even though
    // it is not the subject's first chapter (first chapter is always free).
    is_free: { type: Boolean, default: false },
  },
  { _id: false }
);

const subjectSchema = new mongoose.Schema(
  {
    name:     { type: String, required: true, trim: true },
    chapters: { type: [chapterSchema], default: [] },
  },
  { _id: false }
);

const discountSchema = new mongoose.Schema(
  {
    type: { type: String, enum: ['fixed', 'percentage'], required: true },
    value: { type: Number, required: true, min: 0 },
  },
  { _id: false }
);

const batchSchema = new mongoose.Schema(
  {
    name:     { type: String, required: true, unique: true, trim: true },
    icon:     { type: String, default: '📚', trim: true },
    cover_image: { type: String, default: '', trim: true }, // 16:9 (1200x675) showcase image
    subjects: { type: [subjectSchema], default: [] },

    // Descriptive metadata only — `name` (above) stays the ONE identity key
    // used everywhere (chapterId, assigned_batches, every batch-scoped
    // collection). These are purely additive, optional, and never affect
    // any lookup — added so Board/Medium/Class can be searched and
    // filtered on (admin batch creation, student subscribe picker,
    // YouTube Teacher "Teaching Areas") without touching that identity
    // scheme or any of the ~20 collections keyed by it.
    board:    { type: String, default: '', trim: true }, // e.g. "Maharashtra State Board"
    medium:   { type: String, default: '', trim: true }, // e.g. "English", "Semi-English", "Marathi"
    standard: { type: String, default: '', trim: true }, // e.g. "10th", "NMMS" — free text, not just a number (some batches are exam-prep, not a plain class)
    // the course type: 'exam' = Competitive Exam (free tests), 'regular' = a school class (free chapter: notes,
    // exercise answers, practice); '' = guessed from the name (core/courseCard.js kindOf, utils/courseKind.js)
    kind:     { type: String, enum: ['', 'exam', 'regular'], default: '' },
    // 🎓 an engine course (utils/engineCourses.js): fixed key, its subjects / lessons come from the engine — '' = a normal course
    engine_key: { type: String, enum: ['', ...require('../utils/engineCourses').KEYS], default: '' },   // the course list: utils/engineCourses.js
    // 🌐 a few engine questions (text only) for the website / ads — sent by the Admin page, which has the engine
    engine_samples: { type: mongoose.Schema.Types.Mixed, default: undefined },
    // how many kinds of question the engine has for this course (the course card: "N प्रकार")
    engine_kinds: { type: Number, default: 0 },
    // the course card's colours: 0-7 = one of core/courseCard.js's 8 gradients; -1 = picked from the name
    card_color: { type: Number, default: -1, min: -1, max: 7 },
    // what the course card shows: 'card' = the card drawn by the app (default), 'image' = the uploaded cover picture
    card_mode: { type: String, enum: ['card', 'image'], default: 'card' },
    // the name parents see in WhatsApp / the pay page ("8वी NMMS" → "8वी NMMS Test Series"); '' = made from the name
    // (utils/seriesInfo.js cleanName). The batch's own name stays the key everywhere.
    public_name: { type: String, default: '', trim: true, maxlength: 60 },

    // Pricing
    pricing_type: { type: String, enum: ['free', 'paid'], default: 'paid' },

    // Subscription pricing (Jio/Hotstar style — student picks monthly or yearly)
    monthly_price: { type: Number, default: 0, min: 0 },
    yearly_price:  { type: Number, default: 0, min: 0 },
    // 3 and 6 months (owner 2026-12-05) — 0 = not offered (utils/plans.js)
    quarterly_price:  { type: Number, default: 0, min: 0 },
    halfyearly_price: { type: Number, default: 0, min: 0 },
    // Free trial granted on first subscribe (days). 0 = no trial.
    trial_days:    { type: Number, default: 1, min: 0 },

    // Legacy single-price fields (kept for backward compatibility)
    base_price: { type: Number, default: 0, min: 0 },
    discount: { type: discountSchema, default: null },
    discounted_price: { type: Number, default: 0, min: 0 },

    // Status
    is_active: { type: Boolean, default: true },
    description: { type: String, default: '', trim: true },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
    versionKey: false,
  }
);

module.exports = mongoose.models.Batch || mongoose.model('Batch', batchSchema);
