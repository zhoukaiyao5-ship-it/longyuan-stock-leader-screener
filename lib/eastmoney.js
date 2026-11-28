'use strict';

const BASE = 'https://push2.eastmoney.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const REFERER = 'https://quote.eastmoney.com/';
const DETAIL_COUNT = 600;
const REQUEST_GAP = 90;

let lastRequestAt = 0;
let queue = Promise.resolve();

const quoteCache = { ts: 0, data: null };
const tickCache = new Map();
const inflightTicks = new Map();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function enqueue(fn) {
  const run = async () => {
    const wait = Math.max(0, REQUEST_GAP - (Date.now() - lastRequestAt));
    if (wait) await sleep(wait);
    lastRequestAt = Date.now();
    return fn();
  };
  const p = queue.then(run, run);
  queue = p.then(() => undefined, () => undefined);
  return p;
}

async function requestJson(url, retries = 2) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, Referer: REFERER, Accept: 'application/json,text/plain,*/*' },
        signal: AbortSignal.timeout(9000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (json.rc !== undefined && json.rc !== 0) throw new Error(`rc=${json.rc}`);
      return json;
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await sleep(500 + attempt * 700);
    }
  }
  throw lastErr;
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function marketForCode(code) {
  if (/^(6|68|689)/.test(code)) return 1;
  return 0;
}

function secidForCode(code) {
  return `${marketForCode(code)}.${code}`;
}

async function fetchLeaders(limit = 10) {
  const url =
    `${BASE}/api/qt/clist/get?pn=1&pz=200&po=1&np=1&fltt=2&invt=2&fid=f3` +
    `&fs=m:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23` +
    `&fields=f2,f3,f5,f6,f8,f12,f14,f15,f16,f17,f18,f20`;
  const json = await enqueue(() => requestJson(url));
  const rows = Array.isArray(json.data?.diff) ? json.data.diff : [];
  const pool = [];
  for (const r of rows) {
    const code = String(r.f12 || '');
    const name = String(r.f14 || '');
    if (!code || !name) continue;
    if (/ST|退/i.test(name)) continue;
    if (/^(4|8|92)/.test(code)) continue;
    const price = num(r.f2);
    const pct = num(r.f3);
    const amount = num(r.f6);
    const turnover = num(r.f8);
    if (price == null || price <= 0 || pct == null || amount == null) continue;
    if (amount < 100000000 || turnover == null || turnover < 1) continue;
    if (pct < 2) continue;
    pool.push({
      code,
      name,
      secid: secidForCode(code),
      market: marketForCode(code) === 1 ? 'SH' : 'SZ',
      price,
      pct,
      amount,
      amountYi: amount / 1e8,
      turnover,
      high: num(r.f15),
      low: num(r.f16),
      open: num(r.f17),
      preClose: num(r.f18),
      totalMv: num(r.f20),
    });
  }
  const byPct = [...pool].sort((a, b) => b.pct - a.pct).slice(0, 6);
  const liquid = pool.filter((s) => s.pct >= 5);
  const byAmount = [...(liquid.length >= 6 ? liquid : pool)]
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 6);
  const seen = new Set();
  const leaders = [];
  for (const s of [...byPct, ...byAmount]) {
    if (seen.has(s.code)) continue;
    seen.add(s.code);
    leaders.push(s);
    if (leaders.length >= limit) break;
  }
  return leaders;
}

async function getLeaders(limit = 10, force = false) {
  if (!force && quoteCache.data && Date.now() - quoteCache.ts < 6000) return quoteCache.data;
  const data = await fetchLeaders(limit);
  quoteCache.ts = Date.now();
  quoteCache.data = data;
  return data;
}

async function getQuotesByCodes(codes) {
  const list = [...new Set((codes || []).filter(Boolean))];
  if (!list.length) return new Map();
  const secids = list
    .map((code) => {
      const m = /^(\d{6})\.(SH|SZ|BJ)$/.exec(code);
      if (!m) return null;
      const market = m[2] === 'SH' ? 1 : m[2] === 'BJ' ? 0 : 0;
      return `${market}.${m[1]}`;
    })
    .filter(Boolean);
  if (!secids.length) return new Map();
  const url =
    `${BASE}/api/qt/ulist.np/get?fltt=2&invt=2&secids=${encodeURIComponent(secids.join(','))}` +
    `&fields=f2,f3,f5,f6,f8,f12,f14,f15,f16,f17,f18,f20`;
  const json = await enqueue(() => requestJson(url));
  const rows = Array.isArray(json.data?.diff) ? json.data.diff : [];
  const out = new Map();
  for (const r of rows) {
    const code = String(r.f12 || '');
    if (!code) continue;
    const suffix = code.startsWith('6') ? 'SH' : secids.some((s) => s.endsWith(`.${code}`)) ? 'SZ' : 'SZ';
    const tsCode = `${code}.${suffix}`;
    const price = num(r.f2);
    const pct = num(r.f3);
    const amount = num(r.f6);
    if (price == null || price <= 0) continue;
    out.set(tsCode, {
      code: tsCode,
      name: String(r.f14 || ''),
      secid: `${code.startsWith('6') ? 1 : 0}.${code}`,
      price,
      pct,
      amount: amount || 0,
      amountYi: (amount || 0) / 1e8,
      turnover: num(r.f8),
      high: num(r.f15),
      low: num(r.f16),
      open: num(r.f17),
      preClose: num(r.f18),
      totalMv: num(r.f20),
    });
  }
  return out;
}

function parseTick(text) {
  const parts = String(text).split(',');
  if (parts.length < 5) return null;
  const time = parts[0];
  const price = Number(parts[1]);
  const volumeLots = Number(parts[2]);
  const orderCount = Number(parts[3]);
  const direction = Number(parts[4]);
  if (!Number.isFinite(price) || !Number.isFinite(volumeLots) || price <= 0 || volumeLots <= 0) return null;
  return {
    time,
    price,
    volumeLots,
    orderCount: Number.isFinite(orderCount) && orderCount > 0 ? orderCount : 1,
    direction: direction === 1 ? 'sell' : direction === 2 ? 'buy' : 'neutral',
    amount: price * volumeLots * 100,
  };
}

async function fetchTicks(secid) {
  const url =
    `${BASE}/api/qt/stock/details/get?secid=${encodeURIComponent(secid)}` +
    `&fields1=f1,f2,f3,f4&fields2=f51,f52,f53,f54,f55&pos=-${DETAIL_COUNT}`;
  const json = await enqueue(() => requestJson(url));
  const rows = Array.isArray(json.data?.details) ? json.data.details : [];
  return rows.map(parseTick).filter(Boolean);
}

async function getTicks(secid, force = false) {
  const cached = tickCache.get(secid);
  if (!force && cached && Date.now() - cached.ts < 2600) return cached.data;
  if (inflightTicks.has(secid)) {
    try {
      return await inflightTicks.get(secid);
    } catch {
      return cached?.data || [];
    }
  }
  const p = fetchTicks(secid)
    .then((data) => {
      tickCache.set(secid, { ts: Date.now(), data });
      return data;
    })
    .catch((err) => {
      if (cached) return cached.data;
      throw err;
    })
    .finally(() => inflightTicks.delete(secid));
  inflightTicks.set(secid, p);
  return p;
}

module.exports = {
  getLeaders,
  getQuotesByCodes,
  getTicks,
  secidForCode,
  marketForCode,
  DETAIL_COUNT,
};
