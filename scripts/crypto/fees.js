'use strict';
// Entry gates and cash balances always use gross fees. Rebates are projections,
// never spendable cash. Expired promotions fall back to a conservative scenario.
function terms(policy, now, listedCoefficient) {
  if (!policy) return {id: 'legacy-market-fee', coefficient: listedCoefficient, rebateRate: 0, stressCoefficient: listedCoefficient, reviewed: false};
  for (const key of ['apiCoefficient', 'projectedRebateRate', 'stressCoefficient']) {
    if (!Number.isFinite(policy[key]) || policy[key] < 0 || policy[key] > 1) throw new Error('Invalid fee policy ' + key);
  }
  const start = Date.parse(policy.startsAt), end = Date.parse(policy.expiresAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw new Error('Invalid fee policy dates');
  const reviewed = now >= start && now < end;
  return {id: policy.id, source: policy.source, expiresAt: policy.expiresAt, reviewed,
    coefficient: reviewed ? policy.apiCoefficient : policy.stressCoefficient,
    rebateRate: reviewed ? policy.projectedRebateRate : 0, stressCoefficient: policy.stressCoefficient};
}
function roundedFee(fills, coefficient) {
  // Level 2 depth does not identify individual resting orders. Polymarket US
  // caps all fill fees at the half-even rounding of the cumulative exact fee.
  const cents = fills.reduce((s, f) => s + coefficient * f.quantity * f.price * (1 - f.price), 0) * 100;
  const lower = Math.floor(cents);
  const isHalf = Math.abs(cents - lower - .5) <= 4 * Number.EPSILON * Math.max(1, cents);
  return (isHalf ? lower + lower % 2 : Math.round(cents)) / 100;
}
function annotate(trade, feeTerms) {
  if (!trade) return;
  trade.feePolicy = {...feeTerms};
  trade.projectedRebate = trade.fees * feeTerms.rebateRate;
  trade.stressFees = roundedFee(trade.fills, feeTerms.stressCoefficient);
  trade.stressTotalCost = trade.totalCost - trade.fees + trade.stressFees;
}
function summary(trades) {
  const done = trades.filter(t => t.status === 'SETTLED' && t.feePolicy);
  return {trades: done.length, grossFees: done.reduce((s, t) => s + t.fees, 0),
    projectedRebates: done.reduce((s, t) => s + t.projectedRebate, 0),
    grossPnl: done.reduce((s, t) => s + t.pnl, 0),
    projectedPnlWithRebates: done.reduce((s, t) => s + t.pnl + t.projectedRebate, 0),
    stressPnlWithoutRebates: done.reduce((s, t) => s + t.payout - t.stressTotalCost, 0)};
}
module.exports = {terms, roundedFee, annotate, summary};
