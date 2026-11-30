const { mongoose } = require("../config/db");

// 🗑️ A deleted student account, kept so it can be ♻️ restored (owner 2026-11-30: "chukun ala tr restore").
// The account itself is removed from users (so no list, push, sync or count sees it); this row keeps
// name / mobile / class / dates / tests and the whole old record (doc) to put it back as it was.
const deletedStudentSchema = new mongoose.Schema(
  {
    student_code: { type: String, required: true, index: true, trim: true },
    user_id: { type: String, default: "" },
    name: { type: String, default: "" },
    mobile: { type: String, default: "", index: true },
    assigned_batches: { type: [String], default: [] },
    school_name: { type: String, default: "" },
    joined_at: { type: Date, default: null },
    last_login_at: { type: Date, default: null },
    tests: { type: Number, default: 0 },
    was_bound: { type: Boolean, default: false },
    free_tier: { type: Boolean, default: false },
    deleted_at: { type: Date, default: Date.now, index: true },
    deleted_by: { type: String, default: "" },
    reason: { type: String, default: "" },
    doc: { type: mongoose.Schema.Types.Mixed, required: true },
  },
  { minimize: false }
);

module.exports = mongoose.models.DeletedStudent || mongoose.model("DeletedStudent", deletedStudentSchema);
