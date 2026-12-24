// the course tree (owner 2026-12-24): 🏫 शाळा (1ली–12वी) | 🏆 स्पर्धा व प्रवेश परीक्षा → exam / class → (part) → medium
// (only when a course has more than one) → the course. Every live course reachable, never more than 10 buttons,
// English medium in English, TET / MHT-CET grown-up words, a video link opens its course at once.
import { createRequire } from 'module';
const W = createRequire(import.meta.url)('../src/waFlow.js');
let bad = 0; const ok = (c, n, g) => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${c ? '' : '  ' + String(g).slice(0, 300)}`); if (!c) bad++; };
const now = new Date('2026-12-22T07:00:00Z');
// the 21 live courses (Admin, 2026-12-24), in the server's order
const courses = ['10th - Semi English', '10th class  English medium', '4th Scholarship Exam (English Medium)', '4थी शिष्यवृत्ती परीक्षा (मराठी माध्यम)', '4थी शिष्यवृत्ती परीक्षा (सेमी इंग्रजी माध्यम)', '7th Scholarship Exam (English Medium)', '7वी शिष्यवृत्ती परीक्षा (मराठी माध्यम)', '7वी शिष्यवृत्ती परीक्षा (सेमी इंग्रजी माध्यम)', '8th NMMS EXAM 26-27 BATCH', '9TH CLASS Semi English', '9th - English Medium', 'AISSEE Sainik School Entrance Exam (Class 6 entry, English Medium)', 'AISSEE सैनिक स्कूल प्रवेश परीक्षा (6वी प्रवेश, मराठी माध्यम)', 'MAHATET Paper 1 (Classes 1–5, English Medium)', 'MAHATET Paper 2 Maths-Science (Classes 6–8, English Medium)', 'MAHATET Paper 2 Social Science (Classes 6–8, English Medium)', 'MAHATET पेपर 1 (1ली–5वी, मराठी माध्यम)', 'MAHATET पेपर 2 गणित-विज्ञान (6वी–8वी, मराठी माध्यम)', 'MAHATET पेपर 2 सामाजिक शास्त्रे (6वी–8वी, मराठी माध्यम)', 'MHT-CET PCB (Physics, Chemistry, Biology — English Medium)', 'MHT-CET PCM (Physics, Chemistry, Maths — English Medium)'];
const wa = o => o.filter(x => x.to === 'wa');
const texts = o => wa(o).map(x => x.text).join(' | ');
const fresh = g => { const l = W.createLead({ gid: g, name: '', cls: '', courses }, now); return [l, wa(W.welcome(l, 'hi', now)).pop()]; };

let [lead, m] = fresh('DDDD111111');
ok(m.buttons.map(b => b.id).join() === 'top:school,top:comp,teacher' && !/पाल्याची/.test(m.text), 'first: 🏫 शाळा | 🏆 स्पर्धा | 👩‍🏫 शिक्षक', JSON.stringify(m.buttons));
m = wa(W.inbound(lead, 'top:comp', now)).pop();
ok(m.buttons.map(b => b.id).join() === 'fam:cet,fam:tet,soon:comp,up:', 'स्पर्धा / प्रवेश: CET, TET, लवकरच, मागे', JSON.stringify(m.buttons.map(b => b.label)));
W.inbound(lead, 'up:', now);
m = wa(W.inbound(lead, 'top:school', now)).pop();
ok(m.buttons.map(b => b.id).join() === 'sec:reg,sec:scomp,up:' && /शालेय स्पर्धा/.test(m.text), 'शाळा: 📗 Regular batch | 🎓 शालेय स्पर्धा परीक्षा', JSON.stringify(m.buttons) + m.text);
m = wa(W.inbound(lead, 'sec:scomp', now)).pop();
ok(m.buttons.map(b => b.id).join() === 'fam:sch4,fam:sch7,fam:nmms,fam:sainik,soon:scomp,up:', 'शालेय स्पर्धा: 4थी, 7वी, NMMS, सैनिक, लवकरच, मागे', JSON.stringify(m.buttons.map(b => b.label)));
m = wa(W.inbound(lead, 'fam:sch4', now)).pop();
ok(m.buttons.length === 4 && /मराठी माध्यम/.test(m.buttons[0].label + m.buttons[1].label + m.buttons[2].label) && /माध्यम/.test(m.text), '4थी: the 3 mediums + मागे, "कोणतं माध्यम?"', JSON.stringify(m.buttons) + m.text);
let out = W.inbound(lead, m.buttons.find(b => /^मराठी/.test(b.label)).id, now);
ok(lead.cls === courses[3] && /mh-scholarship-4/.test(texts(out)), '4थी मराठी → set, info page', lead.cls);

[lead] = fresh('DDDD222222'); W.inbound(lead, 'top:school', now); W.inbound(lead, 'sec:scomp', now);
out = W.inbound(lead, 'fam:nmms', now);
ok(lead.cls === courses[8], 'NMMS (one course): set at once, no medium asked', lead.cls);

[lead] = fresh('DDDD333333'); W.inbound(lead, 'top:comp', now);
m = wa(W.inbound(lead, 'fam:cet', now)).pop();
ok(m.buttons.map(b => b.label).join() === 'PCM (गणित),PCB (Biology),⬅ मागे', 'CET: PCM / PCB (no medium: English only)', JSON.stringify(m.buttons));
out = W.inbound(lead, m.buttons[0].id, now);
ok(lead.cls === courses[20] && /no login/.test(texts(out)) && !/पाल्या|your child/.test(texts(out)), 'PCM → English messages, no "child"', texts(out));

[lead] = fresh('DDDD444444'); W.inbound(lead, 'top:comp', now);
m = wa(W.inbound(lead, 'fam:tet', now)).pop();
ok(m.buttons.map(b => b.id).join() === 'part:p1,part:ms,part:ss,up:', 'TET: the 3 papers', JSON.stringify(m.buttons));
m = wa(W.inbound(lead, 'part:ss', now)).pop();
ok(m.buttons.length === 3 && /माध्यम/.test(m.text), 'TET सामाजिक: मराठी / English + मागे', JSON.stringify(m.buttons));
out = W.inbound(lead, m.buttons.find(b => /मराठी/.test(b.label)).id, now);
ok(lead.cls === courses[18] && /मित्रांना/.test(texts(out)) && !/पाल्याला/.test(texts(out)), 'TET सामाजिक मराठी → set, "तुम्ही" words', texts(out));

[lead] = fresh('DDDD555555');
W.inbound(lead, 'top:school', now);
m = wa(W.inbound(lead, 'sec:reg', now)).pop();
ok(m.buttons.map(b => b.id).join() === 'fam:c6,fam:c7,fam:c8,fam:c9,fam:c10,soon:reg,up:', 'Regular: 6वी–10वी, लवकरच, मागे', JSON.stringify(m.buttons.map(b => b.label)));
let o7 = W.inbound(lead, 'fam:c7', now);
ok(/7वी चा Regular batch लवकरच/.test(texts(o7)) && !lead.cls && JSON.stringify(o7).includes('मागणी'), '7वी Regular (no course yet) → लवकरच + demand, classes again', texts(o7));
m = wa(W.inbound(lead, 'fam:c10', now)).pop();
ok(m.buttons.length === 3 && /माध्यम/.test(m.text), '10वी: सेमी / English + मागे', JSON.stringify(m.buttons));
W.inbound(lead, 'up:', now); W.inbound(lead, 'up:', now);
m = wa(W.inbound(lead, 'up:', now)).pop();
ok(m.buttons.map(b => b.id).join() === 'top:school,top:comp', '⬅ मागे → the first two again', JSON.stringify(m.buttons));
out = W.inbound(lead, 'soon:comp', now);
ok(out.some(x => x.to === 'crm' || /मागणी/.test(x.text || '')) && /लवकरच/.test(texts(out)), 'लवकरच → demand noted', JSON.stringify(out).slice(0, 200));

[lead] = fresh('DDDD666666');
m = wa(W.inbound(lead, 'TET', now)).pop();
ok(m.buttons.some(b => b.id === 'part:ss'), 'typed "TET" → the papers at once', JSON.stringify(m.buttons));
[lead] = fresh('DDDD777777'); out = W.inbound(lead, 'nmms', now);
ok(lead.cls === courses[8], 'typed "nmms" → NMMS at once', lead.cls);

// every course can be reached by buttons, never more than 10 buttons
const reached = new Set(); let maxB = 0;
function walk(l, id, depth) {
  const o = W.inbound(l, id, now), b = (wa(o).pop() || {}).buttons || []; maxB = Math.max(maxB, b.length);
  if (l.cls) { reached.add(l.cls); return; }
  if (depth > 5) return;
  for (const x of b) if (/^(top|sec|fam|part|cls):/.test(x.id)) walk(JSON.parse(JSON.stringify(l)), x.id, depth + 1);
}
[lead, m] = fresh('EEEE111111'); for (const b of m.buttons.filter(b => /^top:/.test(b.id))) walk(JSON.parse(JSON.stringify(lead)), b.id, 0);
ok(courses.every(c => reached.has(c)), `all ${courses.length} courses reachable by buttons`, courses.filter(c => !reached.has(c)).join(', '));
ok(maxB <= 10, 'never more than 10 buttons', maxB);

// a video / Reel link → its course at once
for (const [msg, i] of [['Free test - 4th Scholarship (YT sch4-mr-03-1)', 3], ['Free test - MHT CET PCB (IG mhtpcb-en-02-1)', 19], ['Free test - 7th (YT sch7-semi-01-1)', 7], ['Free test - Maha TET Paper 2 (IG tet2ss-en-04-1)', 15]]) {
  const l = W.createLead({ gid: 'VVVV' + String(i).padStart(6, '0'), name: '', cls: '', courses }, now); W.welcome(l, msg, now);
  ok(l.cls === courses[i], `video link → ${courses[i]}`, l.cls);
}
console.log(bad ? `${bad} FAILED` : 'CLS-MED ALL PASS');
process.exit(bad ? 1 : 0);
