// Pure rule checks for waFlow.js (no Worker, no network): the website's LINK-with-name and "next test" paths.
import { createRequire } from 'module';
const W = createRequire(import.meta.url)('../src/waFlow.js');
let bad = 0;
const ok = (c, name, got) => { console.log(`${c ? 'PASS' : 'FAIL'} ${name}${c ? '' : '  ' + String(got).slice(0, 300)}`); if (!c) bad++; };
const texts = out => out.filter(x => x.to === 'wa').map(x => x.text);
// 2026-11-25: pay / app go as link buttons (WhatsApp cta_url), not as links in the text
const urls = out => out.filter(x => x.to === 'wa').flatMap(x => (x.buttons || []).filter(b => b.url).map(b => b.url));
const now = new Date('2026-11-10T13:00:00Z');   // a Tuesday, 6:30 pm IST

// 1) the parent typed the child's name on the website: LINK <gid> <name> → the link at once, no question
let lead = W.createLead({ gid: 'AAAA111111', name: '', cls: '8th', freeTotal: 18 }, now);
let out = W.inbound(lead, 'LINK AAAA111111 राहुल', now);
ok(out.some(x => x.to === 'do' && x.action === 'lead'), 'LINK: the number becomes a lead');
ok(out.some(x => x.to === 'do' && x.action === 'name' && x.name === 'राहुल'), 'LINK: the name goes to Render');
let t = texts(out);
ok(t.length === 2 && /forward/.test(t[0]) && /^राहुल, तुझी demo test/.test(t[1]) && /free=1&g=AAAA111111/.test(t[1]), 'LINK: a note, then the child\'s own message to forward', t.join(' | '));
ok(!t.some(x => /नाव काय/.test(x)), 'LINK with a name: the name is not asked again');

// 2) LINK without a name still asks for it, and the answer gives the same two messages
lead = W.createLead({ gid: 'CCCC111111', name: '', cls: '8th', freeTotal: 18 }, now);
t = texts(W.inbound(lead, 'LINK CCCC111111', now));
ok(t.length === 1 && /नाव काय/.test(t[0]), 'LINK without a name: asks the name', t.join(' | '));
t = texts(W.inbound(lead, 'Sai', now));
ok(t.length === 2 && /^Sai, तुझी demo test/.test(t[1]), 'the name answer: the child\'s message to forward', t.join(' | '));

// 3) the website's "next test" button after the first test: TEST <gid> as the first message
lead = W.createLead({ gid: 'BBBB111111', name: 'Sai', cls: '8th', freeTotal: 18 }, now);
W.event(lead, 'test_done', { n: 1, score: 7, total: 10 }, now);
out = W.inbound(lead, 'TEST BBBB111111', now);
t = texts(out);
ok(out.some(x => x.to === 'do' && x.action === 'lead'), 'TEST first contact: the number becomes a lead');
ok(/7\/10/.test(t[0]) && /Test Series/.test(t[0]) && /खालचं बटण दाबा आणि pay करा/.test(t[0]) && out.find(x => x.to === 'wa').buttons[0].url.includes('parent-pay.html?g=BBBB111111'), 'TEST first contact: the result first, with the 💳 Pay button', t[0]);
ok(t.some(x => /app download केल्यावरच/.test(x)) && !t.some(x => /रोज 1 free test WhatsApp वर पाठवू/.test(x)), 'TEST first contact: the app next (not "daily test on WhatsApp?")');
ok(!t.some(x => /आजची demo test \(/.test(x)), 'TEST first contact: no second test the same day');

// 4) one test a day wherever it was taken: a website test today → TEST says "today's is done"
out = W.inbound(lead, 'TEST', now); t = texts(out);
ok(/Demo test झाली/.test(t[0]) && urls(out).some(u => /play.google.com.*referrer=guest%3DBBBB111111/.test(u)) && urls(out).some(u => /parent-pay/.test(u)), 'TEST after the website demo → 📲 App button (with the child) + 💳 Pay button', t.join(' | ') + JSON.stringify(urls(out)));

// 5) the next day TEST gives the next link
const tomorrow = new Date(now.getTime() + 24 * 3600e3);
t = texts(W.inbound(lead, 'TEST', tomorrow));
ok(/Demo test झाली/.test(t[0]) && !/free=1&g=BBBB111111/.test(t[0]), 'the next day: still the app or the course, no second link', t[0]);


// 6) the unlock line: the child's course, total tests, price with the offer, the pay link; three buttons
lead = W.createLead({ gid: 'DDDD111111', name: 'Om', cls: '8th NMMS', freeTotal: 18, totalTests: 284, prices: { monthly: 200, yearly: 1500 } }, now);
W.event(lead, 'sync', { prices: { monthly: 200, yearly: 1500 } }, now);
W.event(lead, 'test_done', { n: 1, score: 8, total: 10 }, now);
out = W.inbound(lead, 'RESULT DDDD111111', now);
let r = out.find(x => x.to === 'wa');
ok(r.text.includes('पूर्ण *8वी NMMS Test Series*') && !r.text.includes('http') && r.text.length < 400, 'result: short — the Test Series, no raw link', r.text);
ok(/Monthly ₹200 → ₹100/.test(r.text) && /50% सूट/.test(r.text), 'unlock line: offer price while the offer runs', r.text);
ok(r.buttons.length === 1 && r.buttons[0].url.includes('parent-pay.html?g=DDDD111111') && /50% सूट — Pay करा/.test(r.buttons[0].label), 'result button: 💳 50% सूट — Pay करा (link button)', JSON.stringify(r.buttons));
const later = new Date(now.getTime() + 30 * 3600e3);
W.inbound(lead, 'hi', later);
out = W.event(lead, 'test_done', { n: 2, score: 9, total: 10 }, later);
r = out.find(x => x.to === 'wa');
ok(r.text.includes('Monthly ₹200 → ₹140') && r.text.includes('30% सूट'), 'the day after: the second step (30 %)', r.text);
ok(r.buttons.some(b => b.id === 'pay'), 'after the offer the Unlock button stays');

// 7) MAHA from the website after the महा-Test: the window opens, the result + rank + unlock come when ready
lead = W.createLead({ gid: 'EEEE111111', name: 'Riya', cls: '8th NMMS', freeTotal: 18, totalTests: 284, prices: { monthly: 200 } }, now);
W.event(lead, 'test_done', { n: 1, score: 5, total: 10 }, now);
const sun = new Date('2026-11-15T05:30:00Z');   // Sunday 11 am IST
out = W.inbound(lead, 'MAHA EEEE111111', sun);
ok(out.some(x => x.to === 'do' && x.action === 'lead') && /महा-Test जमा झाला/.test(texts(out)[0]), 'MAHA: lead + "result will come here"', texts(out)[0]);
out = W.event(lead, 'mt_result', { score: 24, total: 30, rank: 12, of: 340 }, new Date(sun.getTime() + 3600e3));
r = out.find(x => x.to === 'wa');
ok(r && r.text.includes('24/30') && r.text.includes('#12') && r.text.includes('maha-test.html?class=8th%20NMMS') && r.text.includes('🔓'), 'महा-Test result: marks, rank, Top 10 page, unlock', r && r.text);
ok(lead.mtLast && lead.mtLast.rank === 12, 'the महा-Test result is kept for the CRM');

// 8) the evening before the महा-Test: "result on WhatsApp?" (only with an open window), ✅ keeps it open
lead = W.createLead({ gid: 'FFFF111111', name: 'Om', cls: '8th', freeTotal: 18, mtNext: '2026-11-15T04:30:00Z' }, now);   // Sunday 10 am IST
W.event(lead, 'test_done', { n: 1, score: 5, total: 10 }, now);
const sat = new Date('2026-11-14T14:00:00Z');   // Saturday 7:30 pm IST
W.inbound(lead, 'hi', sat);
const due = W.nextDue(lead, sat);
const satAsk = W.tick(lead, new Date('2026-11-14T15:01:00Z'));   // 8:31 pm
const ask = satAsk.find(x => x.to === 'wa' && /महा-Test/.test(x.text));
ok(ask && ask.buttons.some(b => b.id === 'mt_want'), 'Saturday 8:30 pm: "result on WhatsApp?" with ✅', JSON.stringify(satAsk.map(x => x.text || x.what)));
out = W.inbound(lead, 'mt_want', new Date('2026-11-14T15:05:00Z'));
ok(/✅ ठीक आहे! महा-Test नंतर/.test(texts(out)[0]), '✅: "the result will come here after the महा-Test"', texts(out)[0]);
const rem = W.tick(lead, new Date('2026-11-15T04:01:00Z'));   // 9:31 am
ok(rem.some(x => x.to === 'wa' && /महा-Test/.test(x.text)), 'Sunday 9:30: the reminder 30 minutes before', JSON.stringify(rem.map(x => x.text || x.what)));

// 9) the offer reminder 3 h before the end (window open)
lead = W.createLead({ gid: 'GGGG111111', name: 'Om', cls: '8th', freeTotal: 18, prices: { monthly: 200 } }, now);
W.event(lead, 'test_done', { n: 1, score: 5, total: 10 }, now);
W.inbound(lead, 'RESULT GGGG111111', now);
W.inbound(lead, 'hi', new Date(now.getTime() + 18 * 3600e3));
const end = new Date(lead.offerEnd);
out = W.tick(lead, new Date(end.getTime() - 3 * 3600e3 + 60e3));
ok(out.some(x => x.to === 'wa' && /3 तासांत संपेल/.test(x.text)), 'offer: one reminder 3 hours before the end', JSON.stringify(out.map(x => x.text || x.what)));

// 10) two-step offer: 50 % for 24 h, then 30 % for 2 more days (owner 2026-11-16), then the full price
lead = W.createLead({ gid: 'HHHH111111', name: 'Om', cls: '8th NMMS', freeTotal: 18 }, now);
W.event(lead, 'sync', { prices: { monthly: 200 } }, now);
W.event(lead, 'test_done', { n: 1, score: 5, total: 10 }, now);              // Tuesday 6:30 pm → 50 % until Wednesday 6:30 pm
const thu = new Date('2026-11-12T08:00:00Z');                                 // Thursday 1:30 pm
out = W.inbound(lead, 'RESULT HHHH111111', thu);
r = out.find(x => x.to === 'wa');
ok(r.text.includes('Monthly ₹200 → ₹140') && r.text.includes('30% सूट') && /उद्या संध्याकाळी 6:30/.test(r.text), 'after 24 h: 30 % for 2 days (till Friday 6:30 pm)', r.text);
ok(W.offerNow(lead, new Date('2026-11-14T12:00:00Z')) === null, 'after the 2 days: no offer');
const mon = new Date('2026-11-16T08:00:00Z');                                 // Monday
W.inbound(lead, 'hi', mon);
out = W.event(lead, 'test_done', { n: 2, score: 6, total: 10 }, mon);
r = out.find(x => x.to === 'wa');
ok(r && !/सूट/.test(r.text) && r.text.includes('Monthly ₹200') && !r.text.includes('→'), 'after the 2 days: the full price', r && r.text);
// the team's 🎁 offer (3 h) comes first, then nothing
W.event(lead, 'sync', { teamOffer: { pct: 50, end: '2026-11-16T11:00:00Z', by: 'Sunita' } }, mon);
ok(W.offerNow(lead, mon)?.pct === 50 && W.offerNow(lead, mon).stage === 'team', 'team offer: 50 % while its 3 h last');
ok(W.offerNow(lead, new Date('2026-11-16T11:01:00Z')) === null, 'team offer over: the full price');
delete lead.teamOffer;
lead = W.createLead({ gid: 'IIII111111', name: 'Om', cls: '8th', freeTotal: 18 }, now);
W.event(lead, 'sync', { prices: { monthly: 200 } }, now);
W.event(lead, 'test_done', { n: 1, score: 5, total: 10 }, now);
W.inbound(lead, 'RESULT IIII111111', now);
W.inbound(lead, 'hi', new Date(now.getTime() + 18 * 3600e3));
out = W.tick(lead, new Date(new Date(lead.offerEnd).getTime() - 3 * 3600e3 + 60e3));
r = out.find(x => x.to === 'wa' && /3 तासांत/.test(x.text));
ok(r && /त्यानंतर .*30%/.test(r.text), 'the 3-hour reminder says what comes next (30 % until Sunday)', r && r.text);

// 2026-11-08: the free account (code + PIN) in the messages; at most 2 tests on WhatsApp, then the app or the course
lead = W.createLead({ gid: 'JJJJ111111', name: 'Riya', cls: '8th', freeTotal: 18 }, now);
W.event(lead, 'form_number', {}, now);
W.event(lead, 'sync', { acct: { code: 'STU123', pin: '5307' }, prices: { monthly: 200 } }, now);
ok(lead.crm === 'form' && lead.acct.code === 'STU123', 'number from the website: form list, the account kept');
W.event(lead, 'test_done', { n: 1, score: 6, total: 10 }, now);
t = texts(W.inbound(lead, 'RESULT JJJJ111111', now));
ok(t[1] && t[1].includes('STU123') && t[1].includes('5307') && /Digital Teacher/.test(t[1]), 'RESULT answer: then the app with the code, PIN and the app features', t[1]);
const d1 = new Date(now.getTime() + 24 * 3600e3), d2 = new Date(now.getTime() + 48 * 3600e3), d3 = new Date(now.getTime() + 72 * 3600e3);
t = texts(W.inbound(lead, 'TEST', d1));
ok(/Demo test झाली/.test(t[0]) && t[0].includes('STU123'), 'after the demo: app (code + PIN) or the course', t[0]);
W.event(lead, 'test_done', { n: 2, score: 7, total: 10 }, d1);
t = texts(W.inbound(lead, 'TEST', d2));
ok(/Demo test झाली/.test(t[0]) && t[0].includes('STU123') && !/free=1&g=/.test(t[0]), 'after the one demo on WhatsApp: app (code + PIN) or the course, no second link', t[0]);
W.event(lead, 'test_done', { n: 3, score: 7, total: 10 }, d2);
const d3b = new Date(d3.getTime() + 3600e3);
out = W.inbound(lead, 'TEST', d3b);
t = texts(out);
ok(t.length === 2 && /Demo test झाली/.test(t[0]) && t[0].includes('STU123') && !/free=1&g=/.test(t.join()), 'the next day again: app or the Test Series (once a day)', t.join(' | '));
ok(urls(out).length === 2 && urls(out)[0].includes('play.google.com') && urls(out)[1].includes('parent-pay.html'), 'buttons: 📲 App Download · 💳 Pay', JSON.stringify(urls(out)));
t = texts(W.inbound(lead, 'app', d3b));
ok(/Code: \*STU123\*/.test(t[0]) && /Login/.test(t[0]), 'the App button: login with code + PIN', t[0]);
// a lead already talking on WhatsApp is not pulled back to the form list (backfill / a second number)
W.event(lead, 'form_number', { backfill: true }, d3b);
ok(lead.crm !== 'form', 'backfill never pulls a lead talking on WhatsApp back to the form list', lead.via + ' ' + lead.crm);
lead = W.createLead({ gid: 'KKKK111111', name: 'Om', cls: '8th', freeTotal: 18 }, now);
W.event(lead, 'form_number', { backfill: true }, now);
ok(lead.via === 'form' && lead.crm === 'form', 'backfill: an old website number goes to the form list');
ok(W.event(lead, 'form_number', { backfill: true }, now).length === 0, 'backfill twice: nothing new');

// 2026-11-12: a family from a click-to-WhatsApp ad (72 h free), or a new number writing "hi"
const thuAd = new Date('2026-11-12T06:30:00Z');   // Thursday noon IST
lead = W.createLead({ gid: 'CTWA111111' }, thuAd);
lead.mobile = '9822200041'; lead.ctwaUntil = new Date(thuAd.getTime() + 72 * 3600e3).toISOString();
W.event(lead, 'sync', { cls: '', courses: ['8th NMMS EXAM 26-27 BATCH', '10th'], mtNext: '2026-11-15T04:30:00Z', freeTotal: 18 }, thuAd);
out = W.welcome(lead, 'Hello! Can I get more info on this?', thuAd);
let wm = out.find(x => x.to === 'wa');
ok(wm && /कोणती Test Series/.test(wm.text) && wm.buttons.length === 3 && wm.buttons[0].id === 'cls:0' && wm.buttons[0].label === '8वी NMMS' && wm.buttons[2].id === 'teacher', 'ad, no class known: the Test Series is asked (clean names) + 👩‍🏫 मी शिक्षक', wm && JSON.stringify(wm.buttons));
out = W.inbound(lead, 'cls:0', new Date(thuAd.getTime() + 60e3));
t = texts(out);
ok(lead.cls === '8th NMMS EXAM 26-27 BATCH' && out.some(x => x.to === 'do' && x.action === 'batch' && x.data.batch === lead.cls) && t.some(x => /exams\/nmms\/\?g=CTWA111111#tour/.test(x) && /माहिती ऐका/.test(x)) && !t.some(x => /नाव लिहा/.test(x)) && !lead.awaiting, 'class chosen → Render told, the test link at once via the NMMS info page (no name asked)', t.join(' | '));
ok(t.some(x => /forward/.test(x)) && t.some(x => /महा-Test/.test(x) && /नोंदणी करू/.test(x)), 'forward note + the महा-Test registration asked at once', t.join(' | '));
// the child types the name on the website → Render: the name and the free account
out = W.event(lead, 'sync', { name: 'Atharv', acct: { code: 'ATH201', pin: '4826' } }, new Date(thuAd.getTime() + 180e3));
ok(texts(out).some(x => x.includes('ATH201') && x.includes('4826')), 'the free account arrives → one message with Code + PIN', texts(out).join(' | '));
ok(texts(W.event(lead, 'sync', { acct: { code: 'ATH201', pin: '4826' } }, new Date(thuAd.getTime() + 200e3))).length === 0, 'the account message only once');
// still open after 24 h (ad window 72 h), the reminders inside it
const fri = new Date('2026-11-13T13:31:00Z');   // Friday 7:01 pm IST, 31 h after the message
ok(W.isOpen(lead, fri), 'window still open after 31 h (ad: 72 h)');
out = W.tick(lead, fri);
ok(texts(out).some(x => /demo test दिली का/.test(x) && x.includes('g=CTWA111111')), 'next evening: "did the child take the test?"', texts(out).join(' | '));
let ev7 = out.find(x => /demo test दिली का/.test(x.text || ''));
ok(/50% सूट/.test(ev7.text) && /Test Series/.test(ev7.text) && !/parent-pay/.test(ev7.text) && ev7.buttons.map(x => x.id).join() === 'got,info,fee', 'it also says: test → 50 % off → the Test Series, with ℹ️ / 💳 फी buttons', ev7.text + JSON.stringify(ev7.buttons));
ok(ev7.text.length < 600, 'the message stays short', ev7.text.length);
out = W.tick(lead, new Date('2026-11-14T15:01:00Z'));   // Saturday 8:31 pm
ok(texts(out).some(x => /उद्या .*महा-Test/.test(x)), 'Saturday evening: the महा-Test question (inside the 72 h)', texts(out).join(' | '));
out = W.tick(lead, new Date('2026-11-15T03:31:00Z'));   // Sunday 9:01 am, window ends at noon
let endMsg = out.find(x => /Test Series घ्यायची आहे का/.test(x.text || ''));
ok(endMsg && endMsg.buttons.map(x => x.id).join() === 'keep,info,fee', 'near the end of the 72 h: "take the Test Series?", keep the reminders', texts(out).join(' | '));
out = W.tick(lead, new Date('2026-11-15T04:01:00Z'));   // 9:31 am
ok(texts(out).some(x => /महा-Test/.test(x)), 'Sunday 9:31: the महा-Test reminder still free', texts(out).join(' | '));
ok(!W.isOpen(lead, new Date('2026-11-15T07:00:00Z')), 'after 72 h the window is closed');
t = texts(W.inbound(lead, 'keep', new Date('2026-11-15T05:00:00Z')));
ok(/आठवण इथेच येईल/.test(t[0]) && W.isOpen(lead, new Date('2026-11-16T04:00:00Z')), '"keep" → the window again for 24 h', t[0]);
// a plain "hi" from a new number with the class known: the name straight away, 24 h only
lead = W.createLead({ gid: 'HIHI111111' }, thuAd); lead.mobile = '9822200042';
W.event(lead, 'sync', { cls: '10th', courses: ['10th'] }, thuAd);
t = texts(W.welcome(lead, 'hi', thuAd));
ok(t.some(x => /10वी Test Series — demo test/.test(x) && /g=HIHI111111/.test(x)) && !lead.awaiting && !W.isOpen(lead, new Date(thuAd.getTime() + 25 * 3600e3)), 'a new number ("hi"), class known: the link at once; 24 h window', t.join(' | '));
ok(W.tick(lead, new Date(thuAd.getTime() + 31 * 3600e3)).length === 0, 'not from an ad: no reminders of its own');
lead = W.createLead({ gid: 'ADAD111111' }, thuAd); lead.mobile = '9822200043'; lead.ctwaUntil = new Date(thuAd.getTime() + 72 * 3600e3).toISOString();
W.event(lead, 'sync', { cls: '8th NMMS', courses: ['8th NMMS', '10th'] }, thuAd);
t = texts(W.welcome(lead, 'Hello! Can I get more info on this?', thuAd));
ok(/स्वागत/.test(t[0]) && t.some(x => /8वी NMMS Test Series — demo test/.test(x) && /g=ADAD111111/.test(x)) && !t.some(x => /class साठी\?|नाव लिहा/.test(x)), 'ad with its class: the Test Series test link straight away, no question', t.join(' | '));
t = texts(W.tick(lead, new Date('2026-11-13T13:31:00Z')));
ok(t.some(x => /पाल्याने demo test दिली का/.test(x)), 'no name yet: "पाल्याने free test दिली का?"', t.join(' | '));

// WhatsApp Manager icebreakers / commands → the bot's own keywords
lead = W.createLead({ gid: 'ICEB111111', name: 'Om', cls: '8th NMMS', freeTotal: 18 }, thuAd); lead.mobile = '9822200044';
W.event(lead, 'sync', { prices: { monthly: 149, yearly: 499 }, mtNext: '2026-11-15T04:30:00Z' }, thuAd);
let o2 = W.inbound(lead, '📝 Free test द्यायची आहे', thuAd);
ok(texts(o2).some(x => /आजची demo test/.test(x) && /g=ICEB111111/.test(x)), 'icebreaker "Free test द्यायची आहे" = TEST', texts(o2).join(' | '));
o2 = W.inbound(lead, '/fee', thuAd);
ok(texts(o2).some(x => /₹149/.test(x) && /50% सूट/.test(x)) && urls(o2).some(u => /parent-pay\.html\?g=ICEB111111/.test(u)), '/fee: price, "test → 50 %", the 💳 Pay button', texts(o2).join(' | '));
ok(texts(W.inbound(lead, '💳 फी किती आहे?', thuAd)).some(x => /₹149/.test(x)), 'icebreaker "फी किती आहे?" = /fee');
o2 = W.inbound(lead, '🏆 महा-Test नोंदणी', thuAd);
ok(o2.some(x => x.to === 'do' && x.action === 'mt_register') && lead.mtReg, 'icebreaker / /mahatest: registered', texts(o2).join(' | '));
o2 = W.inbound(lead, '/call', thuAd);
ok(lead.crm === 'call' && texts(o2).some(x => /call करेल/.test(x)), '/call: "team will call" + the call list', texts(o2).join(' | '));
lead = W.createLead({ gid: 'ICEC111111' }, thuAd); lead.mobile = '9822200045'; lead.awaiting = 'name';
W.inbound(lead, '📞 मला call करा', thuAd);
ok(lead.name === 'तुमचा पाल्य' && lead.crm === 'call', 'an icebreaker is never taken as the child\'s name');

lead = W.createLead({ gid: 'ICED111111' }, thuAd); lead.mobile = '9822200046'; lead.ctwaUntil = new Date(thuAd.getTime() + 72 * 3600e3).toISOString();
W.event(lead, 'sync', { cls: '8th NMMS', courses: ['8th NMMS'], prices: { monthly: 149, yearly: 499 } }, thuAd);
t = texts(W.welcome(lead, '💳 फी किती आहे?', thuAd));
ok(t.some(x => /g=ICED111111/.test(x)) && t.some(x => /₹149/.test(x)), 'first message an icebreaker (fee): the test link and the price', t.join(' | '));

// a new number that skipped the class list and sent TEST: the class again, never "0 free tests done"
lead = W.createLead({ gid: 'NOCL111111' }, thuAd); lead.mobile = '9822200047';
W.event(lead, 'sync', { cls: '', courses: ['8th NMMS', '10th'] }, thuAd);
W.welcome(lead, '📝 Free test द्यायची आहे', thuAd);
t = texts(W.inbound(lead, 'TEST', thuAd));
ok(t.some(x => /कोणत्या class/.test(x)) && !t.some(x => /0 free tests/.test(x)) && lead.awaiting === 'cls', 'no class + TEST → the class list again (no "0 tests done")', t.join(' | '));

// ❓ a parent's own question → the team; "💬 दुसरा प्रश्न" → the next words; the team's number when set
W.CONFIG.teamNumber = '918390484545';
lead = W.createLead({ gid: 'QQQQ111111', name: 'Om', cls: '8th', freeTotal: 18 }, thuAd); lead.mobile = '9822200048';
t = texts(W.inbound(lead, 'Pan majh Google login hot nahi', thuAd));
ok(lead.question && /Google login/.test(lead.question.text) && t.some(x => /team कडे पाठवला/.test(x) && /8390484545/.test(x)), 'free words → a question for the team + the team number', t.join(' | '));
t = texts(W.inbound(lead, 'ask', thuAd));
let askOut = W.inbound(lead, 'ask', thuAd).find(x => x.to === 'wa');
ok(askOut.buttons.some(b => b.id === 'ask:other'), '"❓ प्रश्न" has "💬 दुसरा प्रश्न"');
W.inbound(lead, 'ask:other', thuAd);
ok(lead.awaiting === 'question', '"💬 दुसरा प्रश्न" → the bot waits for the question');
t = texts(W.inbound(lead, 'फी हप्त्याने भरता येईल का?', thuAd));
ok(/हप्त्याने/.test(lead.question.text) && !lead.awaiting && t.some(x => /✅ प्रश्न आमच्या team कडे पाठवला/.test(x)), 'the question written → the team', t.join(' | '));
ok(!W.inbound(lead, 'got', thuAd).some(x => x.to === 'log' && x.tag === 'Q'), 'a button id is never a question');
ok(texts(W.welcome(Object.assign(W.createLead({ gid: 'QQQQ222222' }, thuAd), { mobile: '9822200049', cls: '10th', courses: ['10th'] }), 'hi', thuAd)).some(x => /8390484545/.test(x)), 'the first message carries the team number');
W.CONFIG.teamNumber = '91YYYYYYYYYY';

// owner 2026-12-19: 4थी / 7वी शिष्यवृत्ती and AISSEE — the first demo test goes through the course's info page (the same Marathi page for every medium — owner 2026-12-19)
for (const [course, slug, n] of [['4थी शिष्यवृत्ती मराठी', 'mh-scholarship-4', 1], ['7th Scholarship Semi English', 'mh-scholarship-7', 2], ['AISSEE सैनिक स्कूल 6वी', 'aissee-6', 3], ['7th Scholarship English Medium', 'mh-scholarship-7', 4], ['10th', '', 5]]) {
  const gid = `TOUR00000${n}`, l2 = W.createLead({ gid }, thuAd); l2.mobile = `98222000${60 + n}`;
  W.event(l2, 'sync', { cls: '', courses: [course], freeTotal: 10 }, thuAd); W.welcome(l2, 'hi', thuAd);
  const tt = texts(W.inbound(l2, 'cls:0', new Date(thuAd.getTime() + 60e3)));
  ok(slug ? tt.some(x => x.includes(`/exams/${slug}/?g=${gid}#tour`) && /माहिती ऐका|course details/.test(x)) : tt.some(x => x.includes(`free=1&g=${gid}`)) && !tt.some(x => /#tour/.test(x)),
    `${course} → ${slug ? 'info page ' + slug : 'the test link straight (no Marathi page)'}`, tt.join(' | '));
}

console.log(bad ? `${bad} FAILED` : 'FLOW ALL PASS');
process.exit(bad ? 1 : 0);
