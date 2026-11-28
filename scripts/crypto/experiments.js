'use strict';
const C = require('./core');
const Fees = require('./fees');
const COHORT = 'prospective-refreshed-api-v1';
function definitions(cfg) {
  const thresholds = cfg.researchThresholds || [.02, .05, .08];
  if (!Array.isArray(thresholds) || thresholds.length !== 3 || thresholds.some((x, i) => x !== [.02, .05, .08][i])) throw new Error('Research thresholds must be 2, 5 and 8 cents');
  return ['har', 'ewma', 'baseline'].flatMap(model => thresholds.map(minimumEdge => ({
    id: model + '-' + Math.round(minimumEdge * 100), model, minimumEdge
  })));
}
function initialize(state, cfg, at) {
  state.experiments ||= {cohort: COHORT, startedAt: at, variants: {}};
  if (state.experiments.cohort !== COHORT) throw new Error('Unknown experiment cohort; refusing to reset');
  for (const d of definitions(cfg)) state.experiments.variants[d.id] ||= {...d, startedAt: at, trades: []};
  return state.experiments;
}
function decisions(m, book, values, model, now, cfg) {
  return definitions(cfg).map(d => ({...d, decision: C.decision(m, book, values[d.model], model, now, {...cfg, minimumEdge: d.minimumEdge})}));
}
function enter(state, m, first, later, at, cfg, signalAt, feeTerms) {
  const events = [];
  for (const d of later) {
    const initial = first.find(f => f.id === d.id)?.decision.candidate;
    if (!initial || initial.side !== d.decision.candidate?.side) continue;
    const v = state.experiments.variants[d.id];
    const trade = C.openPaperTrade(v, m, d.decision, at, {...cfg, minimumEdge: d.minimumEdge}, signalAt);
    if (trade) {
      trade.strategyId = d.id; trade.cohort = COHORT; Fees.annotate(trade, feeTerms);
      events.push({kind: 'EXPERIMENT_FILL', strategyId: d.id, market: m.slug, at: C.iso(at), trade});
    }
  }
  return events;
}
function settle(state, market, at) {
  const ledgers = [state, ...Object.values(state.experiments?.variants || {})];
  for (const ledger of ledgers) for (const t of ledger.trades.filter(t => t.market === market.slug && t.status === 'OPEN')) {
    t.status = 'SETTLED'; t.settledAt = at; t.result = market.result;
    t.payout = (t.side === 'UP' ? market.result : 1 - market.result) * t.quantity;
    t.pnl = t.payout - t.totalCost;
  }
}
function summary(state, cfg) {
  return {cohort: state.experiments.cohort, startedAt: state.experiments.startedAt,
    note: 'Prospective independent paper accounts; shared observations, separate exposure limits. No retrospective entries or automatic winner selection.',
    variants: Object.values(state.experiments.variants).map(v => {
      const stats = C.stats({markets: {}, trades: v.trades}, cfg);
      return {id: v.id, model: v.model, minimumEdge: v.minimumEdge, ...stats, fees: Fees.summary(v.trades)};
    })};
}
module.exports = {COHORT, definitions, initialize, decisions, enter, settle, summary};
