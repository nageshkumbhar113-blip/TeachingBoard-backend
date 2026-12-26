const { mongoose } = require('../config/db');
const crypto       = require('crypto');

function _pinHash(pin, secret) {
  if (!secret) throw new Error('JWT_SECRET is required for PIN hashing');
  return crypto
    .createHmac('sha256', secret)
    .update(String(pin || ''))
    .digest('hex');
}

const userSchema = new mongoose.Schema(
  {
    user_id:          { type: String, required: true, unique: true, index: true, trim: true },
    name:             { type: String, required: true, trim: true, index: true },
    role:             { type: String, enum: ['admin', 'student', 'teacher', 'parent'], required: true },
    pin_hash:         { type: String, default: null },
    // Help bot "forgot PIN": one-time ticket (hash) after the phone was confirmed, valid 10 minutes.
    pin_reset_hash:    { type: String, default: null, select: false },
    pin_reset_expires: { type: Date, default: null },

    // Student-specific
    // default omitted so sparse index skips non-student users (default:null causes 11000 with multiple null values)
    student_code:     { type: String, unique: true, sparse: true, trim: true, index: true },
    mobile:           { type: String, default: '', trim: true },
    status:           { type: String, enum: ['pending', 'active', 'blocked'], default: 'active', index: true },
    assigned_batches: { type: [String], default: [] },
    expiry_date:      { type: Date, default: null, index: true },
    // Tracks which expiry_date the D-8 reminder cron already notified for —
    // prevents renotifying daily across the whole 8-day window, while still
    // firing again if the student renews and gets a new expiry_date.
    expiry_notified_for: { type: Date, default: null },
    approved_at:      { type: Date, default: null },
    approved_by:      { type: String, default: '' },
    request_source:   { type: String, enum: ['admin', 'self', 'teacher', 'demo'], default: 'admin' },
    // a teacher who registered from a Facebook / Instagram ad (Admin › Sync › Ads): that ad's id
    signup_ad:        { type: String, default: '', trim: true },
    last_login_at:    { type: Date, default: null },
    // 'YYYY-MM-DD' (IST) the student app last opened (/auth/me) — the teacher push skips a student who opened today
    last_seen_day:    { type: String, default: '' },
    school_name:      { type: String, default: '', trim: true },
    device_id:        { type: String, default: null },
    device_bound_at:  { type: Date, default: null },
    shared_device:    { type: Boolean, default: false },
    // "📱 हे app नवीन phone वर" from the old phone (help bot): when it happened (limit per 30 days),
    // and logins made before the last move stop working (middleware/auth.js).
    device_moves:       { type: [Date], default: undefined },
    tokens_valid_after: { type: Date, default: null },
    moved_from_device:  { type: String, default: null },   // that old phone can no longer log in to this account
    // Free-tier student: self-registered and has not paid yet — may open only
    // free chapters (utils/contentAccess.js). Cleared when a payment activates
    // them. Existing students default to false, i.e. nothing changes for them.
    free_tier:        { type: Boolean, default: false },
    // 📨 Telegram funnel (owner 2026-12-09, utils/tgLink.js): the signed Telegram id from the Play link, the end of free
    // days given on top (a referred friend's 3rd day, the Telegram rewards) and the extra free महा-Tests earned (every 5 friends)
    tg_id:            { type: String, default: '' },
    free_extra_until: { type: Date, default: null },
    maha_free_n:      { type: Number, default: 0 },
    // 🎁 the free days are over (4थी / 7वी): the Digital Teacher's first-payment offer — utils/freeEndOffer.js
    free_end_offer:   { at: { type: Date, default: null }, percent: { type: Number, default: 0 }, ends: { type: Date, default: null } },
    // 📦 a free child's test numbers from the phone (day packet, owner 2026-12-05): n tests, best/of, last, ls lessons,
    // d days, avg %. The tests themselves stay on the phone until the family pays.
    free_stats:       { type: mongoose.Schema.Types.Mixed, default: undefined },
    // 🗓️ an engine course's Study Plan, made on the phone (day packet sp: [exam, date, made, done, total, perDay, todayDone, expected, actual, streak, bySub])
    dt_plan: { type: mongoose.Schema.Types.Mixed, default: undefined },
    // 🌐 a सेमी course: each subject's language the family chose, by exam ({ '4': { 'गणित': 'en', … } }) — day packet sl
    semi_lang: { type: mongoose.Schema.Types.Mixed, default: undefined },

    // Teacher-specific
    teacher_code:       { type: String, unique: true, sparse: true, trim: true, index: true },
    assigned_students:  { type: [String], default: [] }, // array of student_codes
    fee_upi_id:         { type: String, default: '', trim: true },
    fee_upi_name:       { type: String, default: '', trim: true },
    // Bulk student import (Admin › Students › Import): the student discount this teacher's
    // bulk students get by default (admin may change it per import).
    bulk_discount_percent: { type: Number, default: 0, min: 0, max: 100 },
    // Paper Builder unlimited for these batches until the date (set by a bulk import, ends on
    // its own — after `until` the normal paper quota applies again). Never touches validity.
    paper_unlimited: {
      type: [{ _id: false, batch: { type: String, required: true, trim: true }, until: { type: Date, required: true } }],
      default: [],
    },
    // "नियम आणि धोरण" (utils/teacherRules.js): required after a bulk import; paper saving waits
    // until the current version is accepted on nkseduorbit.in/teacher-rules.
    rules_required:         { type: Boolean, default: false },
    rules_version_accepted: { type: String, default: '' },
    rules_accepted_at:      { type: Date, default: null },
    rules_accepted_ip:      { type: String, default: '' },
    // Admin-set last valid day for a teacher account (null = no limit). Kept separate from
    // expiry_date, which is derived from the teacher's students and is informational only.
    validity_until:     { type: Date, default: null },
    // Set when a teacher registers themselves (status starts 'pending' until an admin approves).
    institute_name:     { type: String, default: '', trim: true },
    // Board-style (exam look-alike) papers are off for teachers unless an admin allows them.
    board_papers_allowed: { type: Boolean, default: false },
    // Partner programme (YouTube teacher / school teacher earning a commission on linked students' payments).
    // 'shop' = a guide / book shop created by the admin (shares the free test, earns on payments).
    partner_type:       { type: String, enum: ['', 'school', 'youtube', 'shop'], default: '' },
    commission_enabled: { type: Boolean, default: false },
    commission_mode:    { type: String, enum: ['flat', 'percent'], default: 'flat' },
    commission_value:   { type: Number, default: 0, min: 0 },   // rupees (flat) or percent
    commission_first_payment_only: { type: Boolean, default: true },
    // Percent on later payments of the same student when first_payment_only is on (0 = nothing).
    commission_renewal_value: { type: Number, default: 0, min: 0, max: 100 },
    shop_area:          { type: String, default: '', trim: true },   // shop: village / area
    // Student / parent chose not to show the name on महा-Test toppers banner and rank board.
    hide_in_toppers:    { type: Boolean, default: false },
    // 🎯 teacher demo from an ad (utils/teacherDemo.js). Student: the "school demo विद्यार्थी" of that teacher —
    // demo_until (48 h), demo_admin_until (the admin switched it on), demo_why ('demo' | 'admin' | '10').
    demo_of_teacher:  { type: String, default: '', index: true },
    demo_until:       { type: Date, default: null },
    demo_admin_until: { type: Date, default: null },
    demo_why:         { type: String, default: '' },
    // Teacher: the booking, its course and the bot's lead (CRM "Teacher (Ad)")
    demo_booked_at:   { type: Date, default: null },
    demo_course:      { type: String, default: '' },
    demo_gid:         { type: String, default: '' },
    toppers_consent_at: { type: Date, default: null },   // parent's one-time tick at महा-Test registration
    payout_upi_id:      { type: String, default: '', trim: true },
    payout_name:        { type: String, default: '', trim: true },
    pan:                { type: String, default: '', trim: true },
    // Student side: the teacher/partner code the student registered with (set once).
    referred_by_teacher: { type: String, default: '', trim: true },
    // Student side: the friend (student code) who shared the app with this student (set once).
    referred_by_student: { type: String, default: '', trim: true },
    // Student side: a free visitor (GuestLead gid) shared the link before having an account;
    // becomes referred_by_student when that visitor gets their student code.
    referred_by_gid: { type: String, default: '', trim: true },
    // Student side: set when a YouTube Teacher Partner approves this student's
    // subscriber claim (SubscriberClaim) — gates the student-discount in
    // paymentController's resolvePaidBatch(). Kept separate from
    // referred_by_teacher (a different, commission-only referral system).
    youtube_sub_verified_for_partner: { type: mongoose.Schema.Types.ObjectId, ref: 'YoutubeTeacherPartner', default: null },
    youtube_sub_verified_at:          { type: Date, default: null },
    // YouTube partner registration details, and the IP the terms were accepted from.
    channel_name: { type: String, default: '', trim: true },
    channel_url:  { type: String, default: '', trim: true },
    // self-registered teacher: how our team should reach them to verify (WhatsApp / a call)
    contact_pref: { type: String, enum: ['whatsapp', 'call', ''], default: '' },
    terms_ip:     { type: String, default: '', trim: true },
    terms_accepted_at:  { type: Date, default: null },
    terms_version:      { type: String, default: '' },
    // Paper Builder quota overrides (admin-set): batch name, or '*' for all batches.
    paper_quota_overrides: {
      type: [{
        _id: false,
        batch: { type: String, required: true, trim: true },
        mode: { type: String, enum: ['unlimited', 'custom'], required: true },
        free_papers: { type: Number, min: 0 },
        unlock_paid_students: { type: Number, min: 1 },
      }],
      default: [],
    },

    // Parent-specific
    parent_code:  { type: String, unique: true, sparse: true, trim: true, index: true },
    children:     { type: [String], default: [] }, // array of student_codes

    // the student uses the installed app (noted by GET /auth/me from the app's WebView, since 2026-11-22)
    app_first_at: { type: Date, default: null },
    app_last_day: { type: String, default: '' },

    // Shared: FCM device token for push notifications
    device_token: { type: String, default: null, trim: true },
    // Student-specific: the phone a parent uses when logged into the Parent
    // view with the CHILD's own code+PIN (no separate Parent account). Kept
    // apart from device_token so the parent's phone never replaces the
    // child's — see utils/parentTokens.js.
    parent_device_token: { type: String, default: null, trim: true },

    // Student-specific: dedupe for the "haven't studied in N days" reminder
    // job (jobs/notificationScheduler.js) — without this it would re-fire
    // every single day once a student goes quiet, instead of once per gap.
    last_inactivity_reminder_at: { type: Date, default: null },
    study_nudge_date: { type: String, default: '' },     // IST day of the last 7 pm study notification
    comeback_at:      { type: Date, default: null },     // the last "come back" push (after 14 quiet days)
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
    versionKey: false,
  }
);

// Admin student/teacher lists filter by role then sort by created_at —
// compound index covers both the filter and the sort in one pass.
userSchema.index({ role: 1, created_at: -1 });
userSchema.index({ role: 1, assigned_batches: 1 });   // a class's students (class push, practice-paper reminder, teacher videos) (index audit 2026-11-27)
userSchema.index({ role: 1, mobile: 1 });   // by mobile: teacher login / demo, bot, import matching (Admin audit 2026-11-27)

userSchema.statics.hashPin = function(pin) {
  const secret = process.env.JWT_SECRET || process.env.AUTH_SECRET;
  return _pinHash(pin, secret);
};

userSchema.methods.verifyPin = function(pin) {
  if (!this.pin_hash) return false;
  const secret = process.env.JWT_SECRET || process.env.AUTH_SECRET;
  const computed = _pinHash(pin, secret);
  return crypto.timingSafeEqual(Buffer.from(this.pin_hash), Buffer.from(computed));
};

module.exports = mongoose.models.User || mongoose.model('User', userSchema);
