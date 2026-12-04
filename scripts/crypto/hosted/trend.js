'use strict';
const {roundedFee}=require('../fees');
const clock=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hour:'2-digit',hourCycle:'h23'});
const rules={
  'btc-15m-har-5-after-60s':'1 min · 5¢',
  'btc-15m-har-5':'No delay · 5¢',
  'btc-15m-har-8':'No delay · 8¢',
  'btc-15m-timing-late':'8 min · 5¢'
};
function openings(markets){
  const prices=new Map();
  for(const m of Object.values(markets)){
    if(m.horizon==='5m' && m.rulesVerified && m.referencePrice>0)
      prices.set(m.asset+':'+Date.parse(m.startAt),m);
  }
  return prices;
}
function classify(prices,asset,side,at){
  const bucket=Math.floor(at/300000)*300000;
  const price=t=>{
    const m=prices.get(asset+':'+t);
    return m && Date.parse(m.firstObservedAt)<=at ? m.referencePrice : null;
  };
  const current=price(bucket), prior=price(bucket-3600000);
  let agreement='Missing';
  if(current!==null && prior!==null) agreement=current===prior?'Flat':
    (current>prior)===(side==='UP')?'Agrees':'Opposes';
  const hour=Number(clock.format(at));
  return {current,prior,agreement,session:hour<5||hour>=23?'Night':'Day'};
}
function recordTrades(report,state,prices,cutoff){
  for(const [id,label] of Object.entries(rules)){
    for(const t of state.experiments.variants[id]?.trades||[]){
      if(t.enteredAt<cutoff) continue;
      const key=id+'/'+t.market;
      let r=report.trades[key];
      if(!r){
        const at=Date.parse(t.enteredAt);
        // Reprice one whole share at the confirmed book, including per-order rounding.
        let left=1,cost=0;const fills=[];
        for(const f of t.fills){
          const quantity=Math.min(left,f.quantity);
          fills.push({quantity,price:f.price});cost+=quantity*f.price;left-=quantity;
          if(left<1e-9)break;
        }
        r=report.trades[key]={rule:label,market:t.market,at:t.enteredAt,side:t.side,
          ...classify(prices,t.asset,t.side,at),oneCost:left<1e-9?
            cost+roundedFee(fills,t.feeCoefficient)+t.slippageReserve/t.quantity:null};
      }
      if(t.status==='SETTLED'){
        r.pnl=t.pnl;r.quantity=t.quantity;
        if(r.oneCost!==null)r.onePnl=(t.side==='UP'?t.result:1-t.result)-r.oneCost;
      }
    }
  }
}
module.exports={openings,classify,recordTrades};
