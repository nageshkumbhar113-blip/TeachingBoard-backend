// the course tree (owner 2026-12-24, 4 parts): 🏫 शालेय शिक्षण | 🏛️ सरकारी स्पर्धा परीक्षा | 🎯 प्रवेश परीक्षा | 👩‍🏫 शिक्षक / Tutor.
// Every live course reachable, "🔜" courses note the demand, never more than 10 buttons, medium only when needed,
// English medium in English, grown-up words for TET / CET, the course menu after the demo link, a video link → its course.
import { createRequire } from 'module';
const W = createRequire(import.meta.url)('../src/waFlow.js');
let bad = 0; const ok = (c, n, g) => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${c ? '' : '  ' + String(g).slice(0, 300)}`); if (!c) bad++; };
const now = new Date('2026-12-22T07:00:00Z');
// the 21 live courses (Admin, 2026-12-24), in the server's order
const courses = ['10th - Semi English', '10th class  English medium', '4th Scholarship Exam (English Medium)', '4थी शिष्यवृत्ती परीक्षा (मराठी माध्यम)', '4थी शिष्यवृत्ती परीक्षा (सेमी इंग्रजी माध्यम)', '7th Scholarship Exam (English Medium)', '7वी शिष्यवृत्ती परीक्षा (मराठी माध्यम)', '7वी शिष्यवृत्ती परीक्षा (सेमी इंग्रजी माध्यम)', '8th NMMS EXAM 26-27 BATCH', '9TH CLASS Semi English', '9th - English Medium', 'AISSEE Sainik School Entrance Exam (Class 6 entry, English Medium)', 'AISSEE सैनिक स्कूल प्रवेश परीक्षा (6वी प्रवेश, मराठी माध्यम)', 'MAHATET Paper 1 (Classes 1–5, English Medium)', 'MAHATET Paper 2 Maths-Science (Classes 6–8, English Medium)', 'MAHATET Paper 2 Social Science (Classes 6–8, English Medium)', 'MAHATET पेपर 1 (1ली–5वी, मराठी माध्यम)', 'MAHATET पेपर 2 गणित-विज्ञान (6वी–8वी, मराठी माध्यम)', 'MAHATET पेपर 2 सामाजिक शास्त्रे (6वी–8वी, मराठी माध्यम)', 'MHT-CET PCB (Physics, Chemistry, Biology — English Medium)', 'MHT-CET PCM (Physics, Chemistry, Maths — English Medium)'];
const wa = o => o.filter(x => x.to === 'wa');
const texts = o => wa(o).map(x => x.text).join(' | ');
const ids = m => (m.buttons || []).map(b => b.id).join();
const fresh = g => { const l = W.createLead({ gid: g, name: '', cls: '', courses }, now); return [l, wa(W.welcome(l, 'hi', now)).pop()]; };
const tap = (l, id) => wa(W.inbound(l, id, now)).pop();

let [lead, m] = fresh('DDDD111111');
ok(ids(m) === 'nav:school,nav:gov,nav:ent,teacher,nav:job', 'first: 4 parts (शालेय | सरकारी | प्रवेश | शिक्षक)', JSON.stringify(m.buttons));
m = tap(lead, 'nav:school');
ok(ids(m) === 'nav:reg,nav:scomp,up:', 'शालेय: नियमित | शालेय स्पर्धा | मागे', JSON.stringify(m.buttons));
m = tap(lead, 'nav:reg');
ok(ids(m) === 'nav:c4,nav:c5,nav:c6,nav:c7,nav:c8,nav:c9,nav:c10,nav:c11,nav:c12,up:' && m.buttons.filter(b => /^🔜/.test(b.label)).length === 7, 'नियमित: 4थी–12वी (7 🔜, 9वी/10वी ready) + मागे', JSON.stringify(m.buttons.map(b => b.label)));
let out = W.inbound(lead, 'nav:c6', now);
ok(/लवकरच/.test(texts(out)) && JSON.stringify(out).includes('मागणी') && !lead.cls, '6वी (🔜) → लवकरच + demand', texts(out));
m = tap(lead, 'nav:c10');
ok(m.buttons.length === 3 && /माध्यम/.test(m.text), '10वी: सेमी / English + मागे', JSON.stringify(m.buttons));
tap(lead, 'up:'); tap(lead, 'up:');
m = tap(lead, 'nav:scomp');
ok(ids(m) === 'nav:sch4,nav:nav5,nav:sch7,nav:nmms,nav:ais6,nav:ais9,nav:rimc,up:' && /🔜/.test(m.buttons[1].label) && /🔜/.test(m.buttons[5].label), 'शालेय स्पर्धा: 4थी, 🔜 नवोदय, 7वी, NMMS, सैनिक 6वी, 🔜 सैनिक 9वी, 🔜 RIMC', JSON.stringify(m.buttons.map(b => b.label)));
m = tap(lead, 'nav:sch4');
out = W.inbound(lead, m.buttons.find(b => /^मराठी/.test(b.label)).id, now);
ok(lead.cls === courses[3] && /mh-scholarship-4/.test(texts(out)), '4थी मराठी → set, info page', lead.cls);
const menu = wa(out).pop();
ok(ids(menu) === 'info,m:tests,m:notes,m:videos,m:demo,fee,call_me,app,m:ch,m:other', 'then the course menu (10 items, 🔔 रोज एक प्रश्न = the channel)', ids(menu));
ok(texts(W.inbound(lead, 'm:ch', now)).includes('whatsapp.com/channel/0029VbEFtV64Y9luWGmv8B3M'), 'menu 🔔 → the 4थी WhatsApp Channel', '');
ok(/अमर्याद/.test(texts(W.inbound(lead, 'm:tests', now))) && /youtube\.com/.test(texts(W.inbound(lead, 'm:videos', now))) && /Digital Teacher/.test(texts(W.inbound(lead, 'm:notes', now))) && /mh-scholarship-4/.test(texts(W.inbound(lead, 'm:demo', now))), 'menu: tests / videos / notes / demo answer', '');
m = tap(lead, 'm:other');
ok(ids(m) === 'nav:school,nav:gov,nav:ent,teacher,nav:job' && lead.cls === '', 'menu ⬅ दुसरा course → the 4 parts again', ids(m));

[lead] = fresh('DDDD222222'); tap(lead, 'nav:gov');
m = tap(lead, 'nav:teach');
ok(ids(m) === 'nav:tet,nav:ctet,nav:tait,up:' && /🔜/.test(m.buttons[1].label), 'शिक्षक भरती: MAHA TET, 🔜 CTET, 🔜 TAIT', JSON.stringify(m.buttons.map(b => b.label)));
m = tap(lead, 'nav:tet');
ok(ids(m) === 'part:p1,part:ms,part:ss,up:', 'TET: 3 papers', ids(m));
m = tap(lead, 'part:ss');
out = W.inbound(lead, m.buttons.find(b => /मराठी/.test(b.label)).id, now);
ok(lead.cls === courses[18] && /मित्रांना/.test(texts(out)) && !/पाल्याला/.test(texts(out)), 'TET सामाजिक मराठी → set, "तुम्ही" words', texts(out));
[lead] = fresh('DDDD333333'); tap(lead, 'nav:gov'); m = tap(lead, 'nav:mhgov');
out = W.inbound(lead, 'nav:police', now);
ok(/पोलीस भरती लवकरच/.test(texts(out)) && JSON.stringify(out).includes('मागणी'), '🔜 पोलीस भरती → demand', texts(out));

[lead] = fresh('DDDD444444'); tap(lead, 'nav:ent');
m = tap(lead, 'nav:eng');
ok(ids(m) === 'nav:jee,nav:cetpcm,up:', 'Engineering: 🔜 JEE, MHT-CET PCM', JSON.stringify(m.buttons.map(b => b.label)));
out = W.inbound(lead, 'nav:cetpcm', now);
ok(lead.cls === courses[20] && /no login/.test(texts(out)) && /more about this course/.test(texts(out)), 'MHT-CET PCM (one course) → at once, in English, + menu', texts(out));
[lead] = fresh('DDDD555555'); m = tap(lead, 'nav:ent');
ok(ids(m) === 'nav:eng,nav:med,nav:oth,up:', 'प्रवेश: इंजिनिअरिंग, मेडिकल, इतर (सैनिक is a school exam now)', ids(m));
tap(lead, 'up:'); tap(lead, 'nav:school'); tap(lead, 'nav:scomp');
m = tap(lead, 'nav:ais6');
ok(m.buttons.length === 3 && /माध्यम/.test(m.text), 'सैनिक 6वी: मराठी / English', JSON.stringify(m.buttons));

[lead] = fresh('DDDD666666'); m = tap(lead, 'TET');
ok(ids(m) === 'part:p1,part:ms,part:ss,up:', 'typed "TET" → the papers', ids(m));
[lead] = fresh('DDDD777777'); W.inbound(lead, 'nmms', now);
ok(lead.cls === courses[8], 'typed "nmms" → NMMS at once', lead.cls);
[lead] = fresh('DDDD888888'); m = tap(lead, '4थी');
ok(/माध्यम/.test(m.text) && m.buttons.some(b => /सेमी/.test(b.label)), 'typed "4थी" → 4थी शिष्यवृत्ती mediums (no regular 4थी yet)', JSON.stringify(m.buttons));

// 💼 नोकरी (5th part): Calling → the job page; Marketing Executive → #marketing
[lead] = fresh('JOBB111111'); m = tap(lead, 'nav:job');
ok(ids(m) === 'nav:jcall,nav:jmkt,up:', 'नोकरी: Calling | Marketing Executive | मागे', JSON.stringify(m.buttons));
out = W.inbound(lead, 'nav:jcall', now);
ok(texts(out).includes('nkseduorbit.in/job') && !texts(out).includes('#marketing') && /₹5,000/.test(texts(out)) && !lead.cls && !JSON.stringify(out).includes('मागणी'), 'Calling → job page link, no course, no demand', texts(out));
out = W.inbound(lead, 'nav:jmkt', now);
ok(/job#marketing/.test(texts(out)) && /नाव नोंदवा/.test(texts(out)), 'Marketing Executive → job#marketing', texts(out));

// every course reachable by buttons, never more than 10 buttons
const reached = new Set(); let maxB = 0;
function walk(l, id, depth) {
  const o = W.inbound(l, id, now), b = (wa(o).pop() || {}).buttons || []; maxB = Math.max(maxB, b.length);
  if (l.cls) { reached.add(l.cls); return; }
  if (depth > 6 || JSON.stringify(o).includes('मागणी')) return;
  for (const x of b) if (/^(nav|part|cls):/.test(x.id)) walk(JSON.parse(JSON.stringify(l)), x.id, depth + 1);
}
[lead, m] = fresh('EEEE111111'); for (const b of m.buttons.filter(b => /^nav:/.test(b.id))) walk(JSON.parse(JSON.stringify(lead)), b.id, 0);
ok(courses.every(c => reached.has(c)), `all ${courses.length} courses reachable by buttons`, courses.filter(c => !reached.has(c)).join(', '));
ok(maxB <= 10, 'never more than 10 buttons', maxB);

// a video / Reel link → its course at once
for (const [msg, i] of [['Free test - 4th Scholarship (YT sch4-mr-03-1)', 3], ['Free test - MHT CET PCB (IG mhtpcb-en-02-1)', 19], ['Free test - 7th (YT sch7-semi-01-1)', 7], ['Free test - Maha TET Paper 2 (IG tet2ss-en-04-1)', 15], ['Free test - Maha TET Paper 1 (IG tet1-mr-03-1)', 16]]) {
  const l = W.createLead({ gid: 'VVVV' + String(i).padStart(6, '0'), name: '', cls: '', courses }, now); W.welcome(l, msg, now);
  ok(l.cls === courses[i], `video link → ${courses[i]}`, l.cls);
}
console.log(bad ? `${bad} FAILED` : 'CLS-MED ALL PASS');
process.exit(bad ? 1 : 0);
