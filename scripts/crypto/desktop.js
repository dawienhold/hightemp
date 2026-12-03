'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const crypto = require('node:crypto');
const {spawn} = require('node:child_process');
const {run} = require('./runner');
const {watch} = require('./wallet-paper');
const config = require('./config.json');
const MainControls = require('./main-controls');
const {readJSON, atomic} = require('./collector');
const APP = 'hightemp-crypto-paper-desktop-v1';
const PORT = 8787;
function defaultDataRoot() {
  return process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'HighTempCryptoPaper') : path.join(os.homedir(), '.hightemp-crypto-paper');
}
function readSession(root) {
  const file = path.join(root, 'desktop-session.json');
  if (!fs.existsSync(file)) return null;
  const s = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (s.app !== APP || !Number.isInteger(s.pid) || s.pid <= 0 || !Number.isInteger(s.port) || s.port < 1 || s.port > 65535 ||
      !/^[a-f0-9]{64}$/.test(s.token) || !/^[a-f0-9]{32}$/.test(s.sessionId)) throw new Error('Invalid local bot session file; no process was stopped');
  return s;
}
function alive(pid) {
  try {process.kill(pid, 0); return true;} catch (e) {if (e.code === 'ESRCH') return false; throw e;}
}
function launchBrowser(url) {
  let child;
  if (process.platform === 'win32') child = spawn('cmd.exe', ['/d', '/s', '/c', 'start "" "' + url + '"'], {windowsVerbatimArguments: true, windowsHide: true, stdio: 'ignore'});
  else child = spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], {stdio: 'ignore'});
  child.on('error', () => console.log('Open this address in your browser: ' + url)); child.unref();
}
async function startDesktop({codeRoot = path.join(__dirname, '../..'), dataRoot = defaultDataRoot(), port = PORT,
  worker = run, walletWorker = watch, log = console.log, openBrowser = false} = {}) {
  if (config.liveTradingEnabled !== false || config.venue !== 'POLYMARKET_US') throw new Error('Desktop launcher supports paper trading only');
  fs.mkdirSync(dataRoot, {recursive: true, mode: 0o700});
  const controller = new AbortController(), sessionId = crypto.randomBytes(16).toString('hex'), token = crypto.randomBytes(32).toString('hex');
  let stopping = false, origin, currentPort;
  const settingsFile = path.join(dataRoot, 'main-paper-settings.json');
  let settingsRecord = readJSON(settingsFile, {current: MainControls.defaults(config), history: []});
  MainControls.validate(settingsRecord.current);
  const getMainSettings = () => ({...settingsRecord.current});
  const assets = {'/desktop-controls.js': 'desktop-controls.js', '/crypto.html': 'crypto.html', '/crypto.js': 'crypto.js', '/crypto.css': 'crypto.css', '/nav.css': 'nav.css'};
  const dataNames = new Set(['latest.json', 'status.json', 'ledger.json', 'experiments.json', 'wallet-status.json', 'wallet-paper.jsonl']);
  function json(res, code, value) {res.writeHead(code, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'}); res.end(JSON.stringify(value));}
  const server = http.createServer(async (req, res) => {
    try {
      if (req.headers.host !== '127.0.0.1:' + currentPort) return json(res, 403, {error: 'Local address required'});
      res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer');
      const url = new URL(req.url, origin);
      if (url.pathname.startsWith('/desktop/')) {
        if (req.headers.authorization !== 'Bearer ' + token || (req.headers.origin && req.headers.origin !== origin)) return json(res, 403, {error: 'Local session authentication required'});
        if (url.pathname === '/desktop/settings' && req.method === 'GET') return json(res, 200, getMainSettings());
        if (url.pathname === '/desktop/settings' && req.method === 'POST') {
          let body = '';
          for await (const chunk of req) {
            body += chunk;
            if (body.length > 4096) return json(res, 413, {error: 'Settings request too large'});
          }
          try {
            const current = {...MainControls.validate(JSON.parse(body)), revision: settingsRecord.current.revision + 1, changedAt: new Date().toISOString()};
            const next = {current, history: [...settingsRecord.history, current]};
            atomic(settingsFile, next);
            settingsRecord = next;
            return json(res, 200, current);
          } catch (e) {return json(res, 400, {error: e.message});}
        }
        if (url.pathname === '/desktop/status' && req.method === 'GET') return json(res, 200, {app: APP, sessionId, stopping, mode: 'PAPER_RESEARCH'});
        if (url.pathname === '/desktop/stop' && req.method === 'POST') {
          stopping = true; json(res, 200, {app: APP, sessionId, stopping: true});
          log('Stopping after the active collection finishes. Leave this window open until it says stopped.'); controller.abort(); return;
        }
        return json(res, 405, {error: 'Unsupported local action'});
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, {error: 'Read-only paper dashboard'});
      if (url.pathname === '/') {res.writeHead(302, {Location: '/crypto.html'}); res.end(); return;}
      let file, contentType;
      if (assets[url.pathname]) {
        file = path.join(codeRoot, 'docs', assets[url.pathname]);
        contentType = url.pathname.endsWith('.css') ? 'text/css' : url.pathname.endsWith('.js') ? 'text/javascript' : 'text/html';
      } else if (url.pathname.startsWith('/data/crypto/') && dataNames.has(url.pathname.slice('/data/crypto/'.length))) {
        file = path.join(dataRoot, 'docs/data/crypto', url.pathname.slice('/data/crypto/'.length)); contentType = 'application/json';
      } else return json(res, 404, {error: 'Not available on the paper dashboard'});
      if (url.pathname === '/data/crypto/wallet-paper.jsonl') {
        const stat = await fs.promises.stat(file);
        res.writeHead(200, {'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store',
          'Content-Disposition': 'attachment; filename="wallet-paper.jsonl"', 'Content-Length': stat.size});
        if (req.method === 'HEAD' || stat.size === 0) res.end();
        else {
          const stream = fs.createReadStream(file, {end: stat.size - 1});
          res.on('close', () => stream.destroy());
          stream.on('error', () => res.destroy()); stream.pipe(res);
        }
        return;
      }
      let body = await fs.promises.readFile(file, 'utf8');
      if (url.pathname === '/crypto.html') body = body.replace(/<nav class="site-nav"[\s\S]*?<\/nav>/,
        '<nav class="site-nav" aria-label="Pages"><a href="/crypto.html">Crypto Lab - This laptop</a><a href="https://dawienhold.github.io/hightemp/" target="_blank" rel="noopener">Online weather dashboard</a></nav>')
        .replace('</head>', '<meta name="desktop-token" content="' + token + '"><script src="/desktop-controls.js" defer></script></head>')
        .replace('<title>Crypto Lab', '<title>Local Paper - Crypto Lab')
        .replace('No wallet connected', 'Local paper account')
        .replace('<div id="notice"', '<p class="notice">LOCAL PAPER TEST: this laptop has a separate paper account. Its records stay on this computer. Closing the browser does not stop collection.</p><div id="notice"')
        .replace('<meta name="description"', '<meta name="crypto-refresh-ms" content="5000"><meta name="description"');
      res.writeHead(200, {'Content-Type': contentType + '; charset=utf-8', 'Cache-Control': 'no-store'}); res.end(req.method === 'HEAD' ? undefined : body);
    } catch (e) {
      if (!res.headersSent) json(res, e.code === 'ENOENT' ? 404 : 500, {error: e.code === 'ENOENT' ? 'Waiting for the first local collection' : 'Local file could not be read'});
      else res.end();
    }
  });
  server.requestTimeout = 5000; server.headersTimeout = 5000;
  await new Promise((resolve, reject) => {server.once('error', reject); server.listen(port, '127.0.0.1', resolve);});
  currentPort = server.address().port; origin = 'http://127.0.0.1:' + currentPort;
  const sessionFile = path.join(dataRoot, 'desktop-session.json');
  try {
    const prior = readSession(dataRoot);
    if (prior && alive(prior.pid)) throw new Error('A paper bot may still be running; use its Stop shortcut first');
    const collectorLock = path.join(dataRoot, 'docs/data/crypto/.collector.lock');
    if (fs.existsSync(collectorLock)) {
      let owner;
      try {owner = JSON.parse(fs.readFileSync(collectorLock, 'utf8'));} catch { /* Legacy locks carry no verifiable owner. */ }
      if (!prior || owner?.pid !== prior.pid || owner?.desktopSessionId !== prior.sessionId) {
        throw new Error('Unowned collection lock found; refusing to overwrite local records');
      }
      // Only recover this launcher's paper lock after its recorded process is gone.
      fs.unlinkSync(collectorLock); log('Recovered an interrupted local paper session; saved records were retained.');
    }
    fs.writeFileSync(sessionFile, JSON.stringify({app: APP, pid: process.pid, port: currentPort, sessionId, token}) + '\n', {mode: 0o600});
  } catch (e) {await new Promise(resolve => server.close(resolve)); throw e;}
  log('Crypto PAPER trading is starting. No account credentials or live orders are used.');
  log('Dashboard: ' + origin + '/crypto.html'); log('Saved records: ' + dataRoot);
  log('Keep this Command Prompt window open. Use Stop Crypto Paper or Ctrl+C to stop safely.');
  if (openBrowser) launchBrowser(origin + '/crypto.html');
  const walletTask = Promise.resolve().then(() => walletWorker({root: dataRoot, signal: controller.signal})).catch(e => {
    log('Wallet paper watcher stopped: ' + e.message + '. The US research collector continues.');
  });
  const completion = Promise.resolve().then(() => worker({root: dataRoot, signal: controller.signal, desktopSessionId: sessionId, getMainSettings,
    onSnapshot: s => log(new Date(s.collectedAt).toLocaleTimeString() + ' | ' + s.health + ' | ' + s.stats.openTrades + ' open paper positions | settled P&L $' + s.stats.realizedPnl.toFixed(2)),
    onError: e => log('Collection retry: ' + e.message)
  })).finally(async () => {
    controller.abort(); await walletTask;
    await new Promise(resolve => server.close(resolve));
    const current = readSession(dataRoot);
    if (current?.sessionId === sessionId) fs.unlinkSync(sessionFile);
    log('Crypto paper bot stopped. Records are saved.');
  });
  return {url: origin + '/crypto.html', port: currentPort, stop: () => controller.abort(), completion};
}
async function control(action, dataRoot = defaultDataRoot()) {
  if (!['stop', 'open'].includes(action)) throw new Error('Unknown local action');
  const s = readSession(dataRoot);
  if (!s) throw new Error('No local paper bot session found. Start Crypto Paper first.');
  const base = 'http://127.0.0.1:' + s.port;
  const statusResponse = await fetch(base + '/desktop/status', {headers: {Authorization: 'Bearer ' + s.token}, signal: AbortSignal.timeout(3000), redirect: 'error'});
  if (!statusResponse.ok) throw new Error('Cannot verify this paper bot; no process was stopped');
  const status = await statusResponse.json();
  if (status.app !== APP || status.sessionId !== s.sessionId) throw new Error('Local session does not match; no process was stopped');
  if (action === 'open') return base + '/crypto.html';
  const r = await fetch(base + '/desktop/stop', {method: 'POST', headers: {Authorization: 'Bearer ' + s.token}, signal: AbortSignal.timeout(3000), redirect: 'error'});
  if (!r.ok) throw new Error('The paper bot did not accept the stop request');
  return 'Stop requested. The bot will finish the active collection and save its records.';
}
if (require.main === module) {
  (async () => {
    if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('Install Node.js 22 or a newer LTS release from https://nodejs.org/en/download');
    const action = process.argv[2] || 'start';
    if (process.argv.length > 3 || !['start', 'background', 'stop', 'open'].includes(action)) throw new Error('Usage: node scripts/crypto/desktop.js start|background|stop|open');
    if (action === 'open' || action === 'stop') {const message = await control(action); if (action === 'open') launchBrowser(message); console.log(message); return;}
    const app = await startDesktop({openBrowser: action === 'start'});
    const stop = () => app.stop(); process.on('SIGINT', stop); process.on('SIGTERM', stop);
    try {await app.completion;} finally {process.off('SIGINT', stop); process.off('SIGTERM', stop);}
  })().catch(e => {console.error(e.code === 'EADDRINUSE' ? 'Local port 8787 is already in use. No second bot was started and no other process was stopped.' : e.message); process.exitCode = 1;});
}
module.exports = {APP, PORT, defaultDataRoot, readSession, startDesktop, control};
