'use strict';
const {createInterface} = require('node:readline/promises');
const {Writable} = require('node:stream');
const {createAdapter} = require('./adapter');

// Read through a terminal without echoing either credential. Automation can
// supply the same process-scoped variables that the preflight command checks.
async function readCredential(label, configured) {
  if (configured?.trim()) return configured.trim();
  if (!process.stdin.isTTY) throw new Error('Open the connection shortcut in an interactive terminal.');
  const silent = new Writable({write(_data, _encoding, done) {done();}});
  const prompt = createInterface({input: process.stdin, output: silent, terminal: true, historySize: 0});
  prompt.on('SIGINT', () => prompt.close());
  process.stderr.write(label + ' (input hidden, press Enter): ');
  try {
    const value = (await prompt.question('')).trim();
    if (!value) throw new Error('A Key ID and Secret Key are required.');
    return value;
  } finally {
    prompt.close();
    silent.end();
    process.stderr.write('\n');
  }
}

async function checkConnection(adapter) {
  const account = await adapter.balances();
  if (!Array.isArray(account?.balances)) throw new Error('Unexpected account response.');
  return 'Connected. Polymarket US accepted the signed account request.';
}

async function main() {
  const keyId = await readCredential('Polymarket US Key ID', process.env.POLYMARKET_KEY_ID);
  const secretKey = await readCredential('Polymarket US Secret Key', process.env.POLYMARKET_SECRET_KEY);
  const adapter = createAdapter({keyId, secretKey});
  try {
    console.log(await checkConnection(adapter));
  } catch (error) {
    // API bodies and parser errors can contain private account data.
    const status = error.message.match(/\(HTTP (\d{3})\)$/)?.[1];
    if (status === '401' || status === '403') {
      throw new Error('Access denied (HTTP ' + status + '). Check the key pair, verified account and Windows clock.');
    }
    if (status) throw new Error('Polymarket US returned HTTP ' + status + '.');
    if (error.message === 'Valid Polymarket US API credentials required') throw new Error('Check the Secret Key format.');
    throw new Error('Could not verify the account response. Check connectivity and retry.');
  }
}

if (require.main === module) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = {checkConnection};
