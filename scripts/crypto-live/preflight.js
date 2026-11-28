'use strict';
const fs = require('node:fs');
const path = require('node:path');
const Risk = require('./risk');
const config = require('./config.json');
function inspect(snapshot, now = Date.now(), environment = process.env) {
  Risk.validateConfig(config);
  const plans = [], blocked = [];
  for (const m of snapshot?.markets || []) {
    try {plans.push(Risk.plan(snapshot, m, config, now));} catch (e) {blocked.push({market: m.slug, reason: e.message});}
  }
  return {at: new Date(now).toISOString(), mode: config.mode, orderSubmissionEnabled: false,
    limits: {bankrollUsd: 50, maxTradeCostUsd: 1, maxExposureUsd: 3, dailyLossLimitUsd: 5},
    credentialsConfigured: !!(environment.POLYMARKET_KEY_ID && environment.POLYMARKET_SECRET_KEY),
    accountReconciled: false, continuousHostVerified: false, readyForLiveTrading: false,
    plans, blocked, remaining: ['Connect and verify durable continuous host', 'Validate authenticated account snapshots and reconcile positions, orders and fees',
      'Implement and validate the separately disabled submission loop and private execution stream', 'Explicitly activate the capped pilot after execution checks']};
}
if (require.main === module) {
  const root = path.resolve(process.env.CRYPTO_DATA_ROOT || path.join(__dirname, '../..'));
  const file = path.join(root, 'docs/data/crypto/latest.json');
  const snapshot = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  console.log(JSON.stringify(inspect(snapshot), null, 2));
}
module.exports = {inspect};
