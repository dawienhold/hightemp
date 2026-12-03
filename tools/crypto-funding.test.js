'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../scripts/crypto/core');
const cfg = require('../scripts/crypto/config.json');
test('one-time funding restores available cash including open cost and preserves trading results after restart', () => {
  const ledger = {markets:{}, trades:[
    {status:'SETTLED',pnl:-1000,settledAt:'2026-12-01'}, {status:'OPEN',totalCost:3}
  ]};
  C.fundPaperCash(ledger, cfg, '2026-12-02');
  const result = C.stats(ledger, cfg);
  assert.equal(result.availableCash, 5000);
  assert.equal(result.realizedPnl, -1000);
  assert.equal(result.maxDrawdown, 1000);
  assert.equal(result.cashAdded, 5003);
  assert.deepEqual(result.equityCurve.map(t => t.equity), [0, 5003]);
  const restored = JSON.parse(JSON.stringify(ledger));
  restored.trades.push({status:'SETTLED',pnl:-2,settledAt:'2026-12-03'});
  C.fundPaperCash(restored, cfg, '2026-12-03');
  assert.equal(C.stats(restored,cfg).availableCash, 4998);
  assert.ok(C.preparePaperTrade(restored, {slug:'fresh'}, {candidate:{totalCost:2}}, Date.now(),cfg));
});
