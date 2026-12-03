'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {setTimeout: pause} = require('node:timers/promises');
const {collect, createReader} = require('./collector');
const cfg = require('./config.json');

function cachedReader(read, clock = Date.now) {
  const cache = new Map();
  return async (route, query = {}) => {
    const cacheable = route === '/v1/search' || (route === '/v1/asset-prices/history' && query.bucket === 'ASSET_PRICE_BUCKET_1M');
    if (!cacheable) return read(route, query); // Never cache order books or second prices.
    const key = route + ':' + (query.assets || query.query), hit = cache.get(key);
    const minute = query.bucket === 'ASSET_PRICE_BUCKET_1M' ? Math.floor((query.to ?? clock() / 1000) / 60) : null;
    if (hit && hit.minute === minute && clock() - hit.at < 30000) return hit.response;
    const response = await read(route, query); cache.set(key, {at: clock(), minute, response}); return response;
  };
}
async function run({root, durationSeconds = Infinity, intervalSeconds = 20, signal, desktopSessionId, getMainSettings, clock = Date.now,
  sleep = pause, collectOnce = collect, read, onSnapshot = () => {}, onError = () => {}}) {
  if (!(durationSeconds > 0) || !(intervalSeconds >= 10 && intervalSeconds <= 300)) throw new Error('Invalid runner timing');
  const started = clock(); let failures = 0, samples = 0;
  const reader = cachedReader(read || createReader(cfg, global.fetch, clock), clock);
  while (!signal?.aborted && clock() - started < durationSeconds * 1000) {
    const cycle = clock();
    try {
      const snapshot = await collectOnce(root, cfg, {read: reader, clock, desktopSessionId, getMainSettings, runtimeMode: Number.isFinite(durationSeconds) ? 'github-burst' : 'continuous'});
      failures = 0; samples++; await onSnapshot(snapshot);
    } catch (e) {failures++; await onError(e);}
    const remaining = durationSeconds * 1000 - (clock() - started);
    if (signal?.aborted || remaining <= 0) break;
    const waitMs = Math.min(remaining, Math.max(0, Math.min(60000, intervalSeconds * 1000 * 2 ** Math.min(failures, 2)) - (clock() - cycle)));
    try {await sleep(waitMs, undefined, {signal});} catch (e) {if (e.name !== 'AbortError') throw e;}
  }
  return {samples, consecutiveFailures: failures};
}
if (require.main === module) {
  const args = process.argv.slice(2), value = key => {const i = args.indexOf(key); return i < 0 ? undefined : Number(args[i + 1]);};
  const allowed = new Set(['--duration-seconds', '--interval-seconds']);
  if (args.length % 2 || args.some((v, i) => i % 2 === 0 && !allowed.has(v))) throw new Error('Unknown runner argument');
  const root = path.resolve(process.env.CRYPTO_DATA_ROOT || path.join(__dirname, '../..'));
  fs.mkdirSync(root, {recursive: true});
  const controller = new AbortController();
  for (const event of ['SIGTERM', 'SIGINT']) process.on(event, () => controller.abort());
  run({root, durationSeconds: value('--duration-seconds') ?? Infinity, intervalSeconds: value('--interval-seconds') ?? 20,
    signal: controller.signal,
    onSnapshot: s => console.log(JSON.stringify({at: s.collectedAt, health: s.health, mode: s.cadence.mode, trades: s.stats.settledTrades + s.stats.openTrades})),
    onError: e => console.error(JSON.stringify({at: new Date().toISOString(), health: 'FAILED', error: e.message}))
  }).then(result => {if (!result.samples || result.consecutiveFailures) process.exitCode = 1;}).catch(e => {console.error(e.message); process.exitCode = 1;});
}
module.exports = {run, cachedReader};
