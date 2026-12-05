// 🗓️ subscription plans (owner 2026-12-05: 1, 3, 6 months and a year). One table for the server; a price of 0 = that
// plan is not offered for the class. 1 month and the year end on 30 April at the latest; 3 and 6 months always get their
// full 90 / 180 days (owner 2026-12-06: the name promises the days) — cap: false.
const PLANS = [
  { key: 'monthly', days: 30, field: 'monthly_price', mr: '1 महिना', en: '1 month' },
  { key: 'quarterly', days: 90, cap: false, field: 'quarterly_price', mr: '3 महिने', en: '3 months' },
  { key: 'halfyearly', days: 180, cap: false, field: 'halfyearly_price', mr: '6 महिने', en: '6 months' },
  { key: 'yearly', days: 365, field: 'yearly_price', mr: 'वर्ष', en: '1 year' },
];
const PERIODS = PLANS.map(p => p.key);
const isPeriod = p => PERIODS.includes(String(p || ''));
const planOf = p => PLANS.find(x => x.key === p) || null;
const priceOf = (batch, period) => Number(batch?.[planOf(period)?.field] || 0);
const PRICE_FIELDS = PLANS.map(p => p.field).join(' ');
// { monthly: 300, quarterly: 0, … } for a batch
const pricesOf = batch => Object.fromEntries(PLANS.map(p => [p.key, Number(batch?.[p.field] || 0)]));
module.exports = { PLANS, PERIODS, isPeriod, planOf, priceOf, pricesOf, PRICE_FIELDS };
