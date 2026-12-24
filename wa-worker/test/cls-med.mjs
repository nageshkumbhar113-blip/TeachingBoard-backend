// the course choice (owner 2026-12-15 / 12-24): medium first, then the group of courses (WhatsApp shows at most 10
// buttons; the courses are more), then that group's courses; a "लवकरच" exam named → noted; English medium in English;
// TET / MHT-CET (grown-ups) never "पाल्याला forward"
import { createRequire } from 'module';
const W = createRequire(import.meta.url)('../src/waFlow.js');
let bad = 0; const ok = (c, n, g) => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${c ? '' : '  ' + String(g).slice(0, 300)}`); if (!c) bad++; };
const now = new Date('2026-12-22T07:00:00Z');
// the 21 live courses (Admin, 2026-12-24), in the server's order
const courses = ['10th - Semi English', '10th class  English medium', '4th Scholarship Exam (English Medium)', '4थी शिष्यवृत्ती परीक्षा (मराठी माध्यम)', '4थी शिष्यवृत्ती परीक्षा (सेमी इंग्रजी माध्यम)', '7th Scholarship Exam (English Medium)', '7वी शिष्यवृत्ती परीक्षा (मराठी माध्यम)', '7वी शिष्यवृत्ती परीक्षा (सेमी इंग्रजी माध्यम)', '8th NMMS EXAM 26-27 BATCH', '9TH CLASS Semi English', '9th - English Medium', 'AISSEE Sainik School Entrance Exam (Class 6 entry, English Medium)', 'AISSEE सैनिक स्कूल प्रवेश परीक्षा (6वी प्रवेश, मराठी माध्यम)', 'MAHATET Paper 1 (Classes 1–5, English Medium)', 'MAHATET Paper 2 Maths-Science (Classes 6–8, English Medium)', 'MAHATET Paper 2 Social Science (Classes 6–8, English Medium)', 'MAHATET पेपर 1 (1ली–5वी, मराठी माध्यम)', 'MAHATET पेपर 2 गणित-विज्ञान (6वी–8वी, मराठी माध्यम)', 'MAHATET पेपर 2 सामाजिक शास्त्रे (6वी–8वी, मराठी माध्यम)', 'MHT-CET PCB (Physics, Chemistry, Biology — English Medium)', 'MHT-CET PCM (Physics, Chemistry, Maths — English Medium)'];
const wa = o => o.filter(x => x.to === 'wa');
const texts = o => wa(o).map(x => x.text).join(' | ');

let lead = W.createLead({ gid: 'DDDD111111', name: '', cls: '', courses }, now);
let m = wa(W.welcome(lead, 'hi', now)).pop();
ok(m && /माध्यम/.test(m.text) && (m.buttons || []).some(b => b.id === 'med:en') && !/पाल्याची/.test(m.text), 'first: the medium buttons (no "पाल्याची")', JSON.stringify(m));
m = wa(W.inbound(lead, 'med:en', now)).pop();
let labels = (m?.buttons || []).map(b => b.label).join(' | ');
ok(lead.med === 'en' && (m.buttons || []).every(b => /^grp:/.test(b.id)) && m.buttons.length === 4 && /Which Test Series/.test(m.text), 'English: 4 groups, in English', labels + ' / ' + m?.text);
m = wa(W.inbound(lead, 'navodaya', now)).pop();
ok(/लवकरच येत आहे/.test(m?.text || ''), 'Navodaya: "लवकरच"', m?.text);
m = wa(W.inbound(lead, 'grp:sainik', now)).pop();
ok((m.buttons || []).some(b => b.label === 'AISSEE Sainik School Entrance (Class 6 entry, English Medium)') && m.buttons.some(b => b.id === 'grp:'), 'Sainik group: the clean AISSEE name + ⬅ back', JSON.stringify(m.buttons));
m = wa(W.inbound(lead, 'grp:', now)).pop();
ok((m.buttons || []).every(b => /^grp:/.test(b.id)), '⬅ back → the groups again', JSON.stringify(m.buttons));
W.inbound(lead, 'grp:cet', now);
let out = W.inbound(lead, 'cls:20', now);
ok(lead.cls === courses[20] && !/पाल्या|forward it to your child/i.test(texts(out)) && /no login/.test(texts(out)), 'MHT-CET PCM: set, English, no "child"', texts(out));

// every course can be reached: medium → group → course
for (const med of ['mr', 'en']) {
  const l = W.createLead({ gid: 'EEEE1111' + med, name: '', cls: '', courses }, now); W.welcome(l, 'hi', now); W.inbound(l, 'med:' + med, now);
  const seen = new Set();
  for (const g of wa(W.inbound(l, 'grp:', now)).pop().buttons) { const bs = wa(W.inbound(l, g.id, now)).pop().buttons; ok(bs.length <= 10, `${med} ${g.label}: ≤ 10 buttons`, bs.length); bs.filter(b => /^cls:/.test(b.id)).forEach(b => seen.add(b.id)); }
  const want = courses.map((c, i) => ({ c, i })).filter(x => (/english\s*medium|\(english/i.test(x.c) ? 'en' : 'mr') === med).map(x => 'cls:' + x.i);
  ok(want.every(id => seen.has(id)), `${med}: all ${want.length} courses reachable`, want.filter(id => !seen.has(id)).map(id => courses[+id.slice(4)]).join(', '));
}
// TET Marathi: grown-up words
lead = W.createLead({ gid: 'FFFF111111', name: '', cls: '', courses }, now); W.welcome(lead, 'hi', now); W.inbound(lead, 'med:mr', now);
m = wa(W.inbound(lead, 'TET', now)).pop();
ok((m.buttons || []).some(b => /सामाजिक/.test(b.label)), 'typed "TET" → the TET group, सामाजिक शास्त्रे is there', JSON.stringify(m.buttons));
out = W.inbound(lead, 'cls:18', now);
ok(/याच phone वर उघडा \(किंवा मित्रांना/.test(texts(out)) && !/पाल्याला/.test(texts(out)), 'TET मराठी: "तुम्ही" words, no "पाल्याला"', texts(out));
console.log(bad ? `${bad} FAILED` : 'CLS-MED ALL PASS');
process.exit(bad ? 1 : 0);
