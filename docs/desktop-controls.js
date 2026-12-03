'use strict';
(async () => {
  const token = document.querySelector('meta[name="desktop-token"]')?.content;
  if (!token) return;
  const style = document.createElement('style');
  style.textContent = '[aria-labelledby="ledger-title"] .tablewrap,[aria-labelledby="wallet-title"] .tablewrap{max-height:320px;overflow:auto} [aria-labelledby="ledger-title"] th{position:sticky;top:0;background:var(--bg,#16202c);z-index:1} #main-controls form{display:flex;flex-wrap:wrap;gap:16px;align-items:end} #main-controls label{display:grid;gap:6px} #main-controls select,#main-controls input[type=number]{padding:8px;font:inherit} #main-controls input[type=number]{width:90px} #main-controls button{min-height:40px}';
  document.head.append(style);
  const panel = document.createElement('section');
  panel.className = 'card';
  panel.id = 'main-controls';
  panel.innerHTML = '<h2>Main paper account</h2><p id="main-control-status" role="status">Loading settings…</p><button id="main-toggle" type="button" disabled>Pause paper entries</button><form id="main-settings"><label>Strategy<select name="strategy"><option value="original">Original · BTC & ETH, 5m & 15m</option><option value="one-minute">BTC 15m · enter after 1 minute</option><option value="eight-minute">BTC 15m · enter after 8 minutes</option><option value="night">Nighttime BTC 15m · after 8 minutes</option></select></label><label>Minimum edge (cents)<input name="edgeRange" type="range" min="0" max="30" step="0.5"><input aria-label="Exact minimum edge in cents" name="edge" type="number" min="0" max="30" step="0.1" required></label><label>Night starts (Eastern, 0–23)<input name="nightStart" type="number" min="0" max="23" required></label><label>Night ends (Eastern, 0–23)<input name="nightEnd" type="number" min="0" max="23" required></label><button type="submit">Apply settings</button></form><p class="small muted">Market collection and all comparison strategies run continuously. Existing positions continue through settlement. Changes apply to future qualifying entries.</p>';
  document.getElementById('entry-status').after(panel);
  const form = panel.querySelector('form'), status = panel.querySelector('[role=status]'), toggle = panel.querySelector('#main-toggle');
  let settings;
  async function request(method = 'GET', body) {
    const response = await fetch('/desktop/settings', {method, headers: {Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'}, body: body && JSON.stringify(body)});
    const value = await response.json();
    if (!response.ok) throw new Error(value.error || 'Could not save settings');
    return value;
  }
  function render() {
    form.elements.strategy.value = settings.strategy;
    form.elements.edge.value = String(Math.round(settings.minimumEdge * 1000) / 10);
    form.elements.edgeRange.value = form.elements.edge.value;
    form.elements.nightStart.value = settings.nightStart;
    form.elements.nightEnd.value = settings.nightEnd;
    toggle.textContent = settings.enabled ? 'Pause paper entries' : 'Resume paper entries';
    toggle.disabled = false;
    status.textContent = (settings.enabled ? 'Main paper entries enabled' : 'Main paper entries paused') + ' · saved edge ' + form.elements.edge.value + '¢ · ' + form.elements.strategy.selectedOptions[0].textContent;
  }
  async function save(value) {
    for (const button of panel.querySelectorAll('button')) button.disabled = true;
    try {settings = await request('POST', value); render();}
    catch (e) {status.textContent = 'Settings could not be saved. ' + e.message;}
    finally {for (const button of panel.querySelectorAll('button')) button.disabled = false;}
  }
  form.elements.edgeRange.oninput = () => {form.elements.edge.value = form.elements.edgeRange.value;};
  form.elements.edge.oninput = () => {form.elements.edgeRange.value = form.elements.edge.value;};
  form.onsubmit = event => {
    event.preventDefault();
    if (!settings) return;
    save({...settings, strategy: form.elements.strategy.value, minimumEdge: Number(form.elements.edge.value) / 100,
      nightStart: Number(form.elements.nightStart.value), nightEnd: Number(form.elements.nightEnd.value)});
  };
  toggle.onclick = () => save({...settings, enabled: !settings.enabled});
  try {settings = await request(); render();}
  catch (e) {status.textContent = 'Controls unavailable. Refresh this page after restarting the collector. ' + e.message;}
})();
