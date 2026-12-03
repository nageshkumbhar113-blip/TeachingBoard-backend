// 📦 one record per student per month (owner 2026-12-04 — "phone is the teacher, the server is the post office").
// The phone sends ONE day packet a day: each Digital Teacher test as a short row — subject, lesson, which test,
// right / questions, marks / max, seconds, the kinds that went wrong. Never the questions or the answers.
// days: { 'DD': { t: [[subject, lesson, kind, right, n, marks, max, sec, [[kindLabel, wrong, of]...]]...], st: streak, at } }
const mongoose = require('mongoose');

const studentMonthSchema = new mongoose.Schema(
  {
    student_code: { type: String, required: true, trim: true },
    month:        { type: String, required: true },   // 'YYYY-MM' (IST)
    batch:        { type: String, default: '' },
    days:         { type: mongoose.Schema.Types.Mixed, default: {} },
    updated_at:   { type: Date, default: Date.now },
  },
  { versionKey: false, minimize: false }
);
// one record per child per month; teachers' / parents' reads are by child (+ month)
studentMonthSchema.index({ student_code: 1, month: -1 }, { unique: true });

module.exports = mongoose.models.StudentMonth || mongoose.model('StudentMonth', studentMonthSchema);
