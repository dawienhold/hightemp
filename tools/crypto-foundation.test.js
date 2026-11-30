'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const Fees = require('../scripts/crypto/fees');
const Experiments = require('../scripts/crypto/experiments');
const {run, cachedReader} = require('../scripts/crypto/runner');
const Risk = require('../scripts/crypto-live/risk');
const {authHeaders, createAdapter} = require('../scripts/crypto-live/adapter');
const {openJournal} = require('../scripts/crypto-live/journal');
const {inspect} = require('../scripts/crypto-live/preflight');
const cfg = require('../scripts/crypto/config.json');
const pilot = require('../scripts/crypto-live/config.json');
const now = Date.parse('2026-11-28T15:01:00Z'), iso = at => new Date(at).toISOString();
function fixture() {
  const valuation = {pUp: .8, sourceAt: iso(now - 1000), calculatedAt: iso(now)};
  const m = {slug: 'btc-test', asset: 'btc', horizon: '5m', rulesVerified: true, active: true, status: 'MARKET_STATUS_OPEN',
    startAt: iso(now - 60000), endAt: iso(now + 120000), minimumTradeQty: .01, orderPriceMinTickSize: .01,
    valuation, baseline: {...valuation, pUp: .78}, diagnostics: {ewma: {...valuation, pUp: .79}},
    book: {usable: true, sourceAt: iso(now - 1000), receivedAt: iso(now), asks: [{price: .5, quantity: 100}], bids: [{price: .49, quantity: 100}]}};
  return {mode: 'PAPER_RESEARCH', venue: 'POLYMARKET_US', health: 'OK', collectedAt: iso(now), config: cfg, markets: [m]};
}
function proposed(market = 'btc-test', cost = 1) {
  return {market, asset: 'btc', horizon: '5m', side: 'UP', quantity: 2, maxCost: cost,
    idempotencyKey: Risk.intentKey(market), calculatedAt: iso(now), endAt: iso(now + 120000),
    probability: .8, feePolicy: cfg.feePolicy.id, order: {marketSlug: market, side: 'BID', time_in_force: 'TIME_IN_FORCE_IMMEDIATE_OR_CANCEL',
      price: {value: '0.45', currency: 'USD'}, quantity: '2'}};
}
const account = {availableCash: 50, asOf: iso(now), reconciled: true};
test('API fee promotion expires at the Eastern boundary; rebates never discount trade cash', () => {
  const before = Fees.terms(cfg.feePolicy, Date.parse('2027-01-01T04:59:59.999Z'), .095);
  const after = Fees.terms(cfg.feePolicy, Date.parse('2027-01-01T05:00:00Z'), .095);
  assert.equal(before.coefficient, .0695); assert.equal(before.rebateRate, .7);
  assert.equal(after.coefficient, .11); assert.equal(after.rebateRate, 0); assert.equal(after.reviewed, false);
  const t = {fills: [{price: .5, quantity: 10}], fees: .18, totalCost: 5.28, status: 'SETTLED', payout: 10, pnl: 4.72};
  Fees.annotate(t, before); const s = Fees.summary([t]);
  assert.equal(t.totalCost, 5.28); assert.equal(t.pnl, 4.72); assert.ok(s.projectedPnlWithRebates > s.grossPnl);
  assert.ok(s.stressPnlWithoutRebates < s.grossPnl);
});
test('prospective variants begin empty without copying legacy wins and keep separate accounts', () => {
  const old = {market: 'old-win', pnl: 100, status: 'SETTLED'}, state = {trades: [old]};
  Experiments.initialize(state, cfg, iso(now));
  assert.equal(Object.keys(state.experiments.variants).length, 21);
  assert.ok(Object.values(state.experiments.variants).every(v => !v.trades.length));
  const trade = {side: 'UP', quantity: 10, totalCost: 3, fees: .1, fills: [{price: .28, quantity: 10}], edge: .2};
  const first = [{id: 'har-5', decision: {candidate: trade}}], later = [{...first[0]}];
  const m = {slug: 'new', asset: 'btc', horizon: '5m', endAt: iso(now + 60000), feeCoefficient: .0695};
  const events = Experiments.enter(state, m, first, later, now, cfg, iso(now), Fees.terms(cfg.feePolicy, now));
  assert.equal(events.length, 1); assert.equal(state.trades.length, 1);
  assert.equal(state.experiments.variants['har-5'].trades.length, 1);
  assert.equal(state.experiments.variants['ewma-5'].trades.length, 0);
  assert.equal(Experiments.enter(state, m, first, later, now, cfg, iso(now), Fees.terms(cfg.feePolicy, now)).length, 0);
  Experiments.settle(state, {...m, result: 1}, iso(now + 60000));
  assert.equal(state.experiments.variants['har-5'].trades[0].pnl, 7);
  assert.equal(state.trades[0], old);
});
test('continuous worker spaces completed scans without overlap and honors shutdown', async () => {
  let clock = 0, active = 0, maxActive = 0; const times = [];
  const result = await run({root: '.', durationSeconds: 60, intervalSeconds: 20, clock: () => clock,
    collectOnce: async () => {active++; maxActive = Math.max(active, maxActive); times.push(clock); clock += 5000; active--; return {};},
    sleep: async ms => {clock += ms;}});
  assert.equal(maxActive, 1); assert.deepEqual(times, [0, 20000, 40000]); assert.equal(result.samples, 3);
  const controller = new AbortController(); let calls = 0;
  await run({root: '.', signal: controller.signal, collectOnce: async () => {calls++; controller.abort(); return {};}});
  assert.equal(calls, 1);
});
test('runtime cache never returns a cached book or reference-second response', async () => {
  let calls = 0, time = now;
  const read = cachedReader(async () => ({id: ++calls}), () => time);
  const first = await read('/v1/asset-prices/history', {assets: 'crypto:btc', bucket: 'ASSET_PRICE_BUCKET_1M'});
  assert.equal((await read('/v1/asset-prices/history', {assets: 'crypto:btc', bucket: 'ASSET_PRICE_BUCKET_1M'})).id, first.id);
  assert.notEqual((await read('/v1/markets/test/book')).id, (await read('/v1/markets/test/book')).id);
  assert.notEqual((await read('/v1/asset-prices/history', {bucket: 'ASSET_PRICE_BUCKET_1S'})).id, (await read('/v1/asset-prices/history', {bucket: 'ASSET_PRICE_BUCKET_1S'})).id);
  time += 30000;
  assert.notEqual((await read('/v1/asset-prices/history', {assets: 'crypto:btc', bucket: 'ASSET_PRICE_BUCKET_1M'})).id, first.id);
});
test('pilot creates small IOC plans using conservative model probability and correct YES-book side', () => {
  const s = fixture(), up = Risk.plan(s, s.markets[0], pilot, now);
  assert.equal(up.probability, .78); assert.ok(up.maxCost <= 1); assert.equal(up.order.side, 'BID');
  assert.equal(up.order.time_in_force, 'TIME_IN_FORCE_IMMEDIATE_OR_CANCEL');
  const m = s.markets[0]; for (const v of [m.valuation, m.baseline, m.diagnostics.ewma]) v.pUp = .1;
  const down = Risk.plan(s, m, pilot, now);
  assert.equal(down.side, 'DOWN'); assert.equal(down.order.side, 'ASK'); assert.equal(down.order.price.value, '0.49');
});
test('pilot rejects stale data, missing increments, expired fees, noncurrent markets and live configuration', () => {
  let s = fixture(); assert.throws(() => Risk.plan(s, s.markets[0], pilot, now + 6000), /Fresh healthy/);
  s = fixture(); s.markets[0].baseline.sourceAt = iso(now - 3000);
  assert.throws(() => Risk.plan(s, s.markets[0], pilot, now), /stale/);
  s = fixture(); s.markets[0].minimumTradeQty = null;
  assert.throws(() => Risk.plan(s, s.markets[0], pilot, now), /increments/);
  s = fixture(); s.config = {...cfg, feePolicy: {...cfg.feePolicy, expiresAt: iso(now - 1)}};
  assert.throws(() => Risk.plan(s, s.markets[0], pilot, now), /Fee schedule/);
  s = fixture(); s.markets[0].startAt = iso(now + 1);
  assert.throws(() => Risk.plan(s, s.markets[0], pilot, now), /ineligible/);
  assert.throws(() => Risk.validateConfig({...pilot, orderSubmissionEnabled: true}), /preview-only/);
  assert.throws(() => Risk.validateConfig({...pilot, maxTradeCostUsd: 2}), /pilot cap/);
});
test('combined exposure and daily worst-case budget apply across assets and horizons', () => {
  const filled = i => ({...proposed('m' + i), status: 'FILLED', actualCost: .9});
  const records = {a: filled(1), b: {...filled(2), asset: 'eth'}, c: filled(3)};
  assert.equal(Risk.checkRisk(records, proposed('next'), account, pilot, now).ok, false);
  const done = {status: 'SETTLED', pnl: -4, settledAt: iso(now)};
  const loss = Risk.checkRisk({done, open: filled(1)}, proposed('next'), account, pilot, now);
  assert.ok(loss.reasons.includes('Daily loss budget including outstanding risk'));
  assert.equal(Risk.checkRisk({done}, proposed('next'), account, pilot, now).ok, true);
  assert.equal(Risk.checkRisk({}, proposed(), {...account, reconciled: false}, pilot, now).ok, false);
  assert.equal(Risk.checkRisk({}, proposed(), {...account, asOf: iso(now - 3000)}, pilot, now).ok, false);
  assert.equal(Risk.dayET('2026-11-29T04:59:59Z'), '2026-11-28');
  assert.equal(Risk.dayET('2026-11-29T05:00:00Z'), '2026-11-29');
});
test('persistent reservations survive restart and unknown outcomes prevent duplicate orders', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crypto-journal-')); t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  let journal = openJournal(dir); journal.reserve(proposed(), account, pilot, now);
  assert.throws(() => openJournal(dir), /EEXIST/);
  journal.unknown(Risk.intentKey('btc-test')); journal.close(); journal = openJournal(dir);
  assert.equal(journal.records[Risk.intentKey('btc-test')].status, 'UNKNOWN');
  assert.throws(() => journal.reserve(proposed('eth-test'), account, pilot, now), /Unreconciled/);
  journal.reconcile(Risk.intentKey('btc-test'), {status: 'CANCELED', orderId: 'exchange-1', filledQuantity: 1, actualCost: .4, maxCost: 100});
  assert.equal(journal.records[Risk.intentKey('btc-test')].maxCost, 1);
  assert.equal(Risk.checkRisk(journal.records, proposed('other'), account, pilot, now).outstanding, .4);
  journal.settle(Risk.intentKey('btc-test'), 'btc-test', 0, iso(now));
  assert.equal(journal.records[Risk.intentKey('btc-test')].pnl, -.4);
  assert.throws(() => journal.reserve(proposed(), account, pilot, now), /already/);
  journal.close(); journal = openJournal(dir); assert.equal(journal.records[Risk.intentKey('btc-test')].status, 'SETTLED'); journal.close();
});
test('invalid reconciliation and incomplete journals fail closed without resetting records', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crypto-bad-journal-')); t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const journal = openJournal(dir); journal.reserve(proposed(), account, pilot, now);
  journal.reconcile(Risk.intentKey('btc-test'), {status: 'PARTIAL', orderId: 'one', filledQuantity: 1, actualCost: .5});
  assert.throws(() => journal.reconcile(Risk.intentKey('btc-test'), {status: 'PARTIAL', orderId: 'one', filledQuantity: .5, actualCost: .2}), /regressive/);
  assert.throws(() => journal.settle(Risk.intentKey('btc-test'), 'wrong', 1, iso(now)), /settlement/);
  journal.reconcile(Risk.intentKey('btc-test'), {status: 'FILLED', orderId: 'one', filledQuantity: 2, actualCost: 1.1});
  assert.equal(journal.records[Risk.intentKey('btc-test')].status, 'HALTED'); journal.close();
  const file = path.join(dir, 'orders.jsonl'); fs.appendFileSync(file, '{');
  assert.throws(() => openJournal(dir), /Incomplete journal/); assert.ok(fs.readFileSync(file, 'utf8').endsWith('{'));
});
test('US request signature verifies against the documented timestamp + method + path payload', () => {
  const {privateKey, publicKey} = crypto.generateKeyPairSync('ed25519');
  const seed = privateKey.export({format: 'der', type: 'pkcs8'}).subarray(-32).toString('base64');
  const headers = authHeaders('test-key', seed, 'GET', '/v1/account/balances', now);
  assert.ok(crypto.verify(null, Buffer.from(String(now) + 'GET/v1/account/balances'), publicKey, Buffer.from(headers['X-PM-Signature'], 'base64')));
});
test('preview adapter refuses every money-moving route before credentials or network access', async () => {
  let calls = 0; const adapter = createAdapter({transport: async () => {calls++;}});
  for (const route of ['/v1/orders', '/v2/orders', '/v1/order/one/cancel', '/v1/withdraw']) await assert.rejects(adapter.request('POST', route), /preview-only/);
  await assert.rejects(adapter.submit({}), /not implemented/); assert.equal(calls, 0);
});
test('offline readiness never exposes credential values or claims live/account validation', () => {
  const result = inspect(fixture(), now, {POLYMARKET_KEY_ID: 'not-a-real-key', POLYMARKET_SECRET_KEY: 'never-log-this'});
  assert.equal(result.credentialsConfigured, true); assert.equal(result.readyForLiveTrading, false);
  assert.equal(result.accountReconciled, false); assert.equal(result.orderSubmissionEnabled, false);
  assert.ok(!JSON.stringify(result).includes('never-log-this')); assert.equal(result.plans.length, 1);
});

test('paper fees use the half-even cumulative cap, including exact half-cent ties', () => {
  const fee = (qty, coef) => Fees.roundedFee([{price: .5, quantity: qty}], coef);
  assert.equal(fee(1, .02), 0);
  assert.equal(fee(1, .1), .02);
  assert.equal(fee(1, .14), .04);
  assert.equal(fee(100, .0695), 1.74);
  assert.equal(Fees.roundedFee([{price: .1, quantity: 100}], .0695), .63);
});

test('cached incomplete minute bars are requested again when a new minute closes', async () => {
  let count = 0, clock = now - 3000;
  const read = cachedReader(async () => ++count, () => clock);
  const query = () => ({assets: 'crypto:btc', bucket: 'ASSET_PRICE_BUCKET_1M', to: Math.floor(clock / 1000)});
  assert.equal(await read('/v1/asset-prices/history', query()), 1);
  clock += 5000;
  assert.equal(await read('/v1/asset-prices/history', query()), 2);
});

test('v2 plans generate a wrapped v1 preview with YES price and correct intent', async () => {
  const captures = [];
  const adapter = createAdapter({keyId: 'fixture', secretKey: Buffer.alloc(32).toString('base64'),
    transport: async (url, options) => {captures.push([url, JSON.parse(options.body)]); return new Response('{}');}});
  const s = fixture(), m = s.markets[0];
  for (const probability of [.8, .1]) {
    for (const val of [m.valuation, m.baseline, m.diagnostics.ewma]) val.pUp = probability;
    const {order} = Risk.plan(s, m, pilot, now);
    await adapter.preview(order);
    const [url, body] = captures.at(-1);
    assert.equal(url, 'https://api.polymarket.us/v1/order/preview');
    assert.deepEqual(body, {request: {marketSlug: m.slug, type: 'ORDER_TYPE_LIMIT', price: order.price,
      intent: probability === .8 ? 'ORDER_INTENT_BUY_LONG' : 'ORDER_INTENT_BUY_SHORT', quantity: Number(order.quantity),
      tif: 'TIME_IN_FORCE_IMMEDIATE_OR_CANCEL', manualOrderIndicator: 'MANUAL_ORDER_INDICATOR_AUTOMATIC'}});
  }
});

test('reservation rejects underfunded or inconsistent plans and accepts an authentic sized plan', () => {
  const s = fixture(), p = Risk.plan(s, s.markets[0], pilot, now);
  assert.equal(Risk.checkRisk({}, p, account, pilot, now).ok, true);
  for (const invalid of [{...p, maxCost: .001}, {...p, endAt: iso(now)}, {...p, side: 'DOWN'},
    {...p, order: {...p.order, quantity: '999'}}, {...p, probability: 0}]) {
    assert.equal(Risk.checkRisk({}, invalid, account, pilot, now).ok, false);
  }
  s.markets[0].minimumTradeQty = 1e-10;
  assert.throws(() => Risk.plan(s, s.markets[0], pilot, now), /increments/);
});

test('terminal fills cannot be reopened and a zero-fill cancellation releases exposure', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crypto-final-'));
  const j = openJournal(dir), p = proposed(), key = p.idempotencyKey;
  t.after(() => {j.close(); fs.rmSync(dir, {recursive: true, force: true});});
  j.reserve(p, account, pilot, now);
  assert.throws(() => j.reconcile(key, {status: 'FILLED', orderId: '1', filledQuantity: 1, actualCost: .4}), /Invalid/);
  j.reconcile(key, {status: 'CANCELED', orderId: '1', filledQuantity: 0, actualCost: 0});
  assert.throws(() => j.unknown(key), /final/);
  assert.equal(Risk.checkRisk(j.records, proposed('next'), account, pilot, now).outstanding, 0);
});
function experimentQuotes(m, at, up = .80, book = m.book) {
  const value = {pUp: up, pDown: 1 - up, sourceAt: iso(at)};
  return Experiments.decisions(m, {...book, sourceAt: iso(at)}, {har: value, ewma: value, baseline: value},
    {status: 'PROVISIONAL'}, at, cfg);
}
test('upgrade adds fresh comparison accounts once and preserves the nine existing ledgers', () => {
  const trades = [{market: 'old', pnl: 1, status: 'SETTLED'}], at = iso(now - 60000);
  const legacy = Object.fromEntries(Experiments.definitions(cfg).filter(d => !d.group).map(d => [d.id, {...d, startedAt: at, trades}]));
  const state = {experiments: {cohort: Experiments.COHORT, startedAt: at, variants: legacy}};
  Experiments.initialize(state, cfg, iso(now));
  Experiments.initialize(state, cfg, iso(now + 60000));
  for (const v of Object.values(state.experiments.variants)) {
    assert.equal(v.startedAt, v.group ? iso(now) : at);
    assert.deepEqual(v.trades, v.group ? [] : trades);
  }
});
test('the BTC delay requires a fresh first signal at or after 60s, with later re-entry possible', () => {
  const m = {...fixture().markets[0], horizon: '15m', startAt: iso(now - 60000), feeCoefficient: .0695};
  const state = {trades: []}; Experiments.initialize(state, cfg, iso(now - 60000));
  const later = experimentQuotes(m, now + 2500);
  const accounts = state.experiments.variants;
  const early = experimentQuotes(m, now - 1);
  assert.ok(!early.some(d => d.group === 'paired5'));
  const enter = (first, at) => Experiments.enter(state, m, first, later, now + 2500, cfg, iso(at), Fees.terms(cfg.feePolicy, now));
  enter(early, now - 1);
  assert.equal(accounts['btc-15m-har-5'].trades.length, 1);
  assert.equal(accounts['btc-15m-har-8'].trades.length, 1);
  assert.equal(accounts['btc-15m-har-5-after-60s'].trades.length, 0);
  enter(experimentQuotes(m, now), now);
  enter(experimentQuotes(m, now), now);
  assert.deepEqual(accounts['btc-15m-har-5-after-60s'].trades.map(t => t.signalAt), [iso(now)]);
  assert.ok(!experimentQuotes({...m, asset: 'eth'}, now).some(d => d.group));
});
test('matched five-minute buys use both directions, depth and costs at confirmation and settle independently', () => {
  for (const [asset, p, expectedSide] of [['btc', .80, 'UP'], ['eth', .10, 'DOWN']]) {
    const m = {...fixture().markets[0], asset, horizon: '5m', feeCoefficient: .0695};
    const state = {trades: []}; Experiments.initialize(state, cfg, iso(now));
    const terms = Fees.terms(cfg.feePolicy, now);
    const later = {...m.book, asks: [{price: .55, quantity: 10}], bids: [{price: .48, quantity: .90}, {price: .47, quantity: .25}]};
    const select = rows => rows.filter(d => d.group === 'paired5');
    const first = select(experimentQuotes(m, now, p));
    const next = select(experimentQuotes(m, now + 2500, p, later));
    const enter = (rows, limits = cfg) => Experiments.enter(state, m, first, rows, now + 2500, limits, iso(now), terms);
    assert.equal(enter(select(experimentQuotes(m, now + 2500, 1 - p, later))).length, 0);
    assert.equal(enter(select(experimentQuotes(m, now + 2500, p, {...later, bids: []}))).length, 0);
    // Only one leg fits the cap. Neither portfolio receives a trade.
    const costs = next.map(d => d.decision.candidate.totalCost);
    enter(next, {...cfg, paperMaxExposureUsd: (costs[0] + costs[1]) / 2});
    assert.ok(Object.values(state.experiments.variants).every(v => v.trades.length === 0));
    const events = enter(next); assert.equal(events.length, 2); assert.equal(enter(next).length, 0);
    const [fwd, inv] = events.map(e => e.trade);
    assert.equal(fwd.side, expectedSide); assert.notEqual(inv.side, fwd.side); assert.equal(inv.signalSide, fwd.side);
    assert.equal(fwd.pairId, inv.pairId); assert.equal(fwd.enteredAt, inv.enteredAt);
    assert.equal(fwd.quantity, 1.15); assert.equal(inv.quantity, fwd.quantity);
    assert.equal(inv.signalMinimumEdge, .02); assert.equal(inv.entryMinimumEdge, null); assert.ok(inv.edge < 0);
    const up = fwd.side === 'UP' ? fwd : inv, down = fwd.side === 'DOWN' ? fwd : inv;
    assert.equal(up.averagePrice, .55); assert.deepEqual(down.fills, [{price: .52, quantity: .9}, {price: .53, quantity: .25}]);
    assert.ok(inv.fees > 0 && fwd.fees > 0);
    Experiments.settle(state, {...m, result: 1}, iso(now + 120000));
    assert.ok(Math.abs(up.pnl - (up.quantity - up.totalCost)) < 1e-12);
    assert.equal(down.pnl, -down.totalCost);
    assert.ok(fwd.pnl + inv.pnl < 0);
    const summary = Experiments.summary(state, cfg).variants.find(v => v.id === inv.strategyId);
    assert.equal(summary.extraTwoCentPnl, inv.pnl - .02 * inv.quantity);
  }
});
test('60-second Bitcoin comparison blends current two-sided odds and still buys at confirmed executable prices', () => {
  const m = {...fixture().markets[0], horizon: '15m', feeCoefficient: .0695};
  const state = {trades: []}, terms = Fees.terms(cfg.feePolicy, now);
  const ledger = Experiments.initialize(state, cfg, iso(now)).variants;
  const blend = 'btc-15m-odds-blend', control = 'btc-15m-odds-control';
  const book = (bid, ask) => ({...m.book, bids: [{price: bid, quantity: 10}], asks: [{price: ask, quantity: 10}]});
  const quotes = (at, up, b) => experimentQuotes(m, at, up, b).filter(d => [blend, control].includes(d.id));
  const arm = (rows, id) => rows.find(r => r.id === id);
  const enter = (first, later) => Experiments.enter(state, m, first, later, now + 2500, cfg, iso(now), terms);
  assert.equal(ledger[control].startedAt, ledger[blend].startedAt);
  const early = quotes(now - 1, .85, book(.44, .50));
  const initial = quotes(now, .85, book(.44, .50));
  const changed = quotes(now + 2500, .70, book(.45, .55));
  assert.ok(arm(changed, control).decision.candidate);
  assert.equal(arm(changed, blend).decision.candidate, null);
  assert.equal(arm(quotes(now, .85, {...m.book, bids: []}), blend).decision.candidate, null);
  assert.equal(arm(quotes(now, .85, {...m.book, usable: false}), blend).decision.candidate, null);
  assert.equal(arm(quotes(now, .10, book(.45, .55)), blend).decision.candidate.side, 'DOWN');
  assert.equal(enter(early, initial).length, 0);
  assert.deepEqual(enter(initial, changed).map(e => e.strategyId), [control]);
  const confirmed = quotes(now + 2500, .82, book(.48, .52));
  assert.deepEqual(enter(initial, confirmed).map(e => e.strategyId), [blend]);
  const t = ledger[blend].trades[0];
  assert.ok(Math.abs(t.initialPricingInputs.midpoint - .47) < 1e-10);
  assert.equal(t.confirmedPricingInputs.midpoint, .50);
  assert.equal(t.confirmedPricingInputs.harPUp, .82);
  assert.ok(Math.abs(t.probabilityAtExecution - .66) < 1e-10);
  assert.equal(t.averagePrice, .52);
  assert.ok(t.totalCost > t.quantity * t.averagePrice);
  assert.equal(enter(initial, confirmed).length, 0);
  Experiments.settle(state, {...m, result: 1}, iso(now + 120000));
  assert.equal(t.pnl, t.quantity - t.totalCost);
});
test('eight-minute accounts require a fresh initial signal and the weakest forecast for each side', () => {
  const m = {...fixture().markets[0], horizon: '15m', startAt: iso(now - 480000), endAt: iso(now + 420000), feeCoefficient: .0695};
  const accounts = Experiments.initialize({trades: []}, cfg, iso(now)).variants;
  const id = 'btc-15m-timing-agreement';
  const get = (at, ps) => {
    const values = Object.fromEntries(['har', 'ewma', 'baseline'].map((model, i) =>
      [model, ps[i] == null ? null : {pUp: ps[i], pDown: 1 - ps[i], sourceAt: iso(at)}]));
    return Experiments.decisions(m, {...m.book, sourceAt: iso(at)}, values, {status: 'PROVISIONAL'}, at, cfg);
  };
  const find = (rows, name = id) => rows.find(d => d.id === name);
  const early = get(now - 1, [.85, .8, .75]), up = get(now, [.85, .8, .75]);
  assert.equal(find(early).decision.candidate, null);
  assert.ok(find(early, 'btc-15m-timing-control').decision.candidate);
  assert.equal(accounts[id].startedAt, accounts['btc-15m-timing-control'].startedAt);
  assert.equal(find(up).decision.candidate.probabilityAtSignal, .75);
  assert.equal(find(get(now, [.20, .35, .1])).decision.candidate.probabilityAtSignal, .65);
  assert.equal(find(get(now, [.85, .45, .5])).decision.candidate, null);
  assert.equal(find(get(now, [.85, .80, null])).decision.candidate, null);
  const state = {experiments: {variants: accounts}};
  const enter = (a, b) => Experiments.enter(state, m, [find(a)], [find(b)], now + 3000, cfg, iso(now), Fees.terms(cfg.feePolicy, now));
  assert.equal(enter(early, up).length, 0);
  assert.equal(enter(up, get(now + 3000, [.85, .45, .5])).length, 0);
  assert.equal(enter(up, get(now + 3000, [.77, .75, .70]))[0].trade.confirmedPricingInputs.baseline, .70);
});
