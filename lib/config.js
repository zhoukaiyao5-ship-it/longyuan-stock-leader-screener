'use strict';

const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'config.json');

const defaults = {
  token: '',
  host: '127.0.0.1',
  port: 8787,
  cacheDays: 60,
  fullDays: 30,
  topListDays: 10,
  requestIntervalMs: 330,
  autoRefresh: true,
  autoRefreshMaxAgeHours: 0,
  refreshCooldownMs: 300000,
  serverChanKey: '',
  serverChanMode: 'stock',
  serverChanPollMs: 5000,
  serverChanEndpoint: '',
  adminToken: '',
};

let fileConfig = {};
try {
  fileConfig = JSON.parse(fs.readFileSync(FILE, 'utf8'));
} catch {
  fileConfig = {};
}

function boolEnv(name, fallback) {
  const v = process.env[name];
  if (v == null || v === '') return fallback;
  return /^(1|true|yes|on)$/i.test(v);
}

function numEnv(name, fallback) {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

const config = { ...defaults, ...fileConfig };
if (process.env.TUSHARE_TOKEN) config.token = process.env.TUSHARE_TOKEN;
if (process.env.HOST) config.host = process.env.HOST;
config.port = numEnv('PORT', Number(config.port) || 8787);
config.cacheDays = numEnv('CACHE_DAYS', Number(config.cacheDays) || 60);
config.fullDays = numEnv('FULL_DAYS', Number(config.fullDays) || 30);
config.topListDays = numEnv('TOP_LIST_DAYS', Number(config.topListDays) || 10);
config.requestIntervalMs = numEnv('REQUEST_INTERVAL_MS', Number(config.requestIntervalMs) || 330);
config.autoRefresh = boolEnv('AUTO_REFRESH', Boolean(config.autoRefresh));
config.autoRefreshMaxAgeHours = numEnv(
  'AUTO_REFRESH_MAX_AGE_HOURS',
  Number(config.autoRefreshMaxAgeHours) || 0,
);
config.refreshCooldownMs = numEnv(
  'REFRESH_COOLDOWN_MS',
  Number(config.refreshCooldownMs) || 300000,
);
if (process.env.SERVERCHAN_KEY) config.serverChanKey = String(process.env.SERVERCHAN_KEY).trim();
if (process.env.SERVERCHAN_MODE) config.serverChanMode = String(process.env.SERVERCHAN_MODE).trim().toLowerCase();
if (process.env.SERVERCHAN_POLL_MS) config.serverChanPollMs = numEnv('SERVERCHAN_POLL_MS', 5000);
if (process.env.SERVERCHAN_ENDPOINT) config.serverChanEndpoint = String(process.env.SERVERCHAN_ENDPOINT).trim();
if (process.env.ADMIN_TOKEN) config.adminToken = String(process.env.ADMIN_TOKEN).trim();
config.serverChanMode = ['stock', 'important', 'all'].includes(config.serverChanMode)
  ? config.serverChanMode
  : 'stock';
config.serverChanPollMs = Math.max(3000, Number(config.serverChanPollMs) || 5000);

module.exports = config;
