const { mongoose } = require("../config/db");

// 📊 A teacher's weekly class report (owner 2026-11-30): made ONCE a week (Sunday evening) from that
// week's tests, then only read — the teacher's tab and the PDF never recount. Last 12 weeks are kept.
// students: [{ code, name, batches, tests, days, right, total, lessons: { "विषय|धडा": [right, total] },
//              types: { "विषय|धडा|प्रकार": [right, total] }, mistakes: { kind: count } }]
const teacherWeekReportSchema = new mongoose.Schema(
  {
    teacher_code: { type: String, required: true, index: true },
    week: { type: String, required: true },        // IST Monday of the week, 'YYYY-MM-DD'
    from: { type: Date, required: true },
    to: { type: Date, required: true },
    made_at: { type: Date, default: Date.now },
    students: { type: [mongoose.Schema.Types.Mixed], default: [] },
  },
  { minimize: false, versionKey: false }
);
teacherWeekReportSchema.index({ teacher_code: 1, week: -1 }, { unique: true });

module.exports = mongoose.models.TeacherWeekReport || mongoose.model("TeacherWeekReport", teacherWeekReportSchema);
