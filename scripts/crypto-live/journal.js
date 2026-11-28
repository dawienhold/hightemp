'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {checkRisk, validOrderPlan} = require('./risk');
function apply(records, event) {
  if (event.type === 'RESERVE') {
    const p = event.plan;
    if (!validOrderPlan(p)) throw new Error('Invalid journal reservation');
    if (records[p.idempotencyKey] || Object.values(records).some(r => r.market === p.market)) throw new Error('Duplicate intent');
    records[p.idempotencyKey] = {...p, status: 'RESERVED', actualCost: 0, filledQuantity: 0}; return;
  }
  const r = records[event.key]; if (!r) throw new Error('Unknown intent');
  if (event.type === 'UNKNOWN') {if (!['RESERVED', 'UNKNOWN', 'ACKNOWLEDGED', 'PARTIAL'].includes(r.status)) throw new Error('Execution is final or halted'); r.status = 'UNKNOWN'; return;}
  if (event.type === 'RECONCILE') {
    const x = event.report;
    if (['SETTLED', 'REJECTED', 'HALTED'].includes(r.status)) throw new Error('Intent is final');
    if (!['ACKNOWLEDGED', 'PARTIAL', 'FILLED', 'CANCELED', 'REJECTED'].includes(x.status) || (typeof x.orderId !== 'string' || !x.orderId.trim()) ||
        !Number.isFinite(x.filledQuantity) || x.filledQuantity < r.filledQuantity || x.filledQuantity > r.quantity + 1e-8 ||
        !Number.isFinite(x.actualCost) || x.actualCost < r.actualCost ||
        (x.filledQuantity === 0 && x.actualCost !== 0) || (x.filledQuantity > 0 && x.actualCost <= 0) ||
        (['ACKNOWLEDGED', 'REJECTED'].includes(x.status) && x.filledQuantity !== 0) ||
        (x.status === 'PARTIAL' && !(x.filledQuantity > 0 && x.filledQuantity < r.quantity)) ||
        (x.status === 'FILLED' && x.filledQuantity !== r.quantity) ||
        (r.orderId && r.orderId !== x.orderId)) throw new Error('Invalid or regressive reconciliation');
    if (r.status === 'CANCELED' || r.status === 'FILLED') {
      if (x.status !== r.status || x.actualCost !== r.actualCost || x.filledQuantity !== r.filledQuantity) throw new Error('Terminal execution changed');
    }
    Object.assign(r, {status: x.status, orderId: x.orderId, actualCost: x.actualCost, filledQuantity: x.filledQuantity});
    if (r.actualCost > r.maxCost + 1e-8) r.status = 'HALTED';
    return;
  }
  if (event.type === 'SETTLE') {
    if (!['FILLED', 'CANCELED'].includes(r.status) || event.market !== r.market || event.official !== true || ![0, 1].includes(event.result) || !Number.isFinite(Date.parse(event.at))) throw new Error('Confirmed official settlement required');
    r.payout = (r.side === 'UP' ? event.result : 1 - event.result) * r.filledQuantity;
    r.pnl = r.payout - r.actualCost; r.settledAt = event.at; r.status = 'SETTLED'; return;
  }
  throw new Error('Unknown journal event');
}
function openJournal(directory) {
  fs.mkdirSync(directory, {recursive: true, mode: 0o700});
  const lock = path.join(directory, 'writer.lock'), fd = fs.openSync(lock, 'wx', 0o600);
  const file = path.join(directory, 'orders.jsonl'); let records = {}, sequence = 0, closed = false, writeFailed = false;
  try {
    if (fs.existsSync(file)) {
      const data = fs.readFileSync(file, 'utf8');
      if (data && !data.endsWith('\n')) throw new Error('Incomplete journal tail; manual reconciliation required');
      for (const line of data.split('\n').filter(Boolean)) {
        const event = JSON.parse(line);
        if (event.sequence !== ++sequence) throw new Error('Journal sequence mismatch'); apply(records, event);
      }
    }
  } catch (e) {fs.closeSync(fd); fs.unlinkSync(lock); throw e;}
  function append(event) {
    if (closed || writeFailed) throw new Error('Journal closed or requires recovery after a write failure');
    const draft = structuredClone(records); apply(draft, event);
    try {
      const log = fs.openSync(file, 'a', 0o600);
      try {fs.writeFileSync(log, JSON.stringify({...event, sequence: sequence + 1}) + '\n'); fs.fsyncSync(log);} finally {fs.closeSync(log);}
      if (process.platform !== 'win32') {
        const directoryFd = fs.openSync(directory, 'r');
        try {fs.fsyncSync(directoryFd);} finally {fs.closeSync(directoryFd);}
      }
    } catch (e) {writeFailed = true; throw e;}
    records = draft; sequence++;
  }
  return {get records() {return structuredClone(records);},
    reserve(proposed, account, cfg, now) {
      const result = checkRisk(records, proposed, account, cfg, now);
      if (!result.ok) throw new Error(result.reasons.join('; ')); append({type: 'RESERVE', plan: proposed});
    },
    unknown: key => append({type: 'UNKNOWN', key}),
    reconcile: (key, report) => append({type: 'RECONCILE', key, report}),
    settle: (key, market, result, at) => append({type: 'SETTLE', key, market, result, at, official: true}),
    close() {if (!closed) {closed = true; fs.closeSync(fd); fs.unlinkSync(lock);}}
  };
}
module.exports = {openJournal};
