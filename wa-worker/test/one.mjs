// 📞 1-to-1 demo (owner 2026-11-29): times, booking, reminders, the team's ✅ / 📵 / ❌. node test/one.mjs
import WA from '../src/waFlow.js';
let fails = 0; const ok = (c, m, x = '') => { console.log((c ? 'PASS ' : 'FAIL ') + m + (c ? '' : '  ' + x)); if (!c) fails++; };
const T = s => new Date(s + '+05:30');
const msgs = out => out.filter(o => o.to === 'wa');
const texts = out => msgs(out).map(o => o.text || '').join(' || ');
const btns = out => msgs(out).flatMap(o => o.buttons || []);
const pushes = out => out.filter(o => o.action === 'team_push');

// times: Sunday 29 Nov 4 pm → 8 days (Sundays off), 11–1 and 5–8, 20 min + 10 min gap = every 30 min
let days = WA.oneSlots(T('2026-11-29T16:00:00'));
ok(days.length === 6 && days[0].label.startsWith('उद्या') && !days.some(d => d.key === '2026-12-06'), '8 days ahead, Sundays off: Mon 30 Nov … Sat 5 Dec', days.map(d => d.label).join(', '));
ok(days[0].slots.map(s => s.label).join(',') === 'सकाळी 11:00,सकाळी 11:30,दुपारी 12:00,दुपारी 12:30,संध्याकाळी 5:00,संध्याकाळी 5:30,संध्याकाळी 6:00,संध्याकाळी 6:30,संध्याकाळी 7:00,संध्याकाळी 7:30', 'a day: 10 times, every 30 min, the last one ends by the window end', days[0].slots.map(s => s.label).join(','));
days = WA.oneSlots(T('2026-11-30T16:30:00'));
ok(days[0].key === '2026-11-30' && days[0].slots[0].label === 'संध्याकाळी 5:30', 'today: only times at least 1 hour away', days[0].slots[0].label);
const first = days[0].slots[0].at;
days = WA.oneSlots(T('2026-11-30T16:30:00'), new Map([[first, 1]]));
ok(days[0].slots[0].label === 'संध्याकाळी 6:00', 'a taken time is not offered (1 seat)');

// a teacher with an account books from the page
function teacher(at) {
  const lead = WA.createLead({ gid: 'OOOO111111', name: 'संजय' }, at);
  lead.tdemo = { via: 'bot', stage: 'making' };
  WA.inbound(lead, 'hi', at);
  WA.event(lead, 'tdemo', { account: { tCode: 'SAN123', tPin: '7284', course: '8th NMMS' } }, at);
  return lead;
}
const A = teacher(T('2026-11-29T15:00:00'));
const at = T('2026-11-30T11:30:00').getTime();
let out = WA.event(A, 'one_book', { at, seat: 0 }, T('2026-11-29T16:00:00'));
ok(/बुक झालं/.test(texts(out)) && /उद्या, 30 नोव्हेंबर · सकाळी 11:30/.test(texts(out)) && /8390484545/.test(texts(out)), 'booked: "उद्या, 30 नोव्हेंबर · सकाळी 11:30" + the team number', texts(out));
ok(btns(out).some(b => /live-demo\?g=OOOO111111&t=[a-z0-9]+&m=one$/.test(b.url || '')), '🔁 वेळ बदला button → the page', JSON.stringify(btns(out)));
ok(pushes(out).length === 1, 'the team gets a push');
const info = WA.meetInfo(A, T('2026-11-29T16:01:00'));
ok(info.one && info.one.at === at && info.known, 'page info: booked time + details known (no form again)', JSON.stringify(info));
out = WA.tick(A, T('2026-11-29T18:01:00'));
ok(/उद्या \*सकाळी 11:30\*/.test(texts(out)), 'evening before 6 pm: reminder', texts(out));
out = WA.tick(A, T('2026-11-30T11:20:30'));
ok(/10 मिनिटांत/.test(texts(out)) && pushes(out).some(p => /1-to-1/.test(p.data.title)), '10 minutes before: reminder + team push', JSON.stringify(pushes(out).map(p => p.data.title)));
let r = WA.oneAct(A, 'done', T('2026-11-30T11:55:00'));
ok(/कसा वाटला/.test(texts(r.out)) && !r.free && A.tdemo.one.status === 'done', '✅ झाला: the three questions start, the time stays used');
WA.inbound(A, 'tf:good', T('2026-11-30T11:56:00')); WA.inbound(A, 'tf:add', T('2026-11-30T11:57:00'));
WA.inbound(A, 'tf:call', T('2026-11-30T11:58:00'));
ok(A.crm === 'call' || A.crm === 'hot', 'interested → the Call desk', A.crm);

// 📵 no answer → a new time asked, the time is free again; moving → "वेळ बदलली"
const B = teacher(T('2026-11-30T09:00:00'));
WA.event(B, 'one_book', { at, seat: 0 }, T('2026-11-30T09:05:00'));
out = WA.tick(B, T('2026-11-29T18:01:00'));
ok(!/उद्या \*/.test(texts(out)), 'booked the same day: no evening reminder');
r = WA.oneAct(B, 'noans', T('2026-11-30T11:40:00'));
ok(/संपर्क झाला नाही/.test(texts(r.out)) && r.free && r.free.at === at && btns(r.out).some(b => /m=one$/.test(b.url || '')), '📵: new time asked with the page button, the time freed', texts(r.out));
out = WA.event(B, 'one_book', { at: at + 864e5, seat: 0 }, T('2026-11-30T12:00:00'));
ok(/बुक झालं/.test(texts(out)), 'books again after 📵');
out = WA.event(B, 'one_book', { at: at + 2 * 864e5, seat: 0 }, T('2026-11-30T12:05:00'));
ok(/वेळ बदलली/.test(texts(out)), 'a second time while booked: "वेळ बदलली"');
out = WA.tick(B, T('2026-12-01T11:21:00'));
ok(!/10 मिनिटांत/.test(texts(out)), 'the old time: no reminder after moving');
r = WA.oneAct(B, 'cancel', T('2026-11-30T12:10:00'), true);
ok(r.free && pushes(r.out).length === 1 && !texts(r.out), 'teacher cancels on the page: team told, no WhatsApp to the teacher');

// a new teacher: the page form with the 1-to-1 time → accounts asked + booked (no Sunday booking)
const N = WA.createLead({ gid: 'NNNN111111' }, T('2026-11-29T16:00:00'));
WA.inbound(N, 'teacher', T('2026-11-29T16:00:00'));
out = WA.inbound(N, 'tform:' + JSON.stringify({ name: 'सीमा पाटील', school: 'जि. प. शाळा', village: 'कागल', district: 'कोल्हापूर', cls: 'nmms8', students: '1-20', mode: 'one', at, seat: 0 }), T('2026-11-29T16:05:00'));
ok(N.tdemo.one && N.tdemo.one.status === 'booked' && !N.tdemo.meet && out.some(o => o.action === 'teacher_account') && /1-to-1 Demo/.test(texts(out)), 'new teacher: form + time → accounts asked, 1-to-1 booked, no Sunday booking', texts(out));
const inv = WA.inbound(WA.createLead({ gid: 'MMMM111111' }, T('2026-11-29T16:00:00')), 'teacher', T('2026-11-29T16:00:00'));
ok(/1-to-1 demo/.test(texts(inv)), 'the welcome invite mentions the 1-to-1 choice', texts(inv));

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exit(fails ? 1 : 0);
