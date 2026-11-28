'use strict';
const crypto = require('node:crypto');
const Fees = require('../crypto/fees');
function validateConfig(c) {
  if (c.schemaVersion !== 1 || c.venue !== 'POLYMARKET_US' || c.mode !== 'PREVIEW_ONLY' || c.orderSubmissionEnabled !== false) throw new Error('Foundation is preview-only; live activation is not implemented');
  for (const [key, max] of [['bankrollUsd', 50], ['maxTradeCostUsd', 1], ['maxExposureUsd', 3], ['dailyLossLimitUsd', 5]]) {
    if (!Number.isFinite(c[key]) || c[key] <= 0 || c[key] > max) throw new Error('Invalid pilot cap ' + key);
  }
  if (!(c.minimumEdge >= .05 && c.minimumEdge <= .5) || !(c.maxSourceAgeSeconds > 0 && c.maxSourceAgeSeconds <= 2) ||
      !(c.maxSnapshotAgeSeconds > 0 && c.maxSnapshotAgeSeconds <= 5) || !(c.minimumRemainingSeconds >= 30) ||
      JSON.stringify(c.allowedAssets) !== '["btc","eth"]' || JSON.stringify(c.allowedHorizons) !== '["5m","15m"]') throw new Error('Invalid pilot market or freshness settings');
  return c;
}
function fresh(stamp, now, seconds) {const age = now - Date.parse(stamp); return Number.isFinite(age) && age >= 0 && age <= seconds * 1000;}
function dayET(at) {return new Intl.DateTimeFormat('en-CA', {timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit'}).format(new Date(at));}
function plan(snapshot, m, cfg, now = Date.now()) {
  validateConfig(cfg);
  if (snapshot.mode !== 'PAPER_RESEARCH' || snapshot.venue !== cfg.venue || snapshot.health !== 'OK' || !fresh(snapshot.collectedAt, now, cfg.maxSnapshotAgeSeconds)) throw new Error('Fresh healthy market snapshot required');
  if (!cfg.allowedAssets.includes(m.asset) || !cfg.allowedHorizons.includes(m.horizon) || !m.rulesVerified || !m.active || m.status !== 'MARKET_STATUS_OPEN' || !m.book?.usable ||
      Date.parse(m.startAt) > now || !(Date.parse(m.endAt) - now >= cfg.minimumRemainingSeconds * 1000)) throw new Error('Market is ineligible or too close to expiry');
  const valuations = [m.valuation, m.baseline, m.diagnostics?.ewma];
  if (valuations.some(v => !v || !Number.isFinite(v.pUp) || v.pUp < 0 || v.pUp > 1 || !fresh(v.sourceAt, now, cfg.maxSourceAgeSeconds) || !fresh(v.calculatedAt, now, cfg.maxSourceAgeSeconds)) ||
      !fresh(m.book.sourceAt, now, cfg.maxSourceAgeSeconds) || !fresh(m.book.receivedAt, now, cfg.maxSourceAgeSeconds)) throw new Error('Reference, forecast or order book is stale');
  const terms = Fees.terms(snapshot.config.feePolicy, now, m.listedFeeCoefficient);
  if (!terms.reviewed) throw new Error('Fee schedule needs review');
  const tick = m.orderPriceMinTickSize, step = m.minimumTradeQty;
  if (!(tick > 0 && tick <= .01) || !(step > 0 && step <= 1)) throw new Error('Verified order tick and quantity increments required');
  const proposals = [];
  for (const side of ['UP', 'DOWN']) {
    const probability = Math.min(...valuations.map(v => side === 'UP' ? v.pUp : 1 - v.pUp));
    const levels = side === 'UP' ? m.book.asks : m.book.bids.map(l => ({price: 1 - l.price, quantity: l.quantity}));
    let depth = 0;
    for (const level of levels) {
      if (!(level.price > 0 && level.price < 1 && level.quantity > 0)) continue;
      depth += level.quantity;
      const unit = level.price + terms.coefficient * level.price * (1 - level.price) + snapshot.config.slippageReserve;
      let quantity = Math.floor(Math.min(depth, cfg.maxTradeCostUsd / unit) / step + 1e-9) * step;
      if (!(quantity >= step)) continue;
      let fees = Fees.roundedFee([{price: level.price, quantity}], terms.coefficient);
      let maxCost = quantity * (level.price + snapshot.config.slippageReserve) + fees;
      // Fee rounding can exceed a dollar even when the unrounded size fits.
      // Reduce quantity rather than dropping an otherwise valid small order.
      while (quantity >= step && maxCost > cfg.maxTradeCostUsd + 1e-9) {
        quantity = Math.round((quantity - step) * 1e8) / 1e8;
        fees = Fees.roundedFee([{price: level.price, quantity}], terms.coefficient);
        maxCost = quantity * (level.price + snapshot.config.slippageReserve) + fees;
      }
      if (!(quantity >= step)) continue;
      const edge = probability - maxCost / quantity;
      if (maxCost > cfg.maxTradeCostUsd + 1e-9 || edge < cfg.minimumEdge) continue;
      const yesLimit = side === 'UP' ? level.price : 1 - level.price;
      if (Math.abs(yesLimit / tick - Math.round(yesLimit / tick)) > 1e-7) continue;
      const order = {marketSlug: m.slug, side: side === 'UP' ? 'BID' : 'ASK',
        price: {value: yesLimit.toFixed(8).replace(/0+$/, '').replace(/\.$/, ''), currency: 'USD'},
        quantity: quantity.toFixed(8).replace(/0+$/, '').replace(/\.$/, ''), time_in_force: 'TIME_IN_FORCE_IMMEDIATE_OR_CANCEL'};
      proposals.push({market: m.slug, asset: m.asset, horizon: m.horizon, side, quantity, maxCost, probability, edge, order,
        calculatedAt: new Date(now).toISOString(), endAt: m.endAt, feePolicy: terms.id,
        idempotencyKey: crypto.createHash('sha256').update('pilot-v1:' + m.slug).digest('hex')});
    }
  }
  if (!proposals.length) throw new Error('No qualifying conservative edge within the $1 cap');
  return proposals.sort((a, b) => b.edge - a.edge)[0];
}
function checkRisk(records, proposed, account, cfg, now = Date.now()) {
  validateConfig(cfg);
  const reasons = [];
  if (!Number.isFinite(proposed.maxCost) || proposed.maxCost <= 0 || proposed.maxCost > cfg.maxTradeCostUsd || !fresh(proposed.calculatedAt, now, cfg.maxSourceAgeSeconds)) reasons.push('Invalid or stale order plan');
  if (!account || !fresh(account.asOf, now, cfg.maxSourceAgeSeconds) || account.reconciled !== true || !Number.isFinite(account.availableCash) || account.availableCash < 0) reasons.push('Fresh reconciled account required');
  const orders = Object.values(records);
  if (orders.some(r => r.market === proposed.market)) reasons.push('Market already has a reserved intent');
  if (orders.some(r => ['RESERVED', 'UNKNOWN', 'HALTED'].includes(r.status))) reasons.push('Unreconciled intent blocks new orders');
  const outstanding = orders.filter(r => !['REJECTED', 'SETTLED'].includes(r.status)).reduce((s, r) => s + Math.max(r.maxCost, r.actualCost || 0), 0);
  const losses = orders.filter(r => r.status === 'SETTLED' && dayET(r.settledAt) === dayET(now)).reduce((s, r) => s + Math.max(0, -r.pnl), 0);
  if (outstanding + proposed.maxCost > Math.min(cfg.maxExposureUsd, cfg.bankrollUsd) + 1e-9) reasons.push('Combined BTC/ETH exposure cap');
  if (losses + outstanding + proposed.maxCost > cfg.dailyLossLimitUsd + 1e-9) reasons.push('Daily loss budget including outstanding risk');
  if (proposed.maxCost > Math.min(account?.availableCash ?? 0, cfg.bankrollUsd)) reasons.push('Insufficient allocated cash');
  return {ok: !reasons.length, reasons, outstanding, losses};
}
module.exports = {validateConfig, fresh, dayET, plan, checkRisk};
