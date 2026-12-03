'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {observe,closing}=require('../scripts/crypto/hosted/models');
const end=Date.UTC(2026,11,3,1), iso=n=>new Date(n).toISOString();
const cfg={maxSourceAgeSeconds:10,minimumEdge:.05,slippageReserve:.01};
function market(at,bid,ask){return {slug:'btc-low',asset:'btc',horizon:'5m',endAt:iso(end),indexSymbol:'BRTI',priceDecimals:2,referencePrice:100,
  sampledAt:iso(at),rulesVerified:true,status:'MARKET_STATUS_OPEN',active:true,feeCoefficient:0,decision:{candidate:{side:'UP',probabilityAtSignal:.8}},
  book:{usable:true,sourceAt:iso(at),bids:[{price:bid,quantity:10}],asks:[{price:ask,quantity:10}]}};}
test('staggered first leg requires confirmation and an affordable later complement',()=>{
 const rows={}, start=end-180000;
 const sample=(at,b,a)=>observe(rows,{markets:[market(at,b,a)],config:cfg,assets:{btc:{priceHistory:[]}}});
 sample(start,.39,.4);sample(start+20000,.39,.4);sample(start+40000,.4,.42);
 assert.equal(rows['btc-low'].pair.hedge,undefined);
 sample(start+60000,.46,.48);assert.ok(rows['btc-low'].pair.paid+rows['btc-low'].pair.hedge<=.98);
 sample(start+60000,.46,.48);assert.equal(rows['btc-low'].samples.length,4);
});
test('closing forecast rejects missing averaging seconds and excludes future prices',()=>{
 const q={at:end-20000,bid:.4,ask:.5}, m={referencePrice:100,priceDecimals:2,endAt:iso(end),valuation:{pUp:.7}};
 const history=Array.from({length:1600},(_,i)=>({at:iso(q.at-(1600-i)*1000),price:100}));
 const f=closing(m,q,history);assert.equal(f.remaining,20);assert.ok(f.p>.9);
 assert.deepEqual(closing(m,q,[...history,{at:iso(q.at+1000),price:500}]),f);
 assert.equal(closing(m,q,history.slice(0,-1)),null);
});
