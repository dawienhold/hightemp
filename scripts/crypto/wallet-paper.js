'use strict';
// International public data only. This strategy follows entries and holds to resolution.
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const {setTimeout: sleep} = require('node:timers/promises');
const {createHash} = require('node:crypto');

const WALLET = '0x3c58ef422754ff22c7e806336feba0064d8b776b';
const DATA = 'https://data-api.polymarket.com/v2/';
const GAMMA = 'https://gamma-api.polymarket.com/markets/slug/';
const BOOK = 'https://clob.polymarket.com/book?token_id=';
const policy = Object.freeze({bankroll: 1000, exposureLimit: 30, shares: 10, reservePerShare: .01,
  maxFillAgeMs: 15000, maxBookAgeMs: 5000, minimumRemainingMs: 20000});
const iso = t => new Date(t).toISOString();
const skip = reason => ({kind: 'SKIP', reason});
function signalFrom(row, seenAt) {
  const m = /^(btc|eth|sol|xrp)-updown-(5|15)m-(\d{10})$/.exec(row.slug);
  if (!m || row.proxy_wallet?.toLowerCase() !== WALLET) return null;
  const {token_id: token, condition_id: condition, transaction_hash: hash, outcome_index: index} = row;
  if (!/^\d+$/.test(token) || !/^0x[\da-f]{64}$/i.test(condition) || !/^0x[\da-f]{64}$/i.test(hash) ||
      ![0, 1].includes(index) || !['Up', 'Down'].includes(row.outcome) || !['BUY', 'SELL'].includes(row.side) ||
      !(row.price > 0 && row.price < 1 && Number.isFinite(row.size) && row.size > 0) || !Number.isSafeInteger(row.timestamp)) return null;
  const start = Number(m[3]) * 1000;
  const key = createHash('sha256').update(JSON.stringify([hash, condition, token, row.side, row.price, row.size, row.timestamp, row.log_index ?? null])).digest('hex');
  return {key, slug: row.slug, condition, token, index, outcome: row.outcome, side: row.side, transaction: hash,
    sourcePrice: +row.price, sourceSize: row.size, sourceAt: row.timestamp * 1000, seenAt, end: start + Number(m[2]) * 60000,
    start, detectionMs: seenAt - row.timestamp * 1000};
}
function quote(s, market, book, at, account) {
  if (at - s.sourceAt > policy.maxFillAgeMs || at < s.sourceAt || s.sourceAt < s.start) return skip('stale fill');
  if (s.end - at < policy.minimumRemainingMs) return skip('near expiry');
  function list(x) {return typeof x === 'string' ? JSON.parse(x) : x;}
  if (market?.slug !== s.slug || market.conditionId !== s.condition || Date.parse(market.endDate) !== s.end ||
      market.active !== true || market.closed !== false || market.acceptingOrders !== true ||
      list(market.clobTokenIds)?.[s.index] !== s.token || list(market.outcomes)?.[s.index] !== s.outcome ||
      book?.asset_id !== s.token || book.market !== s.condition) return skip('market mismatch or closed');
  const rate = market.feesEnabled === false ? 0 : market.feesEnabled === true && market.feeSchedule?.exponent === 1 ? market.feeSchedule.rate : null;
  if (!Number.isFinite(rate) || rate < 0 || rate > 1) return skip('unverified fee');
  const stamp = Number(book.timestamp), bookAt = stamp < 1e11 ? stamp * 1000 : stamp;
  if (!Number.isFinite(bookAt) || bookAt < s.sourceAt || bookAt > at + 1000 || at - bookAt > policy.maxBookAgeMs) return skip('stale book');
  if (bookAt < s.seenAt) return {...skip('awaiting post-detection book'), bookAt, quotedAt: at};
  const asks = (book.asks || []).map(l => ({price: +l.price, size: +l.size})).sort((a, b) => a.price - b.price);
  if (!asks.length || asks.some(l => !(l.price > 0 && l.price < 1 && Number.isFinite(l.size) && l.size > 0))) return skip('missing asks');
  const bestAsk = asks[0].price, details = {bestAsk, bookAt, quotedAt: at};
  function reject(reason) {return {...skip(reason), ...details};}
  if (bestAsk > s.sourcePrice + 1e-10) return reject('price moved');
  const quantity = Math.floor(Math.min(policy.shares, s.sourceSize) * 100) / 100;
  if (!(+book.min_order_size > 0 && quantity >= +book.min_order_size)) return reject('below minimum size');
  let left = quantity, cost = 0, fees = 0;
  const levels = [];
  for (const l of asks) {
    if (l.price > s.sourcePrice + 1e-10) break;
    const take = Math.min(left, l.size);
    cost += take * l.price;
    fees += take * rate * l.price * (1 - l.price);
    levels.push({price: l.price, quantity: take}); left -= take;
    if (left < 1e-8) break;
  }
  if (left >= 1e-8) return reject('insufficient depth at limit');
  if (cost < 1 - 1e-8) return reject('below $1 notional');
  fees = Math.ceil(fees * 1e5 - 1e-9) / 1e5;
  const totalCost = cost + fees + quantity * policy.reservePerShare;
  if (totalCost >= quantity) return reject('cost exceeds possible payout');
  if (account.exposure + totalCost > Math.min(policy.exposureLimit, policy.bankroll + account.pnl)) return reject('paper exposure or cash limit');
  return {kind: 'BUY', ...details, levels, quantity, averagePrice: cost / quantity, feeRate: rate, fees, totalCost};
}
function accountState() {
  return {open: new Map(), observed: 0, buySignals: 0, detectionMsTotal: 0, buys: 0, settled: 0, wins: 0, bestPnl: 0, pnl: 0, settledQuantity: 0, exposure: 0, skips: {}, recent: []};
}
function apply(a, e) {
  if (e.kind === 'SETTLE') {
    const position = a.open.get(e.condition);
    if (!position) throw new Error('Wallet journal settlement has no open purchase');
    a.open.delete(e.condition); a.settled++; a.exposure -= position.totalCost;
    a.pnl += e.pnl; a.bestPnl = Math.max(a.bestPnl, e.pnl); a.wins += Number(e.pnl > 0); a.settledQuantity += position.quantity;
  } else {
    a.observed++;
    if (e.side === 'BUY') {a.buySignals++; a.detectionMsTotal += Math.max(0, e.detectionMs);}
    if (e.kind === 'BUY') {
      if (a.open.has(e.condition)) throw new Error('Duplicate wallet journal purchase');
      a.open.set(e.condition, e); a.exposure += e.totalCost; a.buys++;
    } else if (e.kind === 'SKIP') a.skips[e.reason] = (a.skips[e.reason] || 0) + 1;
    else throw new Error('Unknown wallet journal event');
  }
  a.recent.unshift(e); if (a.recent.length > 12) a.recent.pop();
}
function settlement(s, result, at) {
  const p = result?.payouts;
  if (at < s.end || result?.condition_id !== s.condition || result.status !== 'resolved' ||
      !Array.isArray(p) || p.length !== 2 || !p.every(Number.isSafeInteger) ||
      p.some(n => n < 0) || p[0] + p[1] !== 1000000) return null;
  const payout = s.quantity * p[s.index] / 1000000;
  return {kind: 'SETTLE', condition: s.condition, slug: s.slug, key: s.key, outcome: s.outcome, settledAt: at,
    payouts: p, payout, quantity: s.quantity, pnl: payout - s.totalCost};
}
async function readPublic(url, signal) {
  const response = await fetch(url, {signal: AbortSignal.any([signal, AbortSignal.timeout(4500)]),
    cache: 'no-store', redirect: 'error', headers: {Accept: 'application/json', 'User-Agent': 'HighTemp-PaperResearch/0.6'}});
  if (!response.ok) {
    const err = new Error('Public API HTTP ' + response.status);
    const retry = response.headers.get('retry-after');
    err.retryMs = retry ? (Number.isFinite(+retry) ? +retry * 1000 : Date.parse(retry) - Date.now()) : 0;
    throw err;
  }
  return response.json();
}
// An event becomes committed when its final newline has reached the journal.
async function restore(file, a) {
  // Windows append-only handles cannot truncate an interrupted final record.
  const handle = fs.openSync(file, fs.constants.O_CREAT | fs.constants.O_RDWR, 0o600);
  try {
    let end = fs.fstatSync(handle).size;
    const buf = Buffer.alloc(4096);
    while (end > 0) {
      const start = Math.max(end - buf.length, 0);
      const size = fs.readSync(handle, buf, 0, end - start, start);
      const newline = buf.subarray(0, size).lastIndexOf(10);
      if (newline >= 0) {end = start + newline + 1; break;}
      end = start;
    }
    if (end !== fs.fstatSync(handle).size) fs.ftruncateSync(handle, end);
  } finally {fs.closeSync(handle);}
  const lines = readline.createInterface({input: fs.createReadStream(file), crlfDelay: Infinity});
  for await (const line of lines) apply(a, JSON.parse(line));
}
async function watch({root, signal, read = readPublic, clock = Date.now, pause = sleep}) {
  const dir = path.join(root, 'docs/data/crypto');
  fs.mkdirSync(dir, {recursive: true});
  const file = path.join(dir, 'wallet-paper.jsonl'), status = path.join(dir, 'wallet-status.json');
  const a = accountState();
  await restore(file, a);
  const began = clock(), seen = new Map(), queue = [];
  let primed = false, polls = 0, errors = 0, gaps = 0, lastPoll = null, lastStatus = 0, newestFill = null, feedError = null, settlementError = null;
  function record(e) {
    fs.appendFileSync(file, JSON.stringify(e) + '\n', {flush: true}); apply(a, e);
  }
  function snapshot() {
    const {open, ...metrics} = a;
    const data = {wallet: WALLET, mode: 'PAPER_RESEARCH', policy, sessionAt: iso(began), at: iso(clock()), lastPoll, newestFill, polls, gaps, errors,
      feedError, settlementError, queued: queue.length, open: open.size, ...metrics, extraTwoCentPnl: a.pnl - .02 * a.settledQuantity};
    fs.writeFileSync(status + '.tmp', JSON.stringify(data)); fs.renameSync(status + '.tmp', status); lastStatus = clock();
  }
  async function poll() {
    let cursor = '', page = 0;
    const cutoff = lastPoll ? Date.parse(lastPoll) - 60000 : began;
    const found = [];
    do {
      const url = DATA + 'trades?user=' + WALLET + '&limit=100&taker_only=false' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
      const batch = await read(url, signal);
      if (!Array.isArray(batch?.data)) throw new Error('Unexpected wallet feed format');
      const at = clock();
      const newest = batch.data[0]?.timestamp;
      if (Number.isSafeInteger(newest)) newestFill = Math.max(newestFill || 0, newest * 1000);
      for (const row of batch.data) {
        const s = signalFrom(row, at);
        if (s && s.sourceAt > began && at - s.sourceAt < 86400000 && !seen.has(s.key)) found.push(s);
      }
      cursor = batch.pagination?.next_cursor;
      if (!primed || !batch.data.length || batch.data.at(-1).timestamp * 1000 < cutoff) break;
      if (++page >= 5 && cursor) {gaps++; break;}
    } while (cursor && !signal.aborted);
    if (signal.aborted) return;
    for (const s of found.sort((x, y) => x.sourceAt - y.sourceAt)) {
      if (seen.has(s.key)) continue;
      // Keep every row still on the latest pages deduplicated, even on a quiet day.
      seen.set(s.key, clock());
      if (primed) queue.push(s);
    }
    primed = true; polls++;
    if (lastPoll && clock() - Date.parse(lastPoll) > 5000) gaps++;
    lastPoll = iso(clock()); feedError = null;
    for (const [key, at] of seen) if (clock() - at > 86400000) seen.delete(key);
  }
  async function processOne(s) {
    if (s.side !== 'BUY') return skip('sell observed; holding to settlement');
    if (a.open.has(s.condition)) return skip('already holding this market');
    if (clock() - s.sourceAt > policy.maxFillAgeMs || s.sourceAt > clock()) return skip('stale fill');
    if (s.end - clock() < policy.minimumRemainingMs) return skip('near expiry');
    let market, book;
    try {
      [market, book] = await Promise.all([read(GAMMA + s.slug, signal), read(BOOK + s.token, signal)]);
      let result = quote(s, market, book, clock(), a);
      if (result.reason === 'awaiting post-detection book') {
        await pause(750, undefined, {signal});
        book = await read(BOOK + s.token, signal);
        result = quote(s, market, book, clock(), a);
      }
      return result;
    } catch (e) {return {...skip('quote unavailable'), detail: e.message};}
  }
  async function execute() {
    while (!signal.aborted) {
      const s = queue.shift();
      if (!s) {await pause(50, undefined, {signal}); continue;}
      const result = await processOne(s);
      record({...s, ...(signal.aborted ? skip('session stopped') : result)});
    }
  }
  async function resolve() {
    let batchIndex = 0;
    while (!signal.aborted) {
      const pending = [...a.open.values()].filter(t => t.end <= clock());
      if (pending.length) {
        const start = batchIndex % pending.length;
        const batch = [...pending.slice(start), ...pending.slice(0, start)].slice(0, 20);
        batchIndex = start + batch.length;
        let response;
        try {
          response = await read(DATA + 'resolutions?condition=' + batch.map(t => t.condition).join(','), signal);
          if (!Array.isArray(response?.data)) throw new Error('Unexpected resolution feed format');
          settlementError = null;
        } catch (e) {settlementError = e.message; response = null;}
        for (const s of batch) {
          const event = settlement(s, response?.data?.find(r => r.condition_id === s.condition), clock());
          if (event) record(event);
        }
      }
      await pause(15000, undefined, {signal});
    }
  }
  async function observe() {
    let failures = 0;
    while (!signal.aborted) {
      const start = clock(); let cadence = 1000;
      try {await poll(); failures = 0;}
      catch (e) {
        if (signal.aborted) break;
        errors++; feedError = e.message; failures++;
        cadence = Math.max(Math.min(60000, 1000 * 2 ** Math.min(failures, 6)), e.retryMs || 0);
      }
      if (clock() - lastStatus >= 5000 || polls === 1) snapshot();
      await pause(Math.max(10, cadence - (clock() - start)), undefined, {signal});
    }
  }
  snapshot();
  const local = new AbortController();
  signal = AbortSignal.any([signal, local.signal]);
  const loops = [observe(), execute(), resolve()];
  try {await Promise.all(loops);}
  catch (e) {if (!signal.aborted || e.name !== 'AbortError') throw e;}
  finally {
    local.abort(); await Promise.allSettled(loops);
    for (const pending of queue.splice(0)) record({...pending, ...skip('session stopped')});
    snapshot();
  }
}
module.exports = {WALLET, policy, signalFrom, quote, settlement, watch};
