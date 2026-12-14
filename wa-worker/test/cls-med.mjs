// the course choice like the app's (owner 2026-12-15): medium first, then that medium's courses; a "लवकरच" exam named
import { createRequire } from 'module';
const W = createRequire(import.meta.url)('../src/waFlow.js');
let bad = 0; const ok = (c, n, g) => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${c ? '' : '  ' + String(g).slice(0, 300)}`); if (!c) bad++; };
const now = new Date('2026-12-22T07:00:00Z');
const courses = ['4थी शिष्यवृत्ती परीक्षा (मराठी माध्यम)', '4थी शिष्यवृत्ती परीक्षा (सेमी इंग्रजी माध्यम)', '4th Scholarship Exam (English Medium)', '7वी शिष्यवृत्ती परीक्षा (मराठी माध्यम)', '7th Scholarship Exam (English Medium)', 'AISSEE सैनिक स्कूल प्रवेश परीक्षा (6वी प्रवेश, मराठी माध्यम)', 'AISSEE Sainik School Entrance Exam (Class 6 entry, English Medium)'];
const lead = W.createLead({ gid: 'DDDD111111', name: '', cls: '', courses }, now);
let out = W.welcome ? W.welcome(lead, 'hi', now) : W.inbound(lead, 'hi', now);
const wa = o => o.filter(x => x.to === 'wa');
let m = wa(out).pop();
ok(m && /माध्यम/.test(m.text) && (m.buttons || []).some(b => b.id === 'med:en'), 'first: the medium buttons', JSON.stringify(m));
out = W.inbound(lead, 'med:en', now); m = wa(out).pop();
const ids = (m?.buttons || []).map(b => b.id), labels = (m?.buttons || []).map(b => b.label).join(' | ');
ok(lead.med === 'en' && ids.length === 3 && /लवकरच/.test(m.text), 'English: only the 3 English courses + the लवकरच line', labels + ' / ' + m?.text);
out = W.inbound(lead, 'navodaya', now); m = wa(out).pop();
ok(/लवकरच येत आहे/.test(m?.text || '') && out.some(x => x.to === 'crm' || /मागणी/.test(x.text || '')), 'Navodaya: "लवकरच" + the demand noted', JSON.stringify(out).slice(0, 300));
out = W.inbound(lead, ids[2], now);
ok(lead.cls === courses[6] && out.some(x => x.to === 'do' && x.action === 'batch'), 'picked AISSEE English → the class is set', lead.cls);
process.exit(bad ? 1 : 0);
