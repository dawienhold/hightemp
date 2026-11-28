'use strict';
const crypto = require('node:crypto');
const BASE = 'https://api.polymarket.us';
function authHeaders(keyId, secret, method, route, now) {
  const raw = Buffer.from(secret || '', 'base64');
  if (!keyId || ![32, 64].includes(raw.length)) throw new Error('Valid Polymarket US API credentials required');
  const key = crypto.createPrivateKey({key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), raw.subarray(0, 32)]), format: 'der', type: 'pkcs8'});
  const timestamp = String(now);
  return {'X-PM-Access-Key': keyId, 'X-PM-Timestamp': timestamp,
    'X-PM-Signature': crypto.sign(null, Buffer.from(timestamp + method + route), key).toString('base64')};
}
function createAdapter({keyId, secretKey, transport = global.fetch, clock = Date.now} = {}) {
  async function request(method, route, body) {
    // The network adapter cannot place, modify, cancel or withdraw anything.
    const allowed = method === 'GET' && /^\/v[12]\/(account\/balances|portfolio\/(positions|activities)|orders\/open|order\/[a-zA-Z0-9-]+)$/.test(route) || method === 'POST' && route === '/v1/order/preview';
    if (!allowed) throw new Error('Endpoint unavailable in preview-only foundation');
    const headers = {...authHeaders(keyId, secretKey, method, route, clock()), Accept: 'application/json', 'Content-Type': 'application/json'};
    const r = await transport(BASE + route, {method, headers, body: body ? JSON.stringify(body) : undefined, redirect: 'error', signal: AbortSignal.timeout(10000)});
    if (!r.ok) throw new Error('Polymarket US account request failed (HTTP ' + r.status + ')');
    const text = await r.text(); if (text.length > 2e6) throw new Error('Oversized account response');
    return JSON.parse(text);
  }
  return {request, balances: () => request('GET', '/v1/account/balances'),
    positions: () => request('GET', '/v1/portfolio/positions'), openOrders: () => request('GET', '/v2/orders/open'),
    preview: order => {
      if (!['BID', 'ASK'].includes(order?.side) || order.time_in_force !== 'TIME_IN_FORCE_IMMEDIATE_OR_CANCEL' ||
          !(Number(order.quantity) > 0) || !Number.isFinite(Number(order.quantity)) ||
          !/^[a-z0-9-]{1,160}$/.test(order.marketSlug || '') || order.price?.currency !== 'USD' ||
          !(Number(order.price.value) > 0 && Number(order.price.value) < 1)) throw new Error('Valid IOC preview plan required');
      return request('POST', '/v1/order/preview', {request: {marketSlug: order.marketSlug,
        type: 'ORDER_TYPE_LIMIT', intent: order.side === 'BID' ? 'ORDER_INTENT_BUY_LONG' : 'ORDER_INTENT_BUY_SHORT',
        price: order.price, quantity: Number(order.quantity), tif: order.time_in_force,
        manualOrderIndicator: 'MANUAL_ORDER_INDICATOR_AUTOMATIC'}});
    },
    submit: async () => {throw new Error('Live order submission is not implemented or enabled');}};
}
module.exports = {authHeaders, createAdapter};
