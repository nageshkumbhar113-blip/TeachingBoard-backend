const { mongoose } = require('../config/db');

// 🩺 nkseduorbit.in/check — a student whose app opens but tests do not submit
// opens this link; the page checks the phone (Chrome/WebView, Android, clock,
// server, storage) and leaves one report here so the admin can see why.
const diagReportSchema = new mongoose.Schema(
  {
    code:    { type: String, default: '', trim: true, index: true },   // student code from ?c=
    ua:      { type: String, default: '' },
    chrome:  { type: Number, default: 0 },
    android: { type: String, default: '' },
    model:   { type: String, default: '' },
    verdict: { type: String, default: '' },          // ok | warn | bad
    issues:  { type: [String], default: [] },
    checks:  { type: Object, default: {} },
    ip:      { type: String, default: '' },
  },
  { timestamps: { createdAt: 'created_at', updatedAt: false }, versionKey: false }
);

module.exports = mongoose.models.DiagReport || mongoose.model('DiagReport', diagReportSchema);
