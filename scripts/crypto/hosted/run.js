'use strict';
const fs=require('node:fs'), path=require('node:path');
const {run}=require('../runner'), {collect,atomic,readJSON}=require('../collector');
const {observe}=require('./models');
const {inventoryTotals}=require('./early-inventory');
const {openings,classify,recordTrades}=require('./trend');
const root=path.resolve(__dirname,'../../..'), out=path.join(root,'docs/data/crypto');
function publish(snap) {
  const dir=path.join(out,'pricing-lab'), day=snap.collectedAt.slice(0,10);
  fs.mkdirSync(dir,{recursive:true});
  const index=readJSON(path.join(dir,'index.json'),{days:{}});
  const state=readJSON(path.join(out,'state.json'),null), settled=state.markets;
  const trendFile=path.join(dir,'trend.json');
  const trend=readJSON(trendFile,{since:snap.startedAt,trades:{},pairs:{}});
  const prices=openings(settled);
  recordTrades(trend,state,prices,trend.since);
  for(const key of new Set([day,...snap.markets.map(m=>m.endAt.slice(0,10)),...Object.keys(index.days).filter(k=>index.days[k].pending)])) {
    const file=path.join(dir,key+'.json'), records=readJSON(file,{});
    observe(records,{...snap,markets:snap.markets.filter(m=>m.endAt.slice(0,10)===key)});
    const summary={earlySeen:0,earlyAttempts:0,earlySettled:0,earlyMatched:0,earlyPairsPnl:0,earlyResidualPnl:0,earlyNet:0,windows:0,pending:0,attempts:0,completed:0,settledAttempts:0,pairPnl:0,holdPnl:0,
      intervals:0,belowDollar:0,intervalGraded:0,intervalPnl:0,forecasts:0,brier:0,har:0,mid:0,quoteLabels:0,imbalanceSignals:0,imbalancePnl:0,lagSignals:0,lagPnl:0};
    for(const [slug,r] of Object.entries(records)) {
      const result=settled[slug]?.result;
      summary.windows++;
      if(result===0 || result===1) r.result=result;
      else summary.pending++;
      if(r.earlyInventory){
        summary.earlySeen++;
        if(r.earlyInventory.fills.length){
          summary.earlyAttempts++;
          if(r.result!==undefined){
            const v=inventoryTotals(r.earlyInventory,r.result);
            summary.earlySettled++; summary.earlyMatched+=v.matched;
            summary.earlyPairsPnl+=v.pairedPnl; summary.earlyResidualPnl+=v.residual; summary.earlyNet+=v.total;
          }
        }
      }
      if(r.pair) {
        const p=r.pair; summary.attempts++;
        if(p.hedge!==undefined) summary.completed++;
        if(p.at>=Date.parse(trend.since)){
          const entry=trend.pairs[slug] ||= {at:p.at,asset:r.asset,side:p.side,...classify(prices,r.asset,p.side,p.at)};
          entry.hedged=p.hedge!==undefined;
          if(r.result!==undefined){
            entry.hold=(p.side==='UP'?r.result:1-r.result)-p.paid;
            entry.pnl=entry.hedged?1-p.paid-p.hedge:entry.hold;
          }
        }
        if(r.result!==undefined) {
          const hold=(p.side==='UP'?r.result:1-r.result)-p.paid;
          summary.settledAttempts++; summary.holdPnl+=hold;
          summary.pairPnl+=p.hedge===undefined?hold:1-p.paid-p.hedge;
        }
      }
      for(const f of r.forecasts) if(r.result!==undefined) {
        summary.forecasts++;
        for(const [key,value] of [['brier',f.p],['har',f.har],['mid',f.mid]]) summary[key]+=(value-r.result)**2;
      }
      for(const q of r.samples) if(q.nextAt) {
        summary.quoteLabels++;
        if(Math.abs(q.imbalance)>=.5) {summary.imbalanceSignals++;summary.imbalancePnl+=q.imbalance>0?q.nextUp:q.nextDown;}
        if(Math.abs(q.lagBps)>=1) {summary.lagSignals++;summary.lagPnl+=q.lagBps>0?q.nextUp:q.nextDown;}
      }
      const first=r.intervals?.[0];
      if(first) {
        summary.intervals++; if(first.cost<1) summary.belowDollar++;
        const other=settled[first.other]?.result;
        if(r.result!==undefined && (other===0 || other===1)) {
          first.payout=r.result+1-other;summary.intervalGraded++;summary.intervalPnl+=first.payout-first.cost;
        } else if(r.result!==undefined) summary.pending++;
      }
    }
    atomic(file,records); index.days[key]=summary;
  }
  trend.updated=snap.collectedAt;atomic(trendFile,trend);
  index.updated=snap.collectedAt;atomic(path.join(dir,'index.json'),index);
}
if(require.main===module) run({root,durationSeconds:180,intervalSeconds:20,collectOnce:collect,onSnapshot:publish,onError:e=>console.error(e)}).then(r=>{if(!r.samples || r.consecutiveFailures)process.exitCode=1;});
module.exports={publish};
