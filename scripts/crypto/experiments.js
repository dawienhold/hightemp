'use strict';
const C = require('./core');
const Fees = require('./fees');
const COHORT = 'prospective-refreshed-api-v1';
const bitcoinTests = [
  {id: 'btc-15m-har-5', minimumEdge: .05},
  {id: 'btc-15m-har-5-after-60s', minimumEdge: .05, delaySeconds: 60},
  {id: 'btc-15m-har-8', minimumEdge: .08},
  {id: 'btc-15m-odds-control', minimumEdge: .05, delaySeconds: 60, label: 'Model only (comparison)'},
  {id: 'btc-15m-odds-blend', minimumEdge: .05, delaySeconds: 60, model: 'har-midpoint', label: '50/50 model and market'},
  {id: 'btc-15m-timing-control', minimumEdge: .05, delaySeconds: 60, label: '1 minute · timing control'},
  {id: 'btc-15m-timing-late', minimumEdge: .05, delaySeconds: 480, label: '8 minutes · model only'},
  {id: 'btc-15m-timing-agreement', minimumEdge: .05, delaySeconds: 480, model: 'agreement', label: '8 minutes · three models agree'}
].map(d => ({model: 'har', ...d, asset: 'btc', horizon: '15m', group: 'bitcoin15'}));
const sidePairs = ['btc', 'eth'].flatMap(asset => ['forward', 'inverse'].map(direction => ({
  id: asset + '-5m-har-2-' + direction, model: 'har', asset, horizon: '5m', group: 'paired5', direction, minimumEdge: .02
})));
function definitions(cfg) {
  const thresholds = cfg.researchThresholds || [.02, .05, .08];
  if (!Array.isArray(thresholds) || thresholds.length !== 3 || thresholds.some((x, i) => x !== [.02, .05, .08][i])) throw new Error('Research thresholds must be 2, 5 and 8 cents');
  const broad = ['har', 'ewma', 'baseline'].flatMap(model => thresholds.map(minimumEdge => ({
    id: model + '-' + Math.round(minimumEdge * 100), model, minimumEdge
  })));
  return [...broad, ...bitcoinTests, ...sidePairs];
}
function initialize(state, cfg, at) {
  state.experiments ||= {cohort: COHORT, startedAt: at, variants: {}};
  if (state.experiments.cohort !== COHORT) throw new Error('Unknown experiment cohort; refusing to reset');
  for (const d of definitions(cfg)) state.experiments.variants[d.id] ||= {...d, startedAt: at, trades: []};
  return state.experiments;
}
function wait(reason) {
  return {status: 'WAIT', reasons: [reason], candidate: null};
}
// Both paper accounts buy the same quantity from their respective sides of the
// same book. Only the direction chosen by HAR has to clear the signal threshold.
function pairedQuotes(m, book, original, cfg) {
  const source = original.candidate;
  if (!source) return {forward: original, inverse: original};
  const opposite = source.side === 'UP' ? 'DOWN' : 'UP';
  const oppositeProbability = 1 - source.probabilityAtSignal;
  const limited = {...cfg, paperContractsPerOrder: source.quantity};
  const inverse = C.sweep(book, opposite, oppositeProbability, m.feeCoefficient, limited, null);
  if (inverse) {
    const forward = inverse.quantity === source.quantity ? source :
      C.sweep(book, source.side, source.probabilityAtSignal, m.feeCoefficient, {...limited, paperContractsPerOrder: inverse.quantity});
    if (forward && Math.abs(forward.quantity - inverse.quantity) < 1e-8) {
      return {forward: {...original, candidate: forward}, inverse: {...original, candidate: inverse}};
    }
  }
  const skipped = wait('Both sides need executable depth at equal size after fees and the reserve');
  return {forward: skipped, inverse: skipped};
}
// Both inputs are UP probabilities. Subsequent fill pricing still walks the executable book.
function blendWithMidpoint(har, book) {
  const bid = book?.bids?.[0]?.price, ask = book?.asks?.[0]?.price;
  if (!book?.usable || !Number.isFinite(har?.pUp) || har.pUp < 0 || har.pUp > 1 ||
      !Number.isFinite(bid) || !Number.isFinite(ask) || !(0 < bid && bid < ask && ask < 1)) return null;
  const midpoint = (bid + ask) / 2, pUp = (har.pUp + midpoint) / 2;
  return {...har, pUp, pDown: 1 - pUp, inputs: {harPUp: har.pUp, yesBid: bid, yesAsk: ask, midpoint, pUp}};
}
// Lower expected payout for each side across the three live volatility estimates.
// Both sides can be unattractive at once. The two bounds need not add up to one.
function agreement(values) {
  const models = ['har', 'ewma', 'baseline'];
  const inputs = {};
  for (const model of models) {
    const p = values[model]?.pUp;
    if (!Number.isFinite(p) || p < 0 || p > 1 || values[model].sourceAt !== values.har?.sourceAt) return null;
    inputs[model] = p;
  }
  const probabilities = Object.values(inputs);
  return {sourceAt: values.har.sourceAt, pUp: Math.min(...probabilities), pDown: 1 - Math.max(...probabilities), inputs};
}
function decisions(m, book, values, model, now, cfg) {
  const result = [], signals = new Map();
  let pair;
  for (const d of definitions(cfg)) {
    if (d.asset && (d.asset !== m.asset || d.horizon !== m.horizon)) continue;
    const key = d.model + '-' + d.minimumEdge;
    const rule = {...cfg, minimumEdge: d.minimumEdge};
    const blended = d.model === 'har-midpoint';
    const valuation = blended ? blendWithMidpoint(values.har, book) :
      d.model === 'agreement' ? agreement(values) : values[d.model];
    if (!signals.has(key)) signals.set(key, blended && !valuation ? wait('Fresh HAR odds and a two-sided quote are required') :
      C.decision(m, book, valuation, model, now, rule));
    const signal = signals.get(key);
    let decision = signal;
    if (d.delaySeconds && !(now - Date.parse(m.startAt) >= d.delaySeconds * 1000)) {
      decision = wait('Waiting for ' + d.delaySeconds / 60 + ' elapsed minute(s) after the contract opens');
    } else if (d.direction) {
      pair ||= pairedQuotes(m, book, signal, rule);
      decision = pair[d.direction];
    }
    result.push({...d, decision, ...(valuation?.inputs ? {pricingInputs: valuation.inputs} : {}), signalSide: signal.candidate?.side, signalEdge: signal.candidate?.edge});
  }
  return result;
}
function enter(state, m, first, later, at, cfg, signalAt, feeTerms) {
  const events = [], matched = [];
  function record(entry) {
    const {trade, d, ledger} = entry;
    Fees.annotate(trade, feeTerms);
    ledger.trades.push(trade);
    events.push({kind: 'EXPERIMENT_FILL', strategyId: d.id, market: m.slug, at: C.iso(at), trade});
  }
  for (const d of later) {
    const initial = first.find(f => f.id === d.id);
    const candidate = initial?.decision.candidate;
    if (!candidate || candidate.side !== d.decision.candidate?.side) continue;
    const ledger = state.experiments.variants[d.id];
    const trade = C.preparePaperTrade(ledger, m, d.decision, at, {...cfg, minimumEdge: d.minimumEdge}, signalAt);
    if (!trade) {
      if (d.group && !ledger.trades.some(t => t.market === m.slug)) events.push({
        kind: 'EXPERIMENT_SKIP', strategyId: d.id, market: m.slug, at: C.iso(at), signalAt,
        reason: 'Paper cash or exposure limit', paired: !!d.direction
      });
      continue;
    }
    Object.assign(trade, {strategyId: d.id, cohort: COHORT});
    if (d.group) Object.assign(trade, {windowStartAt: m.startAt, signalSide: d.signalSide,
      initialSignalEdge: initial.signalEdge, confirmedSignalEdge: d.signalEdge,
      probabilityAtInitialSignal: candidate.probabilityAtSignal, probabilityAtExecution: trade.probabilityAtSignal});
    if (d.pricingInputs) {
      trade.initialPricingInputs = initial.pricingInputs;
      trade.confirmedPricingInputs = d.pricingInputs;
    }
    if (d.direction) {
      trade.pairId = m.slug + '@' + signalAt;
      trade.signalMinimumEdge = d.minimumEdge;
      if (d.direction === 'inverse') trade.entryMinimumEdge = null;
      matched.push({ledger, trade, d});
    } else record({ledger, trade, d});
  }
  // The paired accounts either both pass their cash/exposure limits or both skip.
  if (matched.length === 2) matched.forEach(record);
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
    note: 'Independent paper accounts. Each forward/inverse pair uses the same signals and quantities.',
    variants: Object.values(state.experiments.variants).map(v => {
      const {trades, ...rule} = v;
      const stats = C.stats({markets: {}, trades, paperCashTopUp: v.paperCashTopUp}, cfg);
      const fees = Fees.summary(trades);
      if (!v.group) return {...rule, ...stats, fees};
      const settledQuantity = trades.reduce((sum, t) => sum + (t.status === 'SETTLED' ? t.quantity : 0), 0);
      const resolvedWindows = Object.values(state.markets || {}).filter(m => m.asset === v.asset && m.horizon === v.horizon &&
        m.startAt >= v.startedAt && [0, 1].includes(m.result)).length;
      return {...rule, equity: stats.equity, availableCash: stats.availableCash, cashAdded: stats.cashAdded, openTrades: stats.openTrades, settledTrades: stats.settledTrades, wins: stats.wins, realizedPnl: stats.realizedPnl,
        maxDrawdown: stats.maxDrawdown, openExposure: stats.openExposure, resolvedWindows,
        extraTwoCentPnl: stats.realizedPnl - .02 * settledQuantity, fees};
    })};
}
module.exports = {COHORT, definitions, initialize, decisions, enter, settle, summary};
