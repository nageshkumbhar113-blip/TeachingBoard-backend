const { mongoose } = require('../config/db');

// ⚠️ "चूक कळवा" (owner 2026-12-03): a student, while solving a test, tells us a question looks wrong
// (two options the same, the answer wrong, a wrong letter / word, the picture …). One row per student per
// question; the Admin sees them grouped by `key` (Admin › ⚠️ चुकीचे प्रश्न) and marks the group ok / fixed;
// on "fixed" the Digital Teacher thanks the students who told us.
const questionReportSchema = new mongoose.Schema(
  {
    key:          { type: String, required: true, index: true },   // the same question → the same key
    student_code: { type: String, required: true, trim: true },
    source:       { type: String, enum: ['engine', 'admin'], default: 'admin' },
    reasons:      { type: [String], default: [] },                 // same_options | wrong_answer | wrong_text | picture | other
    note:         { type: String, default: '', maxlength: 300 },
    quiz_id:      { type: String, default: '' },
    quiz_title:   { type: String, default: '' },
    q_id:         { type: String, default: '' },
    q_index:      { type: Number, default: -1 },
    batch:        { type: String, default: '' },
    subject:      { type: String, default: '' },
    chapter:      { type: String, default: '' },
    // what the student saw (pictures only as links — a picture made inside the test is not kept)
    question:     { type: String, default: '', maxlength: 4000 },
    options:      { type: Object, default: {} },
    answer:       { type: String, default: '' },
    given:        { type: String, default: '' },
    explanation:  { type: String, default: '', maxlength: 4000 },
    image:        { type: String, default: '' },
    // an engine question: what makes it again (the kind, the lesson, which test)
    engine:       { type: Object, default: null },
    status:       { type: String, enum: ['open', 'ok', 'fixed'], default: 'open', index: true },
    resolved_at:  { type: Date, default: null },
    told_student: { type: Boolean, default: false },
  },
  { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, versionKey: false }
);
questionReportSchema.index({ key: 1, student_code: 1 }, { unique: true });
// the day packet's reply: a child's fixed reports; the questions taken out since the last packet (2026-12-04)
questionReportSchema.index({ student_code: 1, status: 1 });
questionReportSchema.index({ status: 1, created_at: -1 });

module.exports = mongoose.models.QuestionReport || mongoose.model('QuestionReport', questionReportSchema);
