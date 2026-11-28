'use strict';

const store = require('./store');
const { INDEXES } = require('./build');

const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const clamp = (v, min = 0, max = 100) => Math.min(max, Math.max(min, v));
const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);

function limitRatio(code, name, market) {
  if (market === '北交所' || code.endsWith('.BJ')) return 0.3;
  if (market === '创业板' || market === '科创板' || /^(300|301|688|689)/.test(code)) return 0.2;
  return 0.1;
}

const sealedCache = new Map();
const rowMapCache = new Map();
const contextCache = new Map();
let cacheStamp = null;

function syncCacheStamp() {
  const stamp = store.state.meta?.builtAt || '';
  if (stamp !== cacheStamp) {
    cacheStamp = stamp;
    sealedCache.clear();
    rowMapCache.clear();
    contextCache.clear();
  }
}

function getRowMap(date) {
  if (rowMapCache.has(date)) return rowMapCache.get(date);
  const day = store.getDay(date);
  const map = new Map((day?.rows || []).map((r) => [r[0], r]));
  rowMapCache.set(date, map);
  if (rowMapCache.size > 80) rowMapCache.delete(rowMapCache.keys().next().value);
  return map;
}

function getSealed(date) {
  if (sealedCache.has(date)) return sealedCache.get(date);
  const day = store.getDay(date);
  const sealed = new Set();
  const touched = new Set();
  const broken = new Set();
  const limitUp = new Map();
  if (day) {
    for (const row of day.rows) {
      const code = row[0];
      const b = store.state.basicMap.get(code);
      if (!b) continue;
      const pre = Number(row[5]);
      if (!pre || pre <= 0) continue;
      const ratio = limitRatio(code, b.name, b.market);
      const up = row[9] != null ? Number(row[9]) : round2(pre * (1 + ratio));
      const open = Number(row[1]);
      const high = Number(row[2]);
      const low = Number(row[3]);
      const close = Number(row[4]);
      const pct = Number(row[6]);
      const isSealed = close >= up - 0.005;
      const isTouched = high >= up - 0.005;
      if (isSealed) {
        sealed.add(code);
        limitUp.set(code, {
          up,
          oneWord: open >= up - 0.005 && low >= up - 0.005,
        });
      } else if (isTouched) {
        touched.add(code);
        broken.add(code);
      }
    }
  }
  const out = { sealed, touched, broken, limitUp };
  sealedCache.set(date, out);
  if (sealedCache.size > 100) sealedCache.delete(sealedCache.keys().next().value);
  return out;
}

let datesCache = { stamp: '', dates: [] };
function datesAsc() {
  const stamp = `${store.state.meta?.builtAt || ''}|${store.state.days.size}`;
  if (stamp !== datesCache.stamp) {
    datesCache = { stamp, dates: store.sortedDates() };
  }
  return datesCache.dates;
}

function boardCount(code, date, dates, includeToday = true) {
  let i = dates.indexOf(date);
  if (i < 0) return 0;
  if (!includeToday) i -= 1;
  let n = 0;
  while (i >= 0 && n < 20) {
    if (!getSealed(dates[i]).sealed.has(code)) break;
    n += 1;
    i -= 1;
  }
  return n;
}

function limitCount(code, date, dates, lookback) {
  let i = dates.indexOf(date);
  let count = 0;
  const list = [];
  for (let k = 0; k < lookback && i - k >= 0; k += 1) {
    if (getSealed(dates[i - k]).sealed.has(code)) {
      count += 1;
      list.push(dates[i - k]);
    }
  }
  return { count, list };
}

function stockSeries(code, date, dates, n = 60) {
  const out = [];
  let i = dates.indexOf(date);
  for (; i >= 0 && out.length < n; i -= 1) {
    const row = getRowMap(dates[i]).get(code);
    if (row) out.push({ date: dates[i], row });
  }
  return out;
}

function percentile(sorted, value) {
  if (!sorted.length || value == null || !Number.isFinite(value)) return 50;
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] <= value) lo = mid + 1;
    else hi = mid;
  }
  if (sorted.length === 1) return 50;
  return clamp(((lo - 1) / (sorted.length - 1)) * 100);
}

function percentileSmall(values, value) {
  if (!values.length) return 50;
  const sorted = [...values].sort((a, b) => a - b);
  return percentile(sorted, value);
}

const AMOUNT_SCORE = (yi) => {
  if (yi == null) return 40;
  if (yi < 1) return 15;
  if (yi < 3) return 40;
  if (yi < 8) return 68;
  if (yi < 15) return 88;
  if (yi < 30) return 100;
  if (yi < 60) return 94;
  if (yi < 100) return 84;
  return 74;
};

const TURNOVER_SCORE = (t) => {
  if (t == null) return 60;
  if (t < 1) return 20;
  if (t < 3) return 38;
  if (t < 5) return 55;
  if (t < 8) return 68;
  if (t < 12) return 82;
  if (t < 20) return 94;
  if (t < 40) return 100;
  if (t < 60) return 94;
  if (t < 80) return 82;
  return 68;
};

const CAP_SCORE = (mv) => {
  if (mv == null) return 50;
  if (mv < 10) return 28;
  if (mv < 20) return 55;
  if (mv < 30) return 76;
  if (mv < 50) return 92;
  if (mv < 80) return 100;
  if (mv < 150) return 94;
  if (mv < 300) return 78;
  if (mv < 600) return 58;
  if (mv < 1000) return 44;
  return 30;
};

function highScore(stock) {
  if (!stock.high60 || !stock.close) return 50;
  const dist = (stock.close / stock.high60 - 1) * 100;
  if (dist >= -1) return 100;
  if (dist >= -3) return 92;
  if (dist >= -6) return 82;
  if (dist >= -10) return 70;
  if (dist >= -20) return 52;
  if (dist >= -30) return 35;
  return 20;
}

function maScore(stock) {
  const { close, ma5, ma10, ma20 } = stock;
  if (close == null || ma5 == null || ma10 == null || ma20 == null) return 45;
  if (close >= ma5 && ma5 >= ma10 && ma10 >= ma20) return 100;
  if (close >= ma5 && ma5 >= ma10) return 82;
  if (close >= ma20) return 62;
  return 30;
}

function buildStocks(date, dates) {
  const day = store.getDay(date);
  if (!day) return null;
  const basic = store.state.basicMap;
  const sealInfo = getSealed(date);
  const stocks = [];

  for (const row of day.rows) {
    const code = row[0];
    const b = basic.get(code);
    if (!b) continue;
    const sealed = sealInfo.sealed.has(code);
    const touched = sealInfo.touched.has(code);
    const broken = sealInfo.broken.has(code);
    const limit = sealInfo.limitUp.get(code);
    const board = sealed
      ? boardCount(code, date, dates, true)
      : touched
        ? boardCount(code, date, dates, false)
        : 0;
    const l10 = limitCount(code, date, dates, 10);
    const l30 = limitCount(code, date, dates, 30);
    const series = stockSeries(code, date, dates, 60);
    const closes = series.map((s) => s.row[4]);
    const gains = {};
    for (const n of [5, 10, 20, 60]) {
      const base = series[n]?.row[4];
      gains[`gain${n}`] = base ? (row[4] / base - 1) * 100 : null;
    }
    const ma = (n) => (closes.length >= n ? avg(closes.slice(0, n)) : null);
    const highs = series.map((s) => s.row[2]).filter((v) => v != null);
    const high60 = highs.length ? Math.max(...highs) : null;
    let mainNet5 = null;
    let mfCount = 0;
    let mfSum = 0;
    for (let k = 0; k < 5 && k < series.length; k += 1) {
      const v = series[k].row[16];
      if (v != null) {
        mfSum += v;
        mfCount += 1;
      }
    }
    if (mfCount) mainNet5 = mfSum;

    stocks.push({
      code,
      name: b.name,
      industry: b.industry || '其他',
      market: b.market || '',
      area: b.area || '',
      listDate: b.listDate,
      open: row[1],
      high: row[2],
      low: row[3],
      close: row[4],
      pre: row[5],
      pct: row[6],
      amount: row[7],
      vol: row[8],
      upLimit: limit?.up ?? row[9] ?? null,
      turnover: row[10],
      circMv: row[11],
      totalMv: row[12],
      pe: row[13],
      pb: row[14],
      netMF: row[15],
      mainNet: row[16],
      sealed,
      touched,
      broken,
      oneWord: Boolean(limit?.oneWord),
      board,
      limit10: l10.count,
      limit30: l30.count,
      limitDates: l30.list,
      gain5: gains.gain5,
      gain10: gains.gain10,
      gain20: gains.gain20,
      gain60: gains.gain60,
      ma5: ma(5),
      ma10: ma(10),
      ma20: ma(20),
      high60,
      highDist: high60 ? (row[4] / high60 - 1) * 100 : null,
      mainNet5,
      amountYi: row[7] != null ? row[7] / 1e5 : null,
      circMvYi: row[11] != null ? row[11] / 1e4 : null,
      seriesLen: series.length,
    });
  }
  return stocks;
}

function buildPercentiles(stocks) {
  const arr = (key) => stocks.map((s) => s[key]).filter((v) => v != null && Number.isFinite(v)).sort((a, b) => a - b);
  return {
    amount: arr('amount'),
    mainNet: arr('mainNet'),
    mainNet5: arr('mainNet5'),
    gain5: arr('gain5'),
    gain20: arr('gain20'),
    gain60: arr('gain60'),
    turnover: arr('turnover'),
  };
}

function buildSectors(stocks) {
  const map = new Map();
  for (const s of stocks) {
    let sec = map.get(s.industry);
    if (!sec) {
      sec = { name: s.industry, members: [], limitStocks: [], boardRank: new Map(), trendRank: new Map() };
      map.set(s.industry, sec);
    }
    sec.members.push(s);
    if (s.sealed) sec.limitStocks.push(s);
  }

  const raw = [];
  for (const sec of map.values()) {
    sec.members.sort((a, b) => (b.gain20 ?? -999) - (a.gain20 ?? -999));
    sec.trendRank = new Map(sec.members.map((s, i) => [s.code, i + 1]));
    sec.limitStocks.sort((a, b) => b.board - a.board || b.pct - a.pct || b.amount - a.amount);
    sec.boardRank = new Map(sec.limitStocks.map((s, i) => [s.code, i + 1]));
    const up = sec.members.filter((s) => s.pct > 0).length;
    const down = sec.members.filter((s) => s.pct < 0).length;
    const mc = sec.members.filter((s) => s.gain5 != null);
    sec.up = up;
    sec.down = down;
    sec.stockCount = sec.members.length;
    sec.limitUpCount = sec.limitStocks.length;
    sec.brokenCount = sec.members.filter((s) => s.broken).length;
    sec.avgPct = avg(sec.members.map((s) => s.pct).filter((v) => v != null));
    sec.momentum5 = avg(mc.map((s) => s.gain5));
    sec.upRatio = up + down > 0 ? up / (up + down) : 0.5;
    sec.totalAmountYi = sec.members.reduce((a, s) => a + (s.amountYi || 0), 0);
    sec.leader = sec.limitStocks[0] || sec.members[0] || null;
    raw.push(sec);
  }

  const maxLU = Math.max(1, ...raw.map((s) => s.limitUpCount));
  const avgPcts = raw.map((s) => s.avgPct).filter((v) => v != null);
  const moms = raw.map((s) => s.momentum5).filter((v) => v != null);
  for (const sec of raw) {
    const luNorm = Math.sqrt(sec.limitUpCount / maxLU) * 100;
    const breadth = sec.upRatio * 100;
    const pAvg = percentileSmall(avgPcts, sec.avgPct);
    const pMom = percentileSmall(moms, sec.momentum5);
    sec.heat = clamp(0.38 * luNorm + 0.22 * breadth + 0.2 * pAvg + 0.2 * pMom + Math.min(sec.limitUpCount, 8) * 0.8);
  }
  raw.sort((a, b) => b.heat - a.heat || b.limitUpCount - a.limitUpCount);
  return { list: raw, map };
}

function buildIndices(date) {
  const out = [];
  for (const idx of INDEXES) {
    const rows = store.state.indices.filter((r) => r.code === idx.code && r.date <= date);
    rows.sort((a, b) => (a.date < b.date ? -1 : 1));
    const row = rows.length ? rows[rows.length - 1] : null;
    out.push({
      code: idx.code,
      name: idx.name,
      value: row?.close ?? null,
      pct: row?.pct ?? null,
      date: row?.date ?? null,
    });
  }
  return out;
}

function buildMarket(date, stocks, dates) {
  const sealInfo = getSealed(date);
  const limitUp = sealInfo.sealed.size;
  const broken = sealInfo.broken.size;
  const limitDown = stocks.filter((s) => {
    const ratio = limitRatio(s.code, s.name, s.market);
    return s.pct != null && s.pct <= -(ratio * 100) + 0.12;
  }).length;
  const up = stocks.filter((s) => s.pct > 0).length;
  const down = stocks.filter((s) => s.pct < 0).length;
  const flat = stocks.length - up - down;
  const totalAmountYi = stocks.reduce((a, s) => a + (s.amountYi || 0), 0);
  const sealRate = limitUp + broken > 0 ? (limitUp / (limitUp + broken)) * 100 : 0;

  const boardCounts = {};
  for (const s of stocks) {
    if (!s.sealed || s.board < 1) continue;
    boardCounts[s.board] = (boardCounts[s.board] || 0) + 1;
  }
  const maxBoard = Math.max(0, ...Object.keys(boardCounts).map(Number));
  const ladder = Object.keys(boardCounts)
    .map(Number)
    .sort((a, b) => b - a)
    .map((board) => ({
      board,
      count: boardCounts[board],
      stocks: stocks
        .filter((s) => s.sealed && s.board === board)
        .sort((a, b) => b.amount - a.amount)
        .map((s) => ({
          code: s.code,
          name: s.name,
          industry: s.industry,
          pct: s.pct,
          amountYi: s.amountYi,
          turnover: s.turnover,
        })),
    }));

  const breadth = up + down > 0 ? up / (up + down) : 0.5;
  const luScore = Math.min(limitUp / 90, 1) * 100;
  const heightScore = Math.min(maxBoard / 8, 1) * 100;
  const downPenalty = Math.min(limitDown * 4, 30) * 0.6;
  const sentiment = clamp(0.3 * luScore + 0.22 * sealRate + 0.26 * breadth * 100 + 0.22 * heightScore - downPenalty);
  let label = '冰点';
  if (sentiment >= 78) label = '高潮';
  else if (sentiment >= 62) label = '升温';
  else if (sentiment >= 45) label = '分歧';
  else if (sentiment >= 30) label = '退潮';

  return {
    date,
    sentiment: Math.round(sentiment),
    label,
    limitUp,
    limitDown,
    broken,
    sealRate: Math.round(sealRate * 10) / 10,
    maxBoard,
    up,
    down,
    flat,
    totalAmountYi: Math.round(totalAmountYi * 10) / 10,
    boardCounts,
    ladder,
    indices: buildIndices(date),
    datesCount: dates.length,
  };
}

function getContext(date) {
  syncCacheStamp();
  const target = date || store.getDay()?.d;
  if (!target) return null;
  const cached = contextCache.get(target);
  if (cached) return cached;
  const dates = datesAsc();
  if (!dates.includes(target)) return null;
  const stocks = buildStocks(target, dates);
  if (!stocks) return null;
  const pct = buildPercentiles(stocks);
  const sectors = buildSectors(stocks);
  const market = buildMarket(target, stocks, dates);
  const day = store.getDay(target);
  const topMap = new Map();
  for (const t of day.tl || []) topMap.set(t.code, t);
  const byCode = new Map(stocks.map((s) => [s.code, s]));
  const ctx = {
    date: target,
    dates,
    day,
    stocks,
    byCode,
    pct,
    sectors: sectors.list,
    sectorMap: sectors.map,
    market,
    topMap,
    maxBoard: market.maxBoard,
    builtAt: Date.now(),
  };
  contextCache.set(target, ctx);
  if (contextCache.size > 3) contextCache.delete(contextCache.keys().next().value);
  return ctx;
}

function getAvailableDates() {
  const dates = store.state.meta?.dates || store.sortedDates();
  return [...dates].reverse().map((d) => ({
    date: d,
    full: Boolean(store.getDay(d)?.full),
  }));
}

module.exports = {
  getContext,
  getAvailableDates,
  getSealed,
  getRowMap,
  boardCount,
  limitCount,
  stockSeries,
  percentile,
  limitRatio,
  datesAsc,
  highScore,
  maScore,
  AMOUNT_SCORE,
  TURNOVER_SCORE,
  CAP_SCORE,
  clamp,
  round2,
};
