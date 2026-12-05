'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const {observeInventory,inventoryTotals}=require('../scripts/crypto/hosted/early-inventory');
test('early inventory caps unmatched shares, hedges later and grades every share',()=>{
 const r={},m={asset:'btc',horizon:'5m',startAt:new Date(0).toISOString()};
 for(const [i,up] of [.50,.47,.44,.40].entries())observeInventory(r,m,{at:1000+i*20000,up,down:.70});
 const a=r.earlyInventory;assert.equal(a.up,3);
 observeInventory(r,m,{at:81000,up:.65,down:.48});assert.equal(a.down,1);
 for(const result of [0,1]){
   const v=inventoryTotals(a,result);
   assert.equal(v.matched,1);assert.ok(Math.abs(v.pairedPnl-.05)<1e-8);
   assert.ok(Math.abs(v.pairedPnl+v.residual-(result?3:1)+1.89)<1e-8);
 }
 const late={};observeInventory(late,m,{at:61000,up:.30,down:.75});assert.equal(late.earlyInventory.fills.length,0);
});
