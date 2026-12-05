'use strict';
const {roundedFee} = require('../fees');
const ms = Date.parse;
const {observeInventory} = require('./early-inventory');
function quote(m, cfg) {
  const book = m.book, at = ms(m.sampledAt), source = ms(book?.sourceAt);
  if (!m.rulesVerified || !m.active || m.status !== 'MARKET_STATUS_OPEN' || !book?.usable ||
      !Number.isFinite(source) || !Number.isFinite(at) || source > at + 1000 || at - source > cfg.maxSourceAgeSeconds * 1000 ||
      at >= ms(m.endAt) || !Number.isFinite(m.feeCoefficient)) return null;
  const bid = book.bids[0], ask = book.asks[0];
  if (!bid || !ask || bid.quantity < 1 || ask.quantity < 1 || bid.price >= ask.price) return null;
  const cost = price => price + roundedFee([{price,quantity:1}],m.feeCoefficient) + cfg.slippageReserve;
  return {at,source,bid:bid.price,ask:ask.price,up:cost(ask.price),down:cost(1-bid.price),
    sellUp:1-cost(1-bid.price),sellDown:1-cost(ask.price),
    imbalance:(bid.quantity-ask.quantity)/(bid.quantity+ask.quantity)};
}
// Rescale complete historical non-overlapping paths from their starting price.
// Use only seconds strictly before the sample time and train before averaging starts.
function closing(m, q, history) {
  const end = ms(m.endAt)/1000, now = Math.floor(q.at/1000), start = end-60;
  if (now <= start || now >= end || !(m.referencePrice>0)) return null;
  const prices = new Map(history.filter(x => ms(x.at)/1000 < now).map(x=>[ms(x.at)/1000,x.price]));
  let sum=0;
  for(let i=start;i<now;i++) {if (!(prices.get(i)>0)) return null; sum+=prices.get(i);}
  const remaining=end-now, threshold=m.referencePrice-0.5*10**(-m.priceDecimals);
  const required=(60*threshold-sum)/remaining;
  function volatility(t) {
    let squares=0;
    for(let j=t-29;j<=t;j++){
      const a=prices.get(j-1), b=prices.get(j);
      if(!(a>0 && b>0)) return NaN;
      squares+=Math.log(b/a)**2;
    }
    return Math.sqrt(squares/30);
  }
  const currentVol=volatility(now-1), candidates=[];
  if(!Number.isFinite(currentVol)) return null;
  for(let i=start-remaining-1;i>=start-1500;i-=remaining+1) {
    const initial=prices.get(i);
    if (!(initial>0)) continue;
    let total=0;
    for(let j=1;j<=remaining;j++) total+=prices.get(i+j) ?? NaN;
    if (!Number.isFinite(total)) continue;
    const v=volatility(i);
    if(Number.isFinite(v)) candidates.push({distance:Math.abs(Math.log((v+1e-10)/(currentVol+1e-10))),
      win:total/remaining/initial*prices.get(now-1)>=required});
  }
  const matched=candidates.sort((a,b)=>a.distance-b.distance).slice(0,Math.max(20,Math.ceil(candidates.length/2)));
  const paths=matched.length,wins=matched.filter(x=>x.win).length;
  if(paths<20 || !Number.isFinite(m.valuation?.pUp)) return null;
  return {at:q.at,remaining,required,paths,p:(wins+.5)/(paths+1),har:m.valuation.pUp,mid:(q.bid+q.ask)/2};
}
function observe(records, snap) {
  const seen=[];
  for(const m of snap.markets) {
    const q=quote(m,snap.config);
    if(!q) continue;
    const r=records[m.slug] ||= {asset:m.asset,horizon:m.horizon,end:m.endAt,samples:[],forecasts:[]};
    const prev=r.samples.at(-1);
    if(prev && (prev.at>=q.at || prev.source>=q.source)) continue;
    const history=snap.assets[m.asset].priceHistory;
    const spot=history.filter(x=>ms(x.at)<=q.at && q.at-ms(x.at)<=snap.config.maxSourceAgeSeconds*1000).at(-1);
    q.spot=spot?.price ?? null;
    q.lagBps=prev?.spot && q.spot ? 1e4*Math.log(q.spot/prev.spot) : null;
    if(prev && q.at-prev.at<=45000) {
      prev.nextUp=q.sellUp-prev.up; prev.nextDown=q.sellDown-prev.down;
      prev.nextAt=q.at;
    }
    observeInventory(r,m,q);
    r.samples.push(q);
    const f=closing(m,q,history);
    if(f && !r.forecasts.some(x=>Math.floor(x.remaining/10)===Math.floor(f.remaining/10))) r.forecasts.push(f);
    const candidate=m.decision?.candidate;
    // Confirm the first leg on a subsequent fresh scan, on the same side.
    if(!r.pair && candidate && prev?.signal===candidate.side && q.at-prev.at<=45000) {
      const side=candidate.side, paid=side==='UP'?q.up:q.down;
      if(candidate.probabilityAtSignal-paid>=snap.config.minimumEdge) r.pair={side,paid,at:q.at};
    }
    q.signal=candidate?.side ?? null;
    const p=r.pair;
    if(p && p.at<q.at && p.hedge===undefined) {
      const hedge=p.side==='UP'?q.down:q.up;
      if(p.paid+hedge<=.980000001) Object.assign(p,{hedge,hedgedAt:q.at});
    }
    seen.push({m,q,r});
  }
  for(const lo of seen) for(const hi of seen) {
    if(lo.m.asset!==hi.m.asset || lo.m.horizon===hi.m.horizon || lo.m.endAt!==hi.m.endAt ||
      lo.m.indexSymbol!==hi.m.indexSymbol || lo.m.priceDecimals!==hi.m.priceDecimals ||
      !(lo.m.referencePrice>0 && lo.m.referencePrice<hi.m.referencePrice) ||
      Math.abs(lo.q.at-hi.q.at)>2000 || Math.abs(lo.q.source-hi.q.source)>2000) continue;
    const intervals=lo.r.intervals ||= [];
    intervals.push({at:Math.max(lo.q.at,hi.q.at),other:hi.m.slug,low:lo.m.referencePrice,high:hi.m.referencePrice,
      fairInterval: Number.isFinite(lo.m.valuation?.pUp) && Number.isFinite(hi.m.valuation?.pUp) ?
        lo.m.valuation.pUp-hi.m.valuation.pUp : null,
      up:lo.q.up,down:hi.q.down,cost:lo.q.up+hi.q.down});
  }
}
module.exports={observe,quote,closing};
