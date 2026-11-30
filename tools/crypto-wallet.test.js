'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const {WALLET, signalFrom, quote, settlement, watch} = require('../scripts/crypto/wallet-paper');

const base = 1795999500;
function fill(time = base + 20) {
  return {slug: 'btc-updown-15m-' + base, proxy_wallet: WALLET, side: 'BUY', condition_id: '0x' + 'a'.repeat(64),
    transaction_hash: '0x' + 'b'.repeat(64), token_id: '123', outcome: 'Down', outcome_index: 1,
    price: .51, size: 12, timestamp: time};
}
const s = signalFrom(fill(), (base + 21) * 1000);
const now = s.seenAt + 500;
const market = {slug: s.slug, active: true, closed: false, acceptingOrders: true, conditionId: s.condition,
  endDate: new Date(s.end).toISOString(), outcomes: '["Up","Down"]', clobTokenIds: '["122","123"]',
  feesEnabled: true, feeSchedule: {rate: .05, exponent: 1}};
const book = {asset_id: s.token, market: s.condition, timestamp: String(now), min_order_size: '5',
  asks: [{price: '.53', size: '20'}, {price: '.51', size: '6'}, {price: '.50', size: '4'}]};
const account = {pnl: 0, exposure: 0};
test('copy requires exact live outcome, fresh post-detection liquidity, costs and risk limits', () => {
  const q = (b = book, m = market, t = now, a = account) => quote(s, m, b, t, a);
  const buy = q();
  assert.equal(buy.kind, 'BUY'); assert.equal(buy.quantity, 10); assert.equal(buy.averagePrice, .506);
  assert.ok(buy.totalCost > 5.16); assert.equal(buy.bestAsk, .50);
  assert.equal(q({...book, asset_id: '122'}).kind, 'SKIP');
  assert.equal(q(book, {...market, acceptingOrders: false}).kind, 'SKIP');
  assert.equal(q(book, {...market, feeSchedule: null}).reason, 'unverified fee');
  assert.equal(q({...book, timestamp: s.seenAt - 1}).reason, 'awaiting post-detection book');
  assert.equal(q({...book, asks: [{price: '.52', size: '100'}]}).reason, 'price moved');
  assert.equal(q({...book, asks: [{price: '.50', size: '4'}]}).reason, 'insufficient depth at limit');
  assert.equal(q(book, market, now + 18000).reason, 'stale fill');
  assert.equal(q(book, market, now, {exposure: 28, pnl: 0}).kind, 'SKIP');
  assert.equal(q({...book, min_order_size: '11'}).kind, 'SKIP');
  assert.equal(signalFrom({...fill(), proxy_wallet: 'different'}, now), null);
  assert.equal(signalFrom({...fill(), slug: 'unrelated'}, now), null);
  const r = {condition_id: s.condition, status: 'resolved', payouts: [0, 1000000]};
  assert.equal(settlement({...s, ...buy}, r, now), null);
  assert.equal(settlement({...s, ...buy}, {...r, status: 'pending'}, s.end), null);
  assert.equal(settlement({...s, ...buy}, r, s.end).pnl, 10 - buy.totalCost);
});
test('watcher seeds history, deduplicates repeats, persists, settles and recovers after restart', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wallet-test-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const dir = path.join(root, 'docs/data/crypto'), log = path.join(dir, 'wallet-paper.jsonl');
  let tick = (base + 10) * 1000;
  const rows = () => [{...fill(), transaction_hash: '0x' + 'c'.repeat(64), side: 'SELL'}, fill(), fill()];
  async function session(restart) {
    const ac = new AbortController();
    let polls = 0;
    const read = async url => {
      if (url.includes('/trades?')) {
        polls++;
        if (!restart) tick = Math.max(tick, (base + 10 + polls * 5) * 1000);
        if (polls >= 4) {ac.abort();return {data: []};}
        return {data: polls === 1 && !restart ? [fill(base + 9)] : rows()};
      }
      if (url.includes('/book?')) return {...book, timestamp: tick};
      if (url.includes('/markets/slug/')) return market;
      if (url.includes('/resolutions?')) return {data: [{condition_id: s.condition, status: 'resolved', payouts: [0, 1000000]}]};
      throw new Error('unexpected route');
    };
    const pause = (ms, _, opts) => delay(ms < 100 ? 1 : 15, undefined, opts);
    await watch({root, signal: ac.signal, read, clock: () => tick, pause});
  }
  await session(false);
  const first = fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(first.map(x => x.kind).sort(), ['BUY','SKIP']);
  assert.ok(!first.some(x => x.sourceAt < (base + 10) * 1000));
  fs.appendFileSync(log, '{"incomplete":'); tick = s.end + 1000;
  await session(true);
  const result = JSON.parse(fs.readFileSync(path.join(dir, 'wallet-status.json')));
  assert.equal(result.settled, 1); assert.equal(result.open, 0); assert.equal(result.buys, 1);
  assert.ok(result.extraTwoCentPnl < result.pnl);
  assert.equal(fs.readFileSync(log, 'utf8').trim().split('\n').length, 3);
});
