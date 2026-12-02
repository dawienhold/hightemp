'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createAdapter} = require('../scripts/crypto-live/adapter');
const {checkConnection} = require('../scripts/crypto-live/check-connection');

test('connection check makes one signed account read and returns only a status', async () => {
  const calls = [];
  const adapter = createAdapter({keyId: 'fixture', secretKey: Buffer.alloc(32, 1).toString('base64'),
    transport: async (url, request) => {
      calls.push([url, request.method]);
      assert.ok(request.headers['X-PM-Signature']);
      return Response.json({balances: [{buyingPower: 12.34}]});
    }});
  assert.equal(await checkConnection(adapter), 'Connected. Polymarket US accepted the signed account request.');
  assert.deepEqual(calls, [['https://api.polymarket.us/v1/account/balances', 'GET']]);
});
test('an empty balance list is valid and an unexpected response fails the check', async () => {
  await checkConnection({balances: async () => ({balances: []})});
  await assert.rejects(checkConnection({balances: async () => ({})}), /Unexpected account response/);
});
