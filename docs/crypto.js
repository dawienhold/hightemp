(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const valid = n => n !== null && n !== undefined && Number.isFinite(Number(n));
  const usd = n => valid(n) ? new Intl.NumberFormat(undefined, {style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2}).format(n) : '—';
  const pct = n => valid(n) ? (n * 100).toFixed(1) + '%' : '—';
  const modelPct = n => !valid(n) ? '—' : n >= .9995 ? '>99.9%' : n <= .0005 ? '<0.1%' : pct(n);
  const cents = n => valid(n) ? (n * 100).toFixed(1) + '¢' : '—';
  const time = at => Number.isFinite(Date.parse(at)) ? new Date(at).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit', second: '2-digit'}) : '—';
  const dateTime = at => Number.isFinite(Date.parse(at)) ? new Date(at).toLocaleString([], {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'}) : '—';
  const score = n => valid(n) ? Number(n).toFixed(4) : '—';
  const set = (id, value) => {$(id).textContent = value;};
  let snapshot = null, selected = '', lastLoadError = null, loading = false;
  function age(at) {
    const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(at)) / 1000));
    if (!Number.isFinite(seconds)) return 'time unavailable';
    return seconds < 60 ? seconds + 's ago' : seconds < 3600 ? Math.floor(seconds / 60) + 'm ago' : Math.floor(seconds / 3600) + 'h ago';
  }
  function el(tag, text, className) {
    const e = document.createElement(tag);
    if (text !== undefined) e.textContent = text;
    if (className) e.className = className;
    return e;
  }
  function row(values) {
    const tr = el('tr');
    for (const v of values) {
      const td = el('td');
      if (v instanceof Node) td.append(v); else td.textContent = v;
      tr.append(td);
    }
    return tr;
  }
  function marketLink(m, label) {
    const a = el('a', label);
    const url = new URL(m.url || 'https://polymarket.us');
    if (url.origin === 'https://polymarket.us') a.href = url.href;
    a.target = '_blank'; a.rel = 'noopener'; return a;
  }
  function emptyTable(id, columns, message) {
    const tr = el('tr'), td = el('td', message, 'empty'); td.colSpan = columns; tr.append(td); $(id).replaceChildren(tr);
  }
  function svgNode(tag, attributes = {}, text) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
    if (text !== undefined) node.textContent = text; return node;
  }
  function chart(m) {
    const data = currentAssetData();
    const rows = (data.priceHistory || []).filter(p => valid(p.price) && Number.isFinite(Date.parse(p.at)));
    if (rows.length < 2) { $('price-chart').replaceChildren(el('div', 'No complete reference-index history is available for this asset.', 'empty')); return; }
    const w = 850, h = 310, left = 12, right = 90, top = 20, bottom = 34;
    const xs = rows.map(p => Date.parse(p.at)), ys = rows.map(p => Number(p.price));
    const reference = m?.referencePrice;
    if (valid(reference)) ys.push(Number(reference));
    const lo = Math.min(...ys), hi = Math.max(...ys), padding = Math.max((hi - lo) * .15, data.symbol === 'eth' ? .05 : 5);
    const min = lo - padding, max = hi + padding;
    const x = t => left + (t - xs[0]) / (xs.at(-1) - xs[0]) * (w - left - right);
    const y = p => top + (max - p) / (max - min) * (h - top - bottom);
    const svg = svgNode('svg', {viewBox: `0 0 ${w} ${h}`, role: 'img', 'aria-label': 'Recorded ' + data.symbol.toUpperCase() + ' ' + data.indexSymbol + ' prices and the selected contract reference. Missing observations create breaks in the line.'});
    for (let i = 0; i < 5; i++) {
      const price = min + (max - min) * i / 4, yy = y(price);
      svg.append(svgNode('line', {x1: left, y1: yy, x2: w - right, y2: yy, class: 'gridline'}));
      svg.append(svgNode('text', {x: w - right + 12, y: yy + 4, class: 'axis'}, data.symbol === 'eth' ? price.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2}) : Math.round(price).toLocaleString()));
    }
    for (let i = 0; i < 4; i++) {
      const t = xs[0] + (xs.at(-1) - xs[0]) * i / 3;
      svg.append(svgNode('text', {x: x(t), y: h - 7, class: 'axis', 'text-anchor': i === 0 ? 'start' : i === 3 ? 'end' : 'middle'}, new Date(t).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'})));
    }
    if (valid(reference)) svg.append(svgNode('line', {x1: left, y1: y(reference), x2: w - right, y2: y(reference), class: 'reference-line'}));
    // Retain a break whenever consecutive source seconds are missing. Thinning is
    // for rendering only; the downloadable snapshots retain every observed second.
    const segments = []; let segment = [];
    for (let i = 0; i < rows.length; i++) {
      if (i && xs[i] - xs[i - 1] > 1500) {if (segment.length) segments.push(segment); segment = [];}
      segment.push(rows[i]);
    }
    if (segment.length) segments.push(segment);
    for (const part of segments) {
      const stride = Math.max(1, Math.ceil(part.length / 500));
      const sampled = part.filter((_, i) => i % stride === 0 || i === part.length - 1);
      svg.append(svgNode('path', {d: sampled.map((p, i) => `${i ? 'L' : 'M'}${x(Date.parse(p.at)).toFixed(2)},${y(p.price).toFixed(2)}`).join(' '), class: 'price-line'}));
    }
    const last = rows.at(-1); svg.append(svgNode('circle', {cx: x(xs.at(-1)), cy: y(last.price), r: 3, fill: 'var(--accent)'}));
    $('price-chart').replaceChildren(svg);
  }
  function currentMarket() {return snapshot?.markets?.find(m => m.slug === selected) || snapshot?.markets?.[0] || null;}
  function currentAssetData() {
    const asset = currentMarket()?.asset || 'btc';
    return snapshot?.assets?.[asset] || {symbol: 'btc', name: 'Bitcoin', indexSymbol: 'BRTI', model: snapshot?.model, spot: snapshot?.spot, priceHistory: snapshot?.priceHistory};
  }
  function selectedMarket() {
    const m = currentMarket(), data = currentAssetData(), model = data.model || {}, spot = data.spot;
    set('asset-price-label', data.symbol.toUpperCase() + ' · ' + data.indexSymbol);
    set('reference-key', data.indexSymbol + ' reference price');
    set('btc-price', usd(spot?.price)); set('price-stamp', spot ? data.indexSymbol + ' observed ' + time(spot.at) : 'Reference feed unavailable');
    set('volatility', valid(model.minuteVariance) && spot ? usd(spot.price * Math.sqrt(model.minuteVariance)) : '—');
    set('model-label', model.status === 'PROVISIONAL' ? data.symbol.toUpperCase() + ' · provisional HAR-style model' : model.status || 'Unavailable');
    set('window-title', m ? (m.asset || 'btc').toUpperCase() + ' Up or Down · ' + m.horizon : 'Crypto reference price');
    set('reference', usd(m?.referencePrice)); set('snapshot-time', time(m?.sampledAt || snapshot.collectedAt));
    set('up-probability', modelPct(m?.valuation?.pUp)); set('down-probability', modelPct(m?.valuation?.pDown));
    $('up-bar').style.width = (valid(m?.valuation?.pUp) ? Math.max(0, Math.min(100, m.valuation.pUp * 100)) : 0) + '%';
    $('down-bar').style.width = (valid(m?.valuation?.pDown) ? Math.max(0, Math.min(100, m.valuation.pDown * 100)) : 0) + '%';
    set('up-cost', 'Buy ask ' + cents(m?.book?.yesAsk) + ' · before fees');
    set('down-cost', 'Buy ask ' + cents(m?.book?.noAsk) + ' · before fees');
    set('model-note', m?.valuation ? 'Provisional estimate at ' + time(m.valuation.calculatedAt) + '. Closing-average uncertainty: ±' + usd(m.valuation.standardDeviationUsd) + ' (1 SD). ' + m.valuation.observedAverageSamples + '/60 closing samples observed.' : 'No probability is calculated without the asset’s reference and required index observations.');
    chart(m); tick();
  }
  function tick() {
    if (!snapshot) return;
    const local = snapshot.cadence?.mode === 'continuous';
    const overdueMs = local ? 90000 : 600000;
    const stale = Date.now() - Date.parse(snapshot.collectedAt) > overdueMs;
    set('stamp', 'Snapshot ' + age(snapshot.collectedAt));
    set('health-label', lastLoadError ? 'Archive refresh failed' : stale ? 'Collector overdue' : snapshot.health === 'OK' ? 'Research collection active' : 'Collection needs attention');
    const counts = {NO_EDGE: 0, WAIT: 0, PAPER_CANDIDATE: 0};
    for (const m of snapshot.markets || []) counts[m.decision?.status] = (counts[m.decision?.status] || 0) + 1;
    set('entry-status', stale ? 'Paper decisions are paused while the collector is overdue. The next fresh, qualifying signal can create a simulated entry.' :
      'Paper entries are enabled. Latest check: ' + counts.NO_EDGE + ' with no qualifying edge; ' + counts.WAIT + ' waiting for usable data; ' + counts.PAPER_CANDIDATE + ' candidates. Entry requires at least ' + cents(snapshot.config?.minimumEdge) + ' edge after costs and a qualifying later quote.');
    const notes = [...(snapshot.errors || [])];
    if (lastLoadError) notes.unshift(lastLoadError + ' Last loaded data remain visible.');
    if (stale) notes.unshift('No collection in the last ' + (local ? '90 seconds' : '10 minutes') + '. Prices and forecasts are from the last saved scan.');
    if (snapshot.cadence?.missedWindowWarning) notes.push('The previous collection gap was ' + Math.round(snapshot.cadence.gapSeconds / 60) + ' minutes; missed windows were not reconstructed.');
    $('notice').className = 'notice' + (!notes.length ? ' good' : '');
    set('notice', notes.length ? notes.join(' ') : local ? 'Continuous BTC and ETH paper collection on this host. All fills are simulated.' : 'BTC and ETH five- and fifteen-minute research streams are collecting. Five-minute GitHub scheduling is best effort; all fills are simulated and forecasts are provisional.');
    const m = currentMarket();
    if (!m) {set('countdown', '—'); set('signal', 'No eligible crypto contracts were returned in this snapshot.'); return;}
    const seconds = Math.ceil((Date.parse(m.endAt) - Date.now()) / 1000);
    set('countdown', seconds <= 0 ? 'Window ended' : Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0'));
    let message;
    const candidate = m.decision?.candidate;
    if (candidate) message = 'Paper signal at snapshot: ' + candidate.side + ' · ' + cents(candidate.edge) + ' estimated edge/contract after costs.';
    else message = (m.decision?.reasons || ['No paper signal'])[0];
    if (seconds <= 0) message = 'Window ended. Showing the saved forecast and quotes; reload the archive for a newer window.';
    else if (Date.now() - Date.parse(m.sampledAt) > 15000) message = 'Saved snapshot only. ' + message;
    set('signal', message);
  }
  function render(s) {
    snapshot = s;
    const stats = s.stats || {}, model = s.model || {}, cfg = s.config || {};
    set('entry-threshold', cents(cfg.minimumEdge));
    set('btc-price', usd(s.spot?.price)); set('price-stamp', s.spot ? 'BRTI observed ' + time(s.spot.at) : 'Reference feed unavailable');
    set('volatility', valid(model.minuteVariance) && s.spot ? usd(s.spot.price * Math.sqrt(model.minuteVariance)) : '—');
    set('model-label', model.status === 'PROVISIONAL' ? '1 SD · provisional HAR-style model' : model.status || 'Unavailable');
    set('paper-pnl', usd(stats.realizedPnl)); $('paper-pnl').className = stats.realizedPnl < 0 ? 'negative' : stats.realizedPnl > 0 ? 'positive' : '';
    set('paper-count', (stats.settledTrades || 0) + ' settled · ' + (stats.openTrades || 0) + ' open simulated trades');
    set('brier', score(stats.brier)); set('brier-count', (stats.scoredMarkets || 0) + ' resolved forecasts · lower is better');
    set('cash-added', usd(stats.cashAdded ?? 0));
    for (const [id, key] of [['starting-balance', 'startingBankroll'], ['equity', 'equity'], ['cash', 'availableCash'], ['exposure', 'openExposure'], ['drawdown', 'maxDrawdown']]) set(id, usd(stats[key]));
    set('win-rate', pct(stats.winRate)); set('model-score', score(stats.brier)); set('baseline-score', score(stats.baselineBrier));
    set('resolved-count', stats.scoredMarkets || 0); set('score-count', (stats.scoredMarkets || 0) + ' SCORED WINDOWS');
    const select = $('market-select'), chosen = selected;
    select.replaceChildren();
    for (const m of s.markets || []) {const o = el('option', (m.asset || 'btc').toUpperCase() + ' ' + m.horizon + ' · closes ' + time(m.endAt)); o.value = m.slug; select.append(o);}
    if (!select.options.length) {const o = el('option', 'No current market'); o.value = ''; select.append(o);}
    selected = (s.markets || []).some(m => m.slug === chosen) ? chosen : (s.markets || []).find(m => Date.parse(m.endAt) > Date.now())?.slug || select.options[0].value; select.value = selected;
    const table = $('markets-body'); table.replaceChildren();
    for (const m of s.markets || []) {
      const name = el('div'); name.append(marketLink(m, (m.asset || 'btc').toUpperCase() + ' ' + m.horizon + ' · ' + time(m.endAt))); name.append(el('small', 'Snapshot ' + time(m.sampledAt)));
      const status = el('div', m.decision?.status === 'PAPER_CANDIDATE' ? 'Paper candidate' : m.decision?.status === 'NO_EDGE' ? 'No qualifying edge' : 'Abstaining');
      status.append(el('small', m.paperAction === 'SIMULATED_FILL' ? 'Simulated fill recorded' : m.paperNote || (m.decision?.reasons || []).join('; ')));
      const edge = (p, ask) => valid(p) && valid(ask) && valid(m.feeCoefficient) ? p - ask - m.feeCoefficient * ask * (1 - ask) - cfg.slippageReserve : null;
      const upEdge = edge(m.valuation?.pUp, m.book?.yesAsk), downEdge = edge(m.valuation?.pDown, m.book?.noAsk);
      const edgeLabel = v => (v > 0 ? '+' : '') + cents(v);
      const edges = el('div', 'Up ' + edgeLabel(upEdge)); edges.append(el('small', 'Down ' + edgeLabel(downEdge)));
      table.append(row([name, usd(m.referencePrice), modelPct(m.valuation?.pUp), cents(m.book?.yesAsk), cents(m.book?.noAsk), edges, status]));
    }
    if (!(s.markets || []).length) emptyTable('markets-body', 7, 'No eligible markets in this collection. See collection health below.');
    $('model-comparison-body').replaceChildren(...(s.markets || []).map(m => row([
      (m.asset || 'btc').toUpperCase() + ' ' + m.horizon + ' · ' + time(m.endAt), modelPct(m.valuation?.pUp),
      modelPct(m.diagnostics?.ewma?.pUp), modelPct(m.baseline?.pUp),
      valid(m.diagnostics?.probabilitySpread) ? (100 * m.diagnostics.probabilitySpread).toFixed(1) + ' pp' : '—',
      valid(m.diagnostics?.fastToHarVolatilityRatio) ? m.diagnostics.fastToHarVolatilityRatio.toFixed(2) + '×' : '—'
    ])));
    if (!(s.markets || []).length) emptyTable('model-comparison-body', 6, 'Waiting for new diagnostic snapshots.');
    const comparison = stats.comparison || {}, n = comparison.samples || 0;
    set('comparison-cohort', n + ' common settled windows with all three prospective forecasts. Earlier missing EWMA forecasts are excluded from this comparison.');
    $('comparison-scores-body').replaceChildren(...[['HAR', 'har'], ['EWMA', 'ewma'], ['60-minute baseline', 'baseline']].map(([label, key]) => row([
      label, n, score(comparison[key]?.brier), score(comparison[key]?.logLoss)
    ])));
    $('calibration-body').replaceChildren(...(stats.calibration || []).map(b => row([Math.round(b.low * 100) + '–' + Math.round(b.high * 100) + '%', b.n, pct(b.predicted), pct(b.actual)])));
    $('ledger-body').replaceChildren();
    for (const t of s.recentTrades || []) {
      const pnl = el('span', usd(t.pnl), t.pnl > 0 ? 'positive' : t.pnl < 0 ? 'negative' : '');
      const ev = el('span', usd(t.expectedProfit)); ev.append(el('small', 'Model ROI ' + pct(t.expectedReturnOnCost)));
      $('ledger-body').append(row([dateTime(t.enteredAt), (t.asset || 'btc').toUpperCase() + ' ' + t.horizon + ' · ' + time(t.endAt), t.side, Number(t.quantity).toFixed(2), usd(t.totalCost), cents(t.edge), ev, pct(t.breakevenProbability), cents(t.entryMinimumEdge), t.status === 'SETTLED' ? 'Settled' : 'Awaiting settlement', pnl]));
    }
    if (!(s.recentTrades || []).length) emptyTable('ledger-body', 11, 'No paper fills yet. A signal requires a fresh model, verified rules, known fees, sufficient depth, and a qualifying later quote.');
    $('edge-groups-body').replaceChildren(...(stats.entryEdgeBuckets || []).map(b => row([
      b.label, b.totalTrades, b.openTrades, b.settledTrades, pct(b.winRate), usd(b.realizedPnl), pct(b.returnOnSettledCost), cents(b.averageModeledEdge)
    ])));
    if (!stats.entryEdgeBuckets?.length) emptyTable('edge-groups-body', 8, 'Waiting for the new entry-edge summaries.');
    const experiments = s.experiments;
    const variants = experiments?.variants || [];
    const btcRules = variants.filter(v => v.group === 'bitcoin15');
    const btc15 = (s.markets || []).find(m => m.asset === 'btc' && m.horizon === '15m');
    const liveRule = btc15?.experimentDecisions?.find(d => d.id === 'btc-15m-timing-agreement');
    const candidate = liveRule?.decision.candidate;
    set('timing-signal', !liveRule ? '' : 'Latest eight-minute agreement check · ' + (candidate ?
      candidate.side + ' at ' + cents(candidate.averagePrice) + ', estimated net edge ' + cents(candidate.edge) :
      (liveRule.decision.reasons || []).join(', ')) + ' · ' + time(s.collectedAt));
    const pairs = variants.filter(v => v.group === 'paired5');
    $('bitcoin-tests').replaceChildren(...btcRules.map(v => row([
      v.label || cents(v.minimumEdge) + (v.delaySeconds ? ' after ' + v.delaySeconds + 's' : ' from open'),
      dateTime(v.startedAt), v.resolvedWindows, v.openTrades, v.settledTrades, usd(v.realizedPnl), usd(v.extraTwoCentPnl), usd(v.maxDrawdown)
    ])));
    $('paired-tests').replaceChildren(...pairs.map(v => row([
      v.asset.toUpperCase() + ' ' + v.direction, dateTime(v.startedAt), v.openTrades, v.settledTrades, v.wins,
      usd(v.realizedPnl), usd(v.extraTwoCentPnl), usd(v.maxDrawdown)
    ])));
    if (!btcRules.length) emptyTable('bitcoin-tests', 8, 'Waiting for the first snapshot from the updated collector.');
    if (!pairs.length) emptyTable('paired-tests', 8, 'Waiting for the first snapshot from the updated collector.');
    const broad = variants.filter(v => !v.group);
    set('experiments-cohort', experiments ? 'All-market comparisons began ' + dateTime(experiments.startedAt) + '.' : 'Waiting for the first comparison.');
    $('experiments-body').replaceChildren(...broad.map(v => row([
      v.model.toUpperCase(), cents(v.minimumEdge), v.openTrades + v.settledTrades, v.settledTrades,
      usd(v.realizedPnl), usd(v.fees?.projectedRebates), usd(v.fees?.stressPnlWithoutRebates), usd(v.openExposure)
    ])));
    if (!broad.length) emptyTable('experiments-body', 8, 'Waiting for the first prospective comparison.');
    const feeStats = s.feeSummary || {};
    const feeRows = [['Settled entries with the new fee policy', feeStats.trades || 0], ['Gross fees', usd(feeStats.grossFees)],
      ['Gross paper P&L in this cohort', usd(feeStats.grossPnl)], ['Projected rebates, excluded from cash', usd(feeStats.projectedRebates)],
      ['Projected P&L including rebates', usd(feeStats.projectedPnlWithRebates)], ['Stress P&L without rebates', usd(feeStats.stressPnlWithoutRebates)]];
    $('fee-summary').replaceChildren(...feeRows.map(([label, text]) => {const d = el('div'); d.append(el('dt', label), el('dd', text)); return d;}));
    $('export-csv').disabled = false;
    $('streams-body').replaceChildren(...(stats.streams || []).map(r => row([
      r.asset.toUpperCase() + ' ' + r.horizon, r.observedWindows, r.forecastWindows, r.paperTrades,
      r.settledTrades, usd(r.realizedPnl), score(r.brier), score(r.baselineBrier)
    ])));
    if (!stats.streams?.length) emptyTable('streams-body', 8, 'Waiting for the four-stream collector. Existing BTC records remain available.');
    const assetRows = Object.values(s.assets || {btc: {symbol: 'btc', model}});
    const coverage = [
      ['Collection cadence', (s.cadence?.mode === 'continuous' ? 'Continuous paper worker, targeting a scan every 20 seconds. ' : '20-second sampling during GitHub sessions. GitHub start times are best effort. ') + (valid(s.cadence?.startIntervalSeconds) ? 'Time between scan starts: ' + Math.round(s.cadence.startIntervalSeconds) + ' seconds. ' : '') + 'Time idle before this scan: ' + (valid(s.cadence?.gapSeconds) ? Math.round(s.cadence.gapSeconds) + ' seconds.' : 'first collection.')],
      ['Independent training samples', assetRows.map(a => a.symbol.toUpperCase() + ': ' + (a.model?.samples || 0).toLocaleString() + ' minute rows').join('; ') + '. Training rows do not count as paper trades.'],
      ['Model training periods', assetRows.map(a => a.symbol.toUpperCase() + ': ' + dateTime(a.model?.trainingFrom) + ' to ' + dateTime(a.model?.trainingThrough)).join('; ')],
      ['Last successful collection', s.lastSuccessAt ? dateTime(s.lastSuccessAt) : 'No fully healthy collection yet'],
      ['Paper entry settings', cfg.paperContractsPerOrder + ' contracts maximum; ' + cents(cfg.minimumEdge) + ' minimum net edge; ' + usd(cfg.paperMaxExposureUsd) + ' aggregate exposure cap.'],
      ['Execution assumptions', cfg.simulatedLatencyMs / 1000 + 's minimum delay, refreshed index and later book; ' + cents(cfg.slippageReserve) + ' adverse-price reserve per contract. Gross API fees gate entries; rebates are projections only.'],
      ['EWMA comparison settings', cfg.ewmaHalfLifeMinutes ? cfg.ewmaHalfLifeMinutes + '-minute half-life; up to ' + cfg.ewmaLookbackMinutes + ' minute returns. Diagnostic probabilities are recorded alongside HAR.' : 'Available after the next diagnostic collector run.'],
      ['Settlement', 'Official resolved status plus final binary payout. No local spot-price grading.'],
      ['Archive', 'Daily compressed price and quote history; complete paper ledger; source and receipt timestamps retained.']
    ];
    $('coverage').replaceChildren(...coverage.map(([label, text]) => {const d = el('div'); d.append(el('dt', label), el('dd', text)); return d;}));
    set('version', s.version + ' · Live execution disabled'); selectedMarket();
  }
  async function getJSON(url) {
    const r = await fetch(url + '?t=' + Date.now(), {cache: 'no-store', signal: AbortSignal.timeout(12000)});
    if (!r.ok) throw new Error('HTTP ' + r.status); return r.json();
  }
  async function load(event) {
    if (loading) return;
    loading = true;
    const button = $('refresh'); button.disabled = true;
    try {
      const status = await getJSON('data/crypto/status.json').catch(() => null);
      lastLoadError = status?.health === 'FAILED' ? (status.errors || []).join(', ') || 'Collection failed' : null;
      if (!event && snapshot && status?.at === snapshot.collectedAt) {tick(); return;}
      const data = await getJSON('data/crypto/latest.json');
      if (data.schemaVersion !== 1 || data.mode !== 'PAPER_RESEARCH') throw new Error('Unsupported research snapshot');
      render(data);
    } catch (e) {lastLoadError = e.message; if (snapshot) tick(); else {set('notice', e.message); set('health-label', 'Awaiting published data');}}
    finally {loading = false; button.disabled = false;}
  }
  $('refresh').addEventListener('click', load);
  $('market-select').addEventListener('change', e => {selected = e.target.value; selectedMarket();});
  $('export-csv').addEventListener('click', async () => {
    const b = $('export-csv'); b.disabled = true;
    try {
      const ledger = await getJSON('data/crypto/ledger.json');
      const columns = ['id', 'market', 'asset', 'horizon', 'signalAt', 'enteredAt', 'endAt', 'side', 'quantity', 'averagePrice', 'fees', 'slippageReserve', 'totalCost', 'edge', 'entryMinimumEdge', 'entryPolicyVersion', 'probabilityAtSignal', 'breakevenProbability', 'expectedProfit', 'expectedReturnOnCost', 'harPUpAtSignal', 'ewmaPUpAtSignal', 'baselinePUpAtSignal', 'modelSpreadAtSignal', 'feeCoefficient', 'feePolicyId', 'projectedRebate', 'stressFees', 'stressTotalCost', 'probabilityAtInitialSignal', 'probabilityAtExecution', 'status', 'settledAt', 'payout', 'pnl'];
      const quote = x => '"' + String(x ?? '').replace(/"/g, '""') + '"';
      const csv = [columns.join(','), ...(ledger.trades || []).map(t => {
        const r = {...t, feePolicyId: t.feePolicy?.id, harPUpAtSignal: t.modelComparisonAtSignal?.harPUp, ewmaPUpAtSignal: t.modelComparisonAtSignal?.ewmaPUp,
          baselinePUpAtSignal: t.modelComparisonAtSignal?.baselinePUp, modelSpreadAtSignal: t.modelComparisonAtSignal?.probabilitySpread};
        return columns.map(k => quote(r[k])).join(',');
      })].join('\r\n');
      const url = URL.createObjectURL(new Blob([csv], {type: 'text/csv;charset=utf-8'}));
      const a = el('a'); a.href = url; a.download = 'crypto-paper-trades.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {set('notice', 'Could not export the paper ledger: ' + e.message);}
    finally {b.disabled = false;}
  });
  const refreshSetting = Number(document.querySelector('meta[name="crypto-refresh-ms"]')?.content);
  const refreshMs = Number.isFinite(refreshSetting) && refreshSetting >= 5000 && refreshSetting <= 60000 ? refreshSetting : 60000;
  if (document.querySelector('meta[name="crypto-refresh-ms"]')) {
    $('wallet-panel').hidden = false;
    let updating = false;
    async function updateWallet() {
      if (updating) return;
      updating = true;
      try {
        const w = await getJSON('data/crypto/wallet-status.json');
        const health = w.feedError || (Date.now() - Date.parse(w.at) > 15000 ? 'Status overdue' : w.polls ? 'Polling' : 'Connecting');
        set('wallet-status', health + ' · last successful poll ' + (w.lastPoll ? age(w.lastPoll) : 'pending') +
          ' · last public fill ' + (w.newestFill ? age(new Date(w.newestFill).toISOString()) : 'unknown') +
          ' · paper buys / observed buys ' + w.buys + '/' + w.buySignals +
          ' · mean detection lag ' + (w.buySignals ? (w.detectionMsTotal / w.buySignals / 1000).toFixed(1) + 's' : '—') +
          ' · observed ' + w.observed + ' · open ' + w.open + ' · settled ' + w.settled + ' · net ' + usd(w.pnl) +
          ' · with 2¢ extra cost ' + usd(w.extraTwoCentPnl) + ' · excluding best win ' + usd(w.pnl - w.bestPnl) + ' · collection gaps ' + w.gaps);
        set('wallet-skips', [w.settlementError && 'Settlement lookup: ' + w.settlementError,
          ...Object.entries(w.skips).map(([reason, count]) => reason + ' (' + count + ')')].filter(Boolean).join(' · '));
        $('wallet-events').replaceChildren(...w.recent.map(e => row([
          time(new Date(e.seenAt ?? e.settledAt).toISOString()), e.slug, e.outcome, cents(e.sourcePrice),
          valid(e.detectionMs) ? (e.detectionMs / 1000).toFixed(1) + 's' : '—', cents(e.bestAsk),
          e.kind === 'BUY' ? 'Paper buy at ' + cents(e.averagePrice) : e.kind === 'SETTLE' ? 'Settled ' + usd(e.pnl) : e.reason
        ])));
        if (!w.recent.length) emptyTable('wallet-events', 7, 'Waiting for new public fills since startup.');
      } catch (e) {set('wallet-status', 'Wallet status unavailable · ' + e.message);}
      finally {updating = false;}
    }
    updateWallet(); setInterval(updateWallet, 5000);
  }
  load(); setInterval(load, refreshMs); setInterval(tick, 1000);
})();
