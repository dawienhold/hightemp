'use strict';
// Frozen prospective rules. Quotes already include per-share fees and reserve.
function observeInventory(record, market, quote) {
  if (market.asset !== 'btc' || market.horizon !== '5m') return;
  const age = quote.at - Date.parse(market.startAt);
  if (!Number.isFinite(age) || age < 0) return;
  const account = record.earlyInventory ||= {fills: [], up: 0, down: 0, upCost: 0, downCost: 0};
  if (account.fills.length >= 10 || (!account.fills.length && age > 60000)) return;
  let side;
  if (account.up === account.down) {
    side = quote.up <= quote.down ? 'up' : 'down';
    if (quote[side] > .60) return;
  } else {
    const heavy = account.up > account.down ? 'up' : 'down';
    const hedge = heavy === 'up' ? 'down' : 'up';
    const meanCost = account[heavy+'Cost'] / account[heavy];
    if (meanCost + quote[hedge] <= .980000001) side = hedge;
    else {
      const last = account.fills.findLast(f => f.side === heavy);
      if (Math.abs(account.up-account.down) >= 3 || quote[heavy] > last.cost-.02+1e-9) return;
      side = heavy;
    }
  }
  account[side]++;
  account[side+'Cost'] += quote[side];
  account.fills.push({at:quote.at,source:quote.source,side,cost:quote[side]});
}
function inventoryTotals(a, result) {
  const matched = Math.min(a.up,a.down);
  const pairedPnl = matched*(1-(a.upCost/(a.up||1))-(a.downCost/(a.down||1)));
  const total = a.up*result + a.down*(1-result) - a.upCost - a.downCost;
  return {matched,pairedPnl,total,residual:total-pairedPnl};
}
module.exports = {observeInventory,inventoryTotals};
