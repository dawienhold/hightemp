'use strict';
const {test}=require('node:test'), assert=require('node:assert/strict');
const {openings,classify,recordTrades}=require('../scripts/crypto/hosted/trend');
test('forward ledger excludes prelaunch entries and references first observed after entry',()=>{
  const at='2026-12-04T04:01:00Z',now=Date.parse(at);
  const market=(startAt,referencePrice)=>({asset:'btc',horizon:'5m',rulesVerified:true,startAt,firstObservedAt:startAt,referencePrice});
  const m={a:market('2026-12-04T04:00:00Z',99),b:market('2026-12-04T03:00:00Z',100)};
  assert.equal(classify(openings(m),'btc','DOWN',now).agreement,'Agrees');
  m.b.firstObservedAt='2026-12-04T04:02:00Z';
  const trade={enteredAt:at,side:'DOWN',asset:'btc',market:'sample',fills:[{quantity:10,price:.5}],feeCoefficient:.07,quantity:10,slippageReserve:.1,status:'OPEN'};
  const state={experiments:{variants:{'btc-15m-har-5-after-60s':{trades:[trade]}}}}, report={trades:{}};
  recordTrades(report,state,openings(m),'2026-12-04T05:00:00Z');assert.deepEqual(report.trades,{});
  recordTrades(report,state,openings(m),at);
  Object.assign(trade,{status:'SETTLED',pnl:4,result:0});recordTrades(report,state,openings(m),at);
  const rows=Object.values(report.trades);assert.equal(rows.length,1);
  assert.equal(rows[0].agreement,'Missing');assert.equal(rows[0].session,'Night');assert.equal(rows[0].onePnl,.47);
});
