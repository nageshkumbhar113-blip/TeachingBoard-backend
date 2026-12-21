const { mongoose } = require('../config/db');

/**
 * EngineVideo — 🎬 NKs's own YouTube video of one lesson test (owner 2026-12-21). The owner's PC makes one
 * private YouTube live per lesson Test 1–4 (tools/yt-live); when it has gone public, the tool sends it here.
 * In the app it is the DEFAULT video of that test; a student whose own teacher put a video on the same test
 * sees the teacher's video instead (TeacherVideo.engine_no). Test 1–4 are the same questions for every
 * student of a medium, so the key carries the language the test was made in.
 *   key = exam|lang|subject|lesson|no     e.g. "4|mr|गणित|संख्याज्ञान 1 — …|1"
 */
const engineVideoSchema = new mongoose.Schema(
  {
    key:       { type: String, required: true, unique: true, trim: true },
    exam:      { type: String, required: true, index: true },
    lang:      { type: String, required: true, index: true },
    subject:   { type: String, default: '', trim: true },
    lesson:    { type: String, default: '', trim: true },
    no:        { type: Number, min: 1, max: 4 },
    course:    { type: String, default: '', trim: true },   // the engine course key (sch4-mr …), for the Admin list
    title:     { type: String, default: '', trim: true, maxlength: 140 },
    video_id:  { type: String, required: true, trim: true },
    public_at: { type: Date, default: null },                // shown in the app from this time (the video's public time)
    hidden:    { type: Boolean, default: false },            // Admin can take one out of the app
  },
  { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, versionKey: false }
);

engineVideoSchema.index({ exam: 1, lang: 1, public_at: 1 });

module.exports = mongoose.models.EngineVideo || mongoose.model('EngineVideo', engineVideoSchema);
