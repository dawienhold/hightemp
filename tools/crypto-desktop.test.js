'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {APP, startDesktop, readSession, control} = require('../scripts/crypto/desktop');
function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crypto desktop spaces '));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const codeRoot = path.join(root, 'code'), dataRoot = path.join(root, 'saved');
  fs.mkdirSync(path.join(codeRoot, 'docs'), {recursive: true});
  fs.writeFileSync(path.join(codeRoot, 'docs/crypto.html'), '<title>Crypto Lab</title><meta name="description"><nav class="site-nav">old</nav><span>No wallet connected</span><div id="notice"></div>');
  for (const name of ['crypto.js', 'crypto.css', 'nav.css']) fs.writeFileSync(path.join(codeRoot, 'docs', name), '/* dashboard */');
  const out = path.join(dataRoot, 'docs/data/crypto'); fs.mkdirSync(out, {recursive: true});
  for (const name of ['latest', 'status', 'ledger', 'experiments']) fs.writeFileSync(path.join(out, name + '.json'), JSON.stringify({mode: 'PAPER_RESEARCH', example: name}));
  return {codeRoot, dataRoot, out};
}
const waitForStop = ({signal}) => new Promise(resolve => {
  if (signal.aborted) resolve({samples: 0});
  else signal.addEventListener('abort', () => resolve({samples: 0}), {once: true});
});
async function app(t, fixture, worker = waitForStop) {
  const instance = await startDesktop({...fixture, port: 0, worker, walletWorker: waitForStop, log: () => {}});
  t.after(async () => {instance.stop(); await instance.completion;}); return instance;
}
test('desktop serves local paper data with a separate persistent data root and closes only its own worker', async t => {
  const fixture = setup(t); let interrupted = false;
  const instance = await app(t, fixture, async options => {await waitForStop(options); interrupted = true;});
  const html = await (await fetch(instance.url)).text();
  assert.match(html, /LOCAL PAPER TEST/); assert.match(html, /crypto-refresh-ms/); assert.match(html, /This laptop/);
  const base = new URL(instance.url).origin;
  assert.equal((await (await fetch(base + '/data/crypto/ledger.json')).json()).example, 'ledger');
  const metadata = readSession(fixture.dataRoot); assert.equal(metadata.app, APP);
  assert.match(await control('stop', fixture.dataRoot), /Stop requested/);
  await instance.completion; assert.equal(interrupted, true);
  assert.equal(readSession(fixture.dataRoot), null);
  assert.ok(fs.existsSync(path.join(fixture.out, 'ledger.json')));
});
test('desktop hides private files and rejects unauthorized or cross-origin stop requests', async t => {
  const fixture = setup(t), instance = await app(t, fixture), base = new URL(instance.url).origin;
  const s = readSession(fixture.dataRoot);
  for (const route of ['/.env', '/desktop-session.json', '/data/crypto/state.json', '/scripts/crypto-live/config.json', '/data/crypto/../../desktop-session.json']) {
    assert.equal((await fetch(base + route)).status, 404);
  }
  assert.equal((await fetch(base + '/desktop/stop', {method: 'POST'})).status, 403);
  assert.equal((await fetch(base + '/desktop/stop', {method: 'POST', headers: {Authorization: 'Bearer ' + s.token, Origin: 'https://another-site.example'}})).status, 403);
  assert.equal((await fetch(base + '/desktop/status', {headers: {Authorization: 'Bearer ' + s.token}})).status, 200);
  assert.equal(await control('open', fixture.dataRoot), instance.url);
});
test('duplicate starts do not launch a second worker or stop the existing listener', async t => {
  const fixture = setup(t), instance = await app(t, fixture); let launches = 0;
  await assert.rejects(startDesktop({...fixture, port: instance.port, worker: async () => {launches++;}, log: () => {}}), {code: 'EADDRINUSE'});
  assert.equal(launches, 0); assert.equal((await fetch(instance.url)).status, 200);
});
test('stale desktop-owned paper locks recover saved data while unowned locks block startup', async t => {
  const fixture = setup(t), file = path.join(fixture.dataRoot, 'desktop-session.json');
  const meta = {app: APP, pid: 2147483647, port: 8787, token: 'a'.repeat(64), sessionId: 'b'.repeat(32)};
  fs.writeFileSync(file, JSON.stringify(meta));
  const lock = path.join(fixture.out, '.collector.lock');
  fs.writeFileSync(lock, JSON.stringify({pid: process.pid, desktopSessionId: null}));
  await assert.rejects(startDesktop({...fixture, port: 0, worker: waitForStop, log: () => {}}), /Unowned collection lock/);
  assert.equal(JSON.parse(fs.readFileSync(lock)).pid, process.pid);
  fs.writeFileSync(lock, JSON.stringify({pid: meta.pid, desktopSessionId: meta.sessionId}));
  const instance = await app(t, fixture);
  assert.ok(!fs.existsSync(path.join(fixture.out, '.collector.lock'))); assert.ok(fs.existsSync(path.join(fixture.out, 'ledger.json')));
  instance.stop(); await instance.completion;
  fs.writeFileSync(path.join(fixture.out, '.collector.lock'), '');
  await assert.rejects(startDesktop({...fixture, port: 0, worker: waitForStop, log: () => {}}), /Unowned collection lock/);
});
test('stop refuses a mismatched session without asking the worker to terminate', async t => {
  const fixture = setup(t), instance = await app(t, fixture), file = path.join(fixture.dataRoot, 'desktop-session.json');
  const original = fs.readFileSync(file, 'utf8'), s = JSON.parse(original);
  fs.writeFileSync(file, JSON.stringify({...s, sessionId: 'c'.repeat(32)}));
  await assert.rejects(control('stop', fixture.dataRoot), /does not match/);
  fs.writeFileSync(file, original); assert.equal((await fetch(instance.url)).status, 200);
});
test('Windows launchers handle extracted folder names containing spaces', {skip: process.platform !== 'win32'}, t => {
  const fixture = setup(t), scriptDir = path.join(fixture.codeRoot, 'scripts/crypto'); fs.mkdirSync(scriptDir, {recursive: true});
  fs.writeFileSync(path.join(scriptDir, 'desktop.js'), 'console.log("desktop-action="+process.argv[2]);');
  for (const [filename, action] of [['Start Crypto Paper.cmd', 'start'], ['Open Crypto Dashboard.cmd', 'open'], ['Stop Crypto Paper.cmd', 'stop']]) {
    const target = path.join(fixture.codeRoot, filename); fs.copyFileSync(path.join(__dirname, '..', filename), target);
    const output = execFileSync('cmd.exe', ['/d', '/s', '/c', '""' + target + '""'], {encoding: 'utf8', input: '\r\n', windowsVerbatimArguments: true});
    assert.match(output, new RegExp('desktop-action=' + action));
  }
});

test('main account settings require local authorization and persist independently of the collector', async t => {
  const fixture = setup(t), instance = await app(t, fixture), base = new URL(instance.url).origin;
  const token = readSession(fixture.dataRoot).token;
  const headers = {Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'};
  const url = base + '/desktop/settings';
  assert.equal((await fetch(url)).status, 403);
  const initial = await (await fetch(url, {headers})).json();
  const changed = {...initial, enabled: false, strategy: 'eight-minute', minimumEdge: .08};
  assert.equal((await fetch(url, {method: 'POST', headers, body: JSON.stringify(changed)})).status, 200);
  assert.equal((await (await fetch(url, {headers})).json()).enabled, false);
  assert.equal((await fetch(url, {method: 'POST', headers, body: JSON.stringify({...changed, minimumEdge: -1})})).status, 400);
  const record = JSON.parse(fs.readFileSync(path.join(fixture.dataRoot, 'main-paper-settings.json')));
  assert.equal(record.history.length, 1);
  assert.equal(record.current.minimumEdge, .08);
  await control('stop', fixture.dataRoot);
  await instance.completion;
  const restarted = await app(t, fixture);
  const saved = readSession(fixture.dataRoot);
  assert.equal((await (await fetch(new URL(restarted.url).origin + '/desktop/settings', {headers:{Authorization:'Bearer ' + saved.token}})).json()).enabled, false);
});
