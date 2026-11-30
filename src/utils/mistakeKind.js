// 🧠 Why a child got an MCQ wrong — from the option they picked next to the right one (no AI, owner 2026-11-30).
// Works for every question in the bank: the wrong options of our question engine are the usual mistakes
// (unit, half, double, off by one, the number in the question, swapped hands of a clock …).
const UNITS = [['चौसेमी', 'चौ.सेमी', 'चौ. सेमी', 'sq cm'], ['चौ.मी.', 'चौमी', 'sq m'], ['घसेमी', 'घ.सेमी', 'cu cm'], ['सेमी', 'cm'], ['मिमी', 'mm'], ['किमी', 'km'], ['मी', 'm'],
  ['तास', 'hr'], ['मिनिटे', 'मिनिट', 'min'], ['सेकंद', 'sec'], ['किग्रॅ', 'kg'], ['ग्रॅम', 'g'], ['लीटर', 'लि', 'l'], ['मिली', 'ml'], ['₹', 'रुपये'], ['पट'], ['%', 'टक्के']];
const unitOf = s => { const t = String(s || ''); for (const g of UNITS) if (g.some(u => t.includes(u))) return g[0]; return ''; };
const num = s => { const m = String(s || '').replace(/,/g, '').match(/-?\d+(\.\d+)?/); return m ? Number(m[0]) : null; };
const strip = s => String(s || '').replace(/<[^>]*>/g, ' ').replace(/\$[^$]*\$/g, ' ');
const time = s => { const m = String(s || '').match(/^(\d{1,2}):(\d{2})$/); return m ? [Number(m[1]), Number(m[2])] : null; };

// labels (the teacher's report shows these + what to do)
const KINDS = {
  unit: ['📏 एकक चुकले', 'उत्तरासोबत एकक लिहायची सवय; "काय मोजतोय — लांबी, जागा की वेळ?" विचारा'],
  clock: ['🕒 काटे / वेळ उलटी वाचली', 'लहान काटा = तास, मोठा = मिनिटे — रोज 2 घड्याळं वाचायला द्या'],
  half: ['➗ निम्मं / दुप्पट केलं', 'शेवटची पायरी (×2 किंवा ÷2) राहते — उत्तर प्रश्नात परत ठेवून तपासायला लावा'],
  off: ['🔢 मोजणी / हातचा चूक', 'घाई होते — उभी मांडणी, उत्तर एकदा परत तपासायला लावा'],
  given: ['👀 प्रश्नातलाच आकडा निवडला', 'हिशोब न करता दिसलेला आकडा निवडतो — "काय विचारलं आहे?" आधी अधोरेखित करायला लावा'],
  digits: ['🔁 अंक उलटे', 'स्थानिक किंमत — अंक लिहिताना एकक-दशक जागा तपासायला लावा'],
  concept: ['🧩 संकल्पना कच्ची', 'हा प्रकार वर्गात पुन्हा, सोप्या उदाहरणाने'],
};

function mistakeKind(q, given) {
  const opts = q.options || {}, right = strip(opts[q.answer]), wrong = strip(opts[given]);
  if (!given || !opts[given] || given === q.answer) return '';
  const ru = unitOf(right), wu = unitOf(wrong);
  if (ru && wu && ru !== wu) return 'unit';
  const rt = time(right.trim()), wt = time(wrong.trim());
  if (rt && wt) return (wt[0] === (rt[1] / 5 || 12) || wt[1] === (rt[0] % 12) * 5) ? 'clock' : 'off';
  const a = num(right), b = num(wrong);
  if (a !== null && b !== null && a !== 0) {
    if (b === a * 2 || b * 2 === a) return 'half';
    const qNums = (strip(q.question).replace(/,/g, '').match(/\d+(\.\d+)?/g) || []).map(Number);
    if (qNums.includes(b) && !qNums.includes(a)) return 'given';
    if (String(Math.abs(a)).length > 1 && String(Math.abs(a)).split('').reverse().join('') === String(Math.abs(b))) return 'digits';
    if (Math.abs(a - b) <= Math.max(1, Math.abs(a) * 0.1)) return 'off';
  }
  return 'concept';
}

module.exports = { mistakeKind, KINDS };
