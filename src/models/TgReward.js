// 🎁 a reward the Telegram worker earned for someone (a friend joined the app / bought a Test Series, every 5 friends, the
// month's number 1). One row per reward id, so the worker can send the same reward again safely (idempotent).
const mongoose = require('mongoose');
const tgRewardSchema = new mongoose.Schema({
  rid:          { type: String, required: true, unique: true },   // e.g. join_123456 / paid_123456 / maha5_987_2 / top_202612
  student_code: { type: String, required: true, index: true },
  kind:         { type: String, enum: ['days', 'maha'], required: true },
  days:         { type: Number, default: 0 },
  why:          { type: String, default: '' },                     // join | paid | five | top
  friend_code:  { type: String, default: '' },
  until:        { type: Date, default: null },                     // the new end after this reward (days)
}, { timestamps: { createdAt: 'created_at', updatedAt: false } });
module.exports = mongoose.model('TgReward', tgRewardSchema);
