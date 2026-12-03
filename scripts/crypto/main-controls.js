'use strict';
const C = require('./core');
function defaults(cfg) {
  return {enabled: true, strategy: 'original', minimumEdge: cfg.minimumEdge, nightStart: 20, nightEnd: 6, revision: 0};
}
function validate(value) {
  if (!value || typeof value.enabled !== 'boolean' ||
      !['original', 'one-minute', 'eight-minute', 'night'].includes(value.strategy) ||
      !Number.isFinite(value.minimumEdge) || value.minimumEdge < 0 || value.minimumEdge > .3 ||
      !Number.isInteger(value.nightStart) || value.nightStart < 0 || value.nightStart > 23 ||
      !Number.isInteger(value.nightEnd) || value.nightEnd < 0 || value.nightEnd > 23 || value.nightStart === value.nightEnd) {
    throw new Error('Choose a valid strategy, edge from 0 to 30 cents, and different night start/end hours.');
  }
  return {enabled: value.enabled, strategy: value.strategy, minimumEdge: value.minimumEdge,
    nightStart: value.nightStart, nightEnd: value.nightEnd};
}
function decision(settings, m, book, value, model, at, cfg) {
  if (!settings) return C.decision(m, book, value, model, at, cfg);
  const wait = reason => ({status: 'WAIT', reasons: [reason], candidate: null});
  if (!settings.enabled) return wait('Main paper entries paused');
  if (settings.strategy !== 'original') {
    if (m.asset !== 'btc' || m.horizon !== '15m') return wait('Selected main strategy uses BTC 15-minute markets');
    const delay = settings.strategy === 'one-minute' ? 60 : 480;
    if (at - Date.parse(m.startAt) < delay * 1000) return wait('Waiting for selected entry time');
  }
  if (settings.strategy === 'night') {
    const hour = Number(new Intl.DateTimeFormat('en-US', {timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23'}).format(new Date(at)));
    const active = settings.nightStart < settings.nightEnd ?
      hour >= settings.nightStart && hour < settings.nightEnd :
      hour >= settings.nightStart || hour < settings.nightEnd;
    if (!active) return wait('Outside selected nighttime hours (Eastern)');
  }
  return C.decision(m, book, value, model, at, {...cfg, minimumEdge: settings.minimumEdge});
}
module.exports = {defaults, validate, decision};
