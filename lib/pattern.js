'use strict';

/**
 * 龙头启动前形态（首板前 10 日 K 线）
 *
 * 样本：缓存区间内出现 ≥3 连板（前三板）的龙头，取其首板启动前 10 个交易日
 * （不含首板当天、且窗口内无涨停）的 K 线特征，统计中位数/四分位。
 * 筛选：当前股票最近 10 日形态与龙头启动前形态的相似度。
 */

const market = require('./market');

const WINDOW = 10;
const MIN_RUN = 3;
const MIN_SAMPLES = 5;
const MODEL_VERSION = 'v2';
// 2026-12-25 缓存内滚动校验：未来 10 日走出 3 连板为正样本；按日期切分训练/测试
const VALIDATION = {
  asOf: '2026-12-25',
  horizon: 10,
  rows: 54204,
  positives: 207,
  baseRate: 0.38,
  aucAll: 0.657,
  aucTest: 0.589,
  score75Lift: 2.15,
  note: '相对 v1 的随机排序（AUC≈0.50）有改善，但样本仅 60 个交易日，仍需更长周期验证。',
};

const FEATURE_KEYS = [
  'amp10',
  'retStd',
  'volRatio',
  'amtCv',
  'maDisp',
  'closeVsMa20',
  'highDist',
  'rangePos',
  'ret20',
  'ret5',
  'last3Ret',
  'main5Ratio',
  'smallBodyRatio',
  'dojiRatio',
  'bigDropDays',
  'turnoverAvg',
];

const FALLBACK = {
  amp10: 4.2,
  retStd: 2.4,
  volRatio: 0.85,
  amtCv: 0.35,
  maDisp: 2.5,
  closeVsMa20: 0,
  highDist: -10,
  rangePos: 0.55,
  ret20: 0,
  ret5: 0,
  last3Ret: 0,
  main5Ratio: 0.02,
  smallBodyRatio: 0.5,
  dojiRatio: 0.25,
  bigDropDays: 0,
  turnoverAvg: 5,
};

const MIN_TOL = {
  amp10: 0.9,
  retStd: 0.9,
  volRatio: 0.24,
  amtCv: 0.16,
  maDisp: 1.3,
  closeVsMa20: 2.5,
  highDist: 5.5,
  rangePos: 0.2,
  ret20: 8,
  ret5: 4,
  last3Ret: 3,
  main5Ratio: 0.035,
  smallBodyRatio: 0.13,
  dojiRatio: 0.16,
  bigDropDays: 1.2,
  turnoverAvg: 3,
};

const clamp = market.clamp;
const round1 = (v) => Math.round(v * 10) / 10;
const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);
const std = (arr) => {
  if (arr.length < 2) return 0;
  const m = avg(arr);
  return Math.sqrt(arr.reduce((a, b) => a + (b - m) ** 2, 0) / arr.length);
};

function quantile(sorted, q) {
  if (!sorted.length) return null;
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function series(ctx, code, endIdx, n) {
  const out = [];
  for (let i = endIdx; i >= 0 && out.length < n; i -= 1) {
    const row = market.getRowMap(ctx.dates[i]).get(code);
    if (row) out.push({ idx: i, row });
  }
  return out.reverse();
}

function featureAt(ctx, code, endIdx) {
  if (endIdx < WINDOW - 1) return null;
  const bars = series(ctx, code, endIdx, 60);
  if (bars.length < 20) return null;
  const recent = bars.slice(-WINDOW);
  if (recent.length < 8) return null;

  const amps = [];
  const pcts = [];
  const amounts = [];
  const turns = [];
  let small = 0;
  let doji = 0;
  let bigDrop = 0;
  let valid = 0;

  for (const { row } of recent) {
    const pre = Number(row[5]);
    const open = Number(row[1]);
    const high = Number(row[2]);
    const low = Number(row[3]);
    const close = Number(row[4]);
    if (!(pre > 0) || !Number.isFinite(close)) continue;
    const pct = row[6] != null ? Number(row[6]) : (close / pre - 1) * 100;
    const amp = ((high - low) / pre) * 100;
    const body = (Math.abs(close - open) / pre) * 100;
    valid += 1;
    if (Number.isFinite(amp)) amps.push(amp);
    if (Number.isFinite(pct)) pcts.push(pct);
    if (body <= 2 && Math.abs(pct) <= 3.5) small += 1;
    if (body <= 1) doji += 1;
    if (pct <= -5) bigDrop += 1;
    if (row[7] != null && Number(row[7]) > 0) amounts.push(Number(row[7]));
    if (row[10] != null && Number(row[10]) > 0) turns.push(Number(row[10]));
  }
  if (valid < 6 || amps.length < 5 || amounts.length < 6) return null;

  const amp10 = avg(amps);
  const retStd = std(pcts);
  const smallBodyRatio = valid ? small / valid : null;
  const dojiRatio = valid ? doji / valid : null;

  // 当日弹性与量能变化（用于 v2 模型）
  const lastBar = recent[recent.length - 1]?.row;
  const lastPre = lastBar ? Number(lastBar[5]) : 0;
  const todayRange =
    lastBar && lastPre > 0
      ? ((Number(lastBar[2]) - Number(lastBar[3])) / lastPre) * 100
      : null;
  const prevBars = bars.slice(-6, -1);
  const prevAmts = prevBars.map((b) => Number(b.row[7]) || 0).filter((v) => v > 0);
  const todayAmt = lastBar ? Number(lastBar[7]) || 0 : 0;
  const prevAvgAmt = prevAmts.length ? avg(prevAmts) : 0;
  const todayVol = prevAvgAmt > 0 ? todayAmt / prevAvgAmt : null;

  // 成交量：后 5 日 / 前 5 日（窗口不足 10 日时按前后半段）
  const half = Math.floor(amounts.length / 2);
  const firstAvg = avg(amounts.slice(0, Math.max(1, half)));
  const lastAvg = avg(amounts.slice(-Math.max(1, half)));
  const volRatio = firstAvg > 0 ? lastAvg / firstAvg : null;
  const amtAvg = avg(amounts);
  const amtCv = amtAvg > 0 ? std(amounts) / amtAvg : null;

  const closes = bars.map((b) => Number(b.row[4])).filter((v) => Number.isFinite(v));
  if (closes.length < 20) return null;
  const close = closes[closes.length - 1];
  const ma5 = avg(closes.slice(-5));
  const ma10 = avg(closes.slice(-10));
  const ma20 = avg(closes.slice(-20));
  const maDisp = ma20 ? ((Math.max(ma5, ma10, ma20) - Math.min(ma5, ma10, ma20)) / avg([ma5, ma10, ma20])) * 100 : null;
  const closeVsMa20 = ma20 ? (close / ma20 - 1) * 100 : null;

  const highs = bars.map((b) => Number(b.row[2])).filter((v) => Number.isFinite(v));
  const lows = bars.map((b) => Number(b.row[3])).filter((v) => Number.isFinite(v));
  const high60 = highs.length ? Math.max(...highs) : null;
  const low60 = lows.length ? Math.min(...lows) : null;
  const highDist = high60 ? (close / high60 - 1) * 100 : null;
  const rangePos = high60 != null && low60 != null && high60 > low60 ? (close - low60) / (high60 - low60) : null;

  const c20 = closes.length > 20 ? closes[closes.length - 21] : null;
  const c5 = closes.length > 5 ? closes[closes.length - 6] : null;
  const c3 = closes.length > 3 ? closes[closes.length - 4] : null;
  const ret20 = c20 ? (close / c20 - 1) * 100 : null;
  const ret5 = c5 ? (close / c5 - 1) * 100 : null;
  const last3Ret = c3 ? (close / c3 - 1) * 100 : null;

  // 主力净额口径：row[16] 为万元，row[7] 为千元 -> 万元 = row[7]/10
  const last5 = recent.slice(-5);
  const mainVals = last5.map((b) => b.row[16]).filter((v) => v != null && Number.isFinite(Number(v))).map(Number);
  const last5Amt = last5.reduce((a, b) => a + (Number(b.row[7]) || 0), 0);
  const main5Ratio = mainVals.length >= 3 && last5Amt > 0 ? mainVals.reduce((a, b) => a + b, 0) / (last5Amt / 10) : null;

  let limitInWindow = 0;
  for (const b of recent) {
    if (market.getSealed(ctx.dates[b.idx]).sealed.has(code)) limitInWindow += 1;
  }

  return {
    windowDates: recent.map((b) => ctx.dates[b.idx]),
    endDate: ctx.dates[endIdx],
    close,
    amp10,
    retStd,
    volRatio,
    amtCv,
    ma5,
    ma10,
    ma20,
    maDisp,
    closeVsMa20,
    high60,
    low60,
    highDist,
    rangePos,
    ret20,
    ret5,
    last3Ret,
    main5Ratio,
    smallBodyRatio,
    dojiRatio,
    bigDropDays: bigDrop,
    turnoverAvg: turns.length ? avg(turns) : null,
    todayRange,
    todayVol,
    limitInWindow,
  };
}

function statBlock(values) {
  const arr = values.filter((v) => v != null && Number.isFinite(Number(v))).map(Number).sort((a, b) => a - b);
  if (!arr.length) return null;
  return {
    n: arr.length,
    mean: arr.reduce((a, b) => a + b, 0) / arr.length,
    median: quantile(arr, 0.5),
    p25: quantile(arr, 0.25),
    p75: quantile(arr, 0.75),
  };
}

function buildProfile(ctx) {
  const idx = ctx.dates.indexOf(ctx.date);
  const dates = ctx.dates.slice(0, idx + 1);
  const sealedByDate = dates.map((d) => market.getSealed(d).sealed);
  const byCode = new Map();
  sealedByDate.forEach((set, i) => {
    for (const code of set) {
      if (!byCode.has(code)) byCode.set(code, []);
      byCode.get(code).push(i);
    }
  });

  const samples = [];
  const events = [];
  for (const [code, idxs] of byCode) {
    const stock = ctx.byCode.get(code);
    if (!stock) continue;
    if (/ST|退/i.test(stock.name || '')) continue;
    if (stock.market === '北交所') continue;
    idxs.sort((a, b) => a - b);
    let k = 0;
    while (k < idxs.length) {
      let j = k;
      while (j + 1 < idxs.length && idxs[j + 1] === idxs[j] + 1) j += 1;
      const runLen = j - k + 1;
      const start = idxs[k];
      if (runLen >= MIN_RUN && start >= 20) {
        const f = featureAt(ctx, code, start - 1);
        if (f && f.limitInWindow === 0 && f.windowDates.length >= 8) {
          samples.push(f);
          events.push({ code, startDate: dates[start], runLen });
        }
      }
      k = j + 1;
    }
  }

  const stats = {};
  for (const key of FEATURE_KEYS) stats[key] = statBlock(samples.map((s) => s[key]));
  const targets = {};
  const tolerances = {};
  for (const key of FEATURE_KEYS) {
    const st = stats[key];
    targets[key] = st ? st.median : FALLBACK[key];
    const iqr = st ? st.p75 - st.p25 : 0;
    tolerances[key] = Math.max(MIN_TOL[key] || 1, iqr * 1.15 || 0);
  }

  events.sort((a, b) => (a.startDate < b.startDate ? 1 : -1));
  return {
    ok: samples.length > 0,
    window: WINDOW,
    minRun: MIN_RUN,
    sampleCount: samples.length,
    stockCount: new Set(events.map((e) => e.code)).size,
    dateStart: dates[Math.max(0, Math.min(...events.map((e) => dates.indexOf(e.startDate))))] || null,
    dateEnd: dates[idx] || null,
    asOf: ctx.date,
    stats,
    targets,
    tolerances,
    fallback: samples.length < MIN_SAMPLES,
    events: events.slice(0, 12).map((e) => ({ ...e, name: ctx.byCode.get(e.code)?.name || e.code })),
  };
}

function getProfile(ctx) {
  if (ctx._patternProfile) return ctx._patternProfile;
  ctx._patternProfile = buildProfile(ctx);
  return ctx._patternProfile;
}

function publicProfile(profile) {
  if (!profile) return null;
  const r2 = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 100) / 100);
  const stats = {};
  for (const key of FEATURE_KEYS) {
    const st = profile.stats?.[key];
    if (!st) continue;
    stats[key] = { n: st.n, median: r2(st.median), p25: r2(st.p25), p75: r2(st.p75) };
  }
  return {
    asOf: profile.asOf,
    window: profile.window,
    minRun: profile.minRun,
    sampleCount: profile.sampleCount,
    stockCount: profile.stockCount,
    fallback: profile.fallback,
    dateStart: profile.dateStart,
    dateEnd: profile.dateEnd,
    model: { version: MODEL_VERSION, validation: VALIDATION },
    stats,
    targets: profile.targets,
    tolerances: profile.tolerances,
    events: profile.events,
  };
}

const DIST_KEYS = [
  'turnover',
  'turnoverAvg',
  'todayRange',
  'amp10',
  'closeVsMa20',
  'highDist',
  'ret5',
  'rangePos',
  'volRatio',
  'todayVol',
  'maDisp',
  'main5Ratio',
];

function getDistributions(ctx) {
  if (ctx._patternDists) return ctx._patternDists;
  const idx = ctx.dates.indexOf(ctx.date);
  const buckets = Object.fromEntries(DIST_KEYS.map((k) => [k, []]));
  for (const s of ctx.stocks || []) {
    if (/ST|退/i.test(s.name || '')) continue;
    if (s.market === '北交所') continue;
    if (s.amountYi == null || s.amountYi < 1) continue;
    if (s.sealed || s.touched || s.broken) continue;
    if (s.seriesLen < 25) continue;
    const f = featureAt(ctx, s.code, idx);
    if (!f || f.limitInWindow > 0) continue;
    const vals = {
      turnover: s.turnover,
      turnoverAvg: f.turnoverAvg,
      todayRange: f.todayRange,
      amp10: f.amp10,
      closeVsMa20: f.closeVsMa20,
      highDist: f.highDist,
      ret5: f.ret5,
      rangePos: f.rangePos,
      volRatio: f.volRatio,
      todayVol: f.todayVol,
      maDisp: f.maDisp,
      main5Ratio: f.main5Ratio,
    };
    for (const k of DIST_KEYS) {
      const v = Number(vals[k]);
      if (vals[k] != null && Number.isFinite(v)) buckets[k].push(v);
    }
  }
  for (const k of DIST_KEYS) buckets[k].sort((a, b) => a - b);
  ctx._patternDists = buckets;
  return buckets;
}

function pctRank(sorted, value) {
  if (!Array.isArray(sorted) || !sorted.length || value == null || !Number.isFinite(Number(value))) return 50;
  const v = Number(value);
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (sorted[m] <= v) lo = m + 1;
    else hi = m;
  }
  if (sorted.length === 1) return 50;
  return clamp(((lo - 1) / (sorted.length - 1)) * 100);
}

function getPatternInfo(s, ctx, profile) {
  const idx = ctx.dates.indexOf(ctx.date);
  if (idx < 20 || s.seriesLen < 20) return null;
  return featureAt(ctx, s.code, idx);
}

function evaluatePattern(s, ctx, weights, profile, info, dists) {
  const f = info || getPatternInfo(s, ctx, profile || getProfile(ctx));
  if (!f) {
    return {
      mode: 'pattern',
      score: 0,
      factors: { turn: 0, range: 0, low: 0, vol: 0, ma: 0, fund: 0 },
      penalty: 0,
      sector: null,
      pattern: null,
    };
  }
  const D = dists || getDistributions(ctx);
  const p = (key, value) => pctRank(D[key], value);

  // v2：按「未来 10 日走出 3 连板」的区分度校准的横截面百分位评分
  const turn = 0.6 * p('turnover', s.turnover) + 0.4 * p('turnoverAvg', f.turnoverAvg);
  const range = 0.6 * p('todayRange', f.todayRange) + 0.4 * p('amp10', f.amp10);
  const low =
    0.35 * (100 - p('closeVsMa20', f.closeVsMa20)) +
    0.25 * (100 - p('highDist', f.highDist)) +
    0.25 * (100 - p('ret5', f.ret5)) +
    0.15 * (100 - p('rangePos', f.rangePos));
  const vol = 0.5 * p('volRatio', f.volRatio) + 0.5 * p('todayVol', f.todayVol);
  const ma = p('maDisp', f.maDisp);
  const fund = p('main5Ratio', f.main5Ratio);

  const factors = {
    turn: round1(turn),
    range: round1(range),
    low: round1(low),
    vol: round1(vol),
    ma: round1(ma),
    fund: round1(fund),
  };
  const raw = Object.keys(weights).reduce((a, k) => a + (factors[k] ?? 0) * weights[k], 0);
  let penalty = 0;
  if (f.bigDropDays >= 1) penalty += 4;
  if (f.closeVsMa20 != null && f.closeVsMa20 < -15) penalty += 5;
  if (f.last3Ret != null && f.last3Ret > 8) penalty += 4;
  if (f.ret20 != null && f.ret20 > 25) penalty += 4;
  if (s.turnover != null && s.turnover > 40) penalty += 4;
  if (f.todayRange != null && f.todayRange > 15) penalty += 4;
  if (s.pct != null && s.pct < -5) penalty += 5;
  if (s.pct != null && s.pct < -7) penalty += 5;
  const score = clamp(raw - penalty);
  const sec = ctx.sectorMap.get(s.industry);
  return {
    mode: 'pattern',
    score,
    factors,
    penalty,
    sector: sec
      ? { score: sec.heat, rank: sec.boardRank.get(s.code) || null, heat: sec.heat, limitUp: sec.limitUpCount, stockCount: sec.stockCount }
      : { score: 35, rank: null, heat: 0, limitUp: 0 },
    pattern: f,
  };
}

module.exports = {
  WINDOW,
  MIN_RUN,
  getProfile,
  getPatternInfo,
  evaluatePattern,
  featureAt,
  buildProfile,
  publicProfile,
  getDistributions,
  pctRank,
  MODEL_VERSION,
  VALIDATION,
  FEATURE_KEYS,
};
