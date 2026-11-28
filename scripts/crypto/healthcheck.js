'use strict';
const fs = require('node:fs');
const path = require('node:path');
const root = process.env.CRYPTO_DATA_ROOT || path.join(__dirname, '../..');
try {
  const status = JSON.parse(fs.readFileSync(path.join(root, 'docs/data/crypto/status.json'), 'utf8'));
  const age = Date.now() - Date.parse(status.at);
  if (status.health !== 'OK' || !Number.isFinite(age) || age < 0 || age > 90000) process.exitCode = 1;
} catch {process.exitCode = 1;}
