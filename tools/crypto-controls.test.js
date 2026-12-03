'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../scripts/crypto/main-controls');
const cfg = require('../scripts/crypto/config.json');
test('main pause, delayed entries and Eastern night hours gate only main decisions', () => {
  const settings = M.defaults(cfg);
  const m = {asset:'btc',horizon:'15m',startAt:'2026-12-03T02:00:00Z'};
  const decide = (s,at) => M.decision(s,m,null,null,null,Date.parse(at),cfg);
  assert.match(decide({...settings,enabled:false},'2026-12-03T02:09:00Z').reasons[0],/paused/);
  assert.match(decide({...settings,strategy:'eight-minute'},'2026-12-03T02:07:00Z').reasons[0],/entry time/);
  assert.match(decide({...settings,strategy:'night'},'2026-12-03T17:09:00Z').reasons[0],/Outside/);
  assert.throws(() => M.validate({...settings,nightEnd:settings.nightStart}));
  assert.deepEqual(settings,M.defaults(cfg));
});
