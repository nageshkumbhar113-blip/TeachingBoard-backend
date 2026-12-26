// 📣 the "all courses" ads (Admin › Ads "🧪 सगळे MHT-CET", MAHATET, शालेय): no single class in the link, so the ad's name
// starts with the group's slug. name = how the ready first WhatsApp message names it — the bot (wa-worker/src/waFlow.js
// AD_GROUPS) finds the same name and asks only those exams. (owner 2026-12-26)
const GROUPS = {
  mhtcet: { key: 'cet', name: 'MHT-CET', adult: true },
  mahatet: { key: 'tet', name: 'MAHATET', adult: true },
  school: { key: 'school', name: '4थी · 7वी शिष्यवृत्ती · सैनिक स्कूल' },
};
const byAdName = n => { const m = String(n || '').toLowerCase().match(/^([a-z]+)-/); return (m && Object.hasOwn(GROUPS, m[1]) && GROUPS[m[1]]) || null; };
const byName = n => Object.values(GROUPS).find(g => g.name === String(n || '').trim()) || null;
// "नमस्कार 🙏 मला MHT-CET ची free test…" → the group
const byText = t => { const m = String(t || '').trim().match(/^नमस्कार 🙏 मला (.+) ची free test आणि माहिती हवी आहे/); return m ? byName(m[1]) : null; };
module.exports = { GROUPS, byAdName, byName, byText };
