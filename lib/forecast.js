'use strict';

/**
 * 走势倾向 + 未来 7~10 日 K 线推演（纯规则，不依赖具体数据源）
 *
 * 输出：方向倾向、倾向分、上行/震荡/下行倾向比例、支撑压力、ATR 波动区间，
 * 以及 10 根推演 K 线（基准情景，用于图表展示，不是价格承诺）。
 */

const HORIZON = 20;
const clamp = (v, min = 0, max = 100) => Math.min(max, Math.max(min, v));
const round2 = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 100) / 100);
const round1 = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 10) / 10);
const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);

function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function pseudo(seed) {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function limitRatioFor(d) {
  const name = String(d.name || '');
  const code = String(d.code || '');
  const market = String(d.market || '');
  if (/ST|退/i.test(name)) return 0.05;
  if (market === '北交所' || /\.BJ$/i.test(code) || /^(4|8|92)/.test(code)) return 0.30;
  if (market === '创业板' || market === '科创板' || /^(300|301|688|689)/.test(code)) return 0.20;
  return 0.10;
}

/**
 * A 股股性分类：
 * - dragon：龙头/核心人气（连板、近10日多板、情绪/弱转强高分、热门题材核心）
 * - hot：热门人气（首板/高换手/大成交/强趋势，但未必是龙头）
 * - follower：板块跟风/杂毛（在热门板块内，但无龙头强度）
 * - ordinary：非人气/平庸（无题材、无短线资金特征）
 */
function classifyPersonality(d) {
  const sectorHeat = Number(d.sector?.heat ?? d.themeHeat ?? 0);
  const sectorLimitUp = Number(d.sector?.limitUpCount ?? d.themeLimitUp ?? 0);
  const hotSector = Boolean(d.themeHot) || sectorHeat >= 60 || sectorLimitUp >= 2;
  const board = Number(d.board || 0);
  const limit10 = Number(d.limit10 || 0);
  const limit30 = Number(d.limit30 || 0);
  const emotion = Number(d.emotionScore || 0);
  const trend = Number(d.trendScore || 0);
  const w2s = Number(d.w2sScore || 0);
  const pattern = Number(d.patternScore || 0);
  const pullback = Number(d.pullbackScore || 0);
  const turnover = Number(d.turnover || 0);
  const amountYi = Number(d.amountYi || 0);
  const gain20 = Number(d.gain20 || 0);

  const dragonScore =
    (board >= 2 ? 42 : 0) +
    (limit10 >= 2 ? 26 : 0) +
    (emotion >= 80 ? 22 : emotion >= 70 ? 12 : 0) +
    (trend >= 82 ? 16 : 0) +
    (w2s >= 80 ? 12 : 0) +
    (pattern >= 80 ? 12 : 0) +
    (pullback >= 75 ? 12 : 0) +
    (d.themeHot ? 10 : 0) +
    (limit30 >= 3 ? 12 : 0);

  if (
    board >= 2 ||
    limit10 >= 2 ||
    emotion >= 82 ||
    dragonScore >= 48 ||
    (d.themeHot && limit10 >= 1 && (trend >= 75 || w2s >= 78)) ||
    (d.themeHot && (pattern >= 82 || pullback >= 78))
  ) {
    return {
      key: 'dragon',
      label: '龙头/核心人气',
      desc: '进攻积极、分歧时下杀猛，但承接强，常见急跌后反包；推演放大涨跌与分歧波动。',
      aggression: 0.95,
      downForce: 0.95,
      absorption: 0.8,
      follow: 0.25,
      volMult: 1.5,
      gapMult: 1.5,
      limitBias: 0.9,
    };
  }

  const hotScore =
    dragonScore +
    (limit10 >= 1 ? 16 : 0) +
    (turnover >= 10 ? 16 : turnover >= 6 ? 8 : 0) +
    (amountYi >= 5 ? 12 : amountYi >= 2 ? 6 : 0) +
    (hotSector ? 14 : 0) +
    (gain20 >= 20 ? 10 : 0);
  if (hotScore >= 38 && (hotSector || limit10 >= 1 || turnover >= 8)) {
    return {
      key: 'hot',
      label: '热门人气',
      desc: '短线活跃、冲高积极，但退潮时下杀较快；承接中等，容易冲高回落。',
      aggression: 0.72,
      downForce: 0.8,
      absorption: 0.58,
      follow: 0.5,
      volMult: 1.28,
      gapMult: 1.25,
      limitBias: 0.65,
    };
  }

  if (hotSector && (sectorLimitUp >= 2 || gain20 > 0 || turnover >= 3)) {
    return {
      key: 'follower',
      label: '板块跟风/杂毛',
      desc: '龙头强时跟涨，龙头转弱或板块分歧时容易走 A 杀；承接弱，反弹幅度有限。',
      aggression: 0.45,
      downForce: 0.92,
      absorption: 0.22,
      follow: 0.95,
      volMult: 1.12,
      gapMult: 1.05,
      limitBias: 0.35,
    };
  }

  return {
    key: 'ordinary',
    label: '非人气/平庸',
    desc: '缺乏短线资金关注，波动收敛、走势平庸，更多跟随大盘或板块缓慢漂移。',
    aggression: 0.22,
    downForce: 0.32,
    absorption: 0.3,
    follow: 0.3,
    volMult: 0.66,
    gapMult: 0.6,
    limitBias: 0.08,
  };
}

/**
 * 异动监管近似：
 * - 3 日偏离：主板 20%、创业板/科创板 30%、ST 12%、北交所 40%
 * - 严重异常：10 日 +100%、30 日 +200%；10 日内同向异常波动次数主板 4 次 / 20cm 3 次
 * 数据只有个股涨跌幅，未扣对应指数，属于保守近似。
 */
function regulatoryProfile(d, closes) {
  const limitPct = limitRatioFor(d);
  const isST = /ST|退/i.test(String(d.name || ''));
  const abnormal3 = isST ? 12 : limitPct >= 0.3 ? 40 : limitPct >= 0.2 ? 30 : 20;
  const severeWaves = limitPct >= 0.2 ? 3 : 4;
  const severe10 = 100;
  const severe30 = 200;
  const retAt = (n) => (closes.length > n ? (closes[closes.length - 1] / closes[closes.length - 1 - n] - 1) * 100 : null);
  const ret3 = retAt(3);
  const ret10 = retAt(10);
  const ret30 = retAt(30);

  let episodes = 0;
  let lastEnd = -99;
  for (let j = Math.max(3, closes.length - 10); j < closes.length; j += 1) {
    const r3 = (closes[j] / closes[j - 3] - 1) * 100;
    if (r3 >= abnormal3 && j - lastEnd >= 3) {
      episodes += 1;
      lastEnd = j;
    }
  }

  const prox10 = ret10 != null ? Math.max(0, ret10) / severe10 : 0;
  const prox30 = ret30 != null ? Math.max(0, ret30) / severe30 : 0;
  const proxWave = episodes / severeWaves;
  const proximity = Math.max(prox10, prox30, proxWave);
  const abnormalTriggered = ret3 != null && ret3 >= abnormal3;
  const board = Number(d.board || 0);
  const level =
    proximity >= 0.8 || episodes >= severeWaves - 1 || board >= 5
      ? 'high'
      : proximity >= 0.55 || episodes >= 1 || abnormalTriggered || board >= 3
        ? 'medium'
        : 'low';
  const label = level === 'high' ? '高' : level === 'medium' ? '中' : '低';
  let action;
  if (level === 'high') {
    action = '接近严重异动/停牌核查线：推演强制断板、震荡或回踩绕异动，减少连续加速。';
  } else if (level === 'medium') {
    action =
      abnormalTriggered || episodes >= 1
        ? '已触发异常波动（3日偏离超阈值/同向异动计数）：推演限制连续加速，穿插断板/震荡，避免10日内累积严重异动。'
        : '已有异动监管压力：推演限制连续大涨，穿插分歧日/断板绕异动。';
  } else {
    action = '暂未触发异动约束：可按股性正常推演进攻节奏。';
  }
  return {
    level,
    label,
    proximity: Math.round(Math.min(1.5, proximity) * 100),
    ret3: round1(ret3),
    ret10: round1(ret10),
    ret30: round1(ret30),
    abnormal3,
    severe10,
    severe30,
    abnormalTriggered,
    episodes,
    severeWaves,
    board,
    action,
    approximate: true,
    note: '按个股涨跌幅近似，未扣对应指数；实际以交易所认定为准。',
  };
}

function buildFutureKline(detail, f, persona) {
  const hist = (detail.kline || []).filter((b) => Number.isFinite(Number(b.close)));
  if (!hist.length) return [];
  const last = hist[hist.length - 1];
  const base = Number(last.close);
  if (!(base > 0)) return [];
  const p = persona || {
    key: 'ordinary',
    aggression: 0.22,
    downForce: 0.32,
    absorption: 0.3,
    follow: 0.3,
    volMult: 0.66,
    gapMult: 0.6,
  };
  const limitPct = limitRatioFor(detail);
  const limitMove = Math.max(0.024, limitPct - 0.018);
  const reg = f.regulatory || { level: 'low', abnormal3: 20, severe10: 100, proximity: 0 };
  const atr = atr14(hist) || base * 0.03;
  const atrPct = (atr / base) * 100;
  const seed = hashString(`${detail.code || ''}|${last.date || ''}`);
  const driftBase = ((f.score - 50) / 50) * 0.0075;
  let drift = driftBase;
  if (p.key === 'dragon') {
    drift = driftBase * (f.score >= 50 ? 1.5 : 1.45) + (f.score >= 60 ? 0.0018 : 0) - (f.score < 45 ? 0.002 : 0);
  } else if (p.key === 'hot') {
    drift = driftBase * (f.score >= 50 ? 1.3 : 1.35) + (f.score >= 65 ? 0.001 : 0) - (f.score < 45 ? 0.0015 : 0);
  } else if (p.key === 'follower') {
    drift = driftBase * (f.score >= 55 ? 0.9 : 1.6) + (f.score >= 55 ? 0.0008 : 0) - (f.score < 50 ? 0.0015 : 0);
  } else {
    drift = driftBase * 0.65;
  }
  if (reg.level === 'high') drift *= 0.55;
  else if (reg.level === 'medium') drift *= 0.82;
  let vol = ((atrPct / 100) * 0.72) * p.volMult;
  vol = Math.min(Math.max(vol, 0.006), Math.min(limitPct * 0.75, 0.085));
  if (p.key === 'ordinary') vol = Math.min(vol, 0.024);
  const maxP = f.expectedHigh || base * 1.1;
  const minP = f.expectedLow || base * 0.9;
  const loBand = minP + (maxP - minP) * 0.06;
  const hiBand = maxP - (maxP - minP) * 0.06;
  const bars = [];
  const simCloses = hist.map((b) => Number(b.close)).filter((v) => Number.isFinite(v));
  let prev = base;
  let prevRet = 0;
  let prevBigDown = false;
  const bullish = f.score >= 55;
  const leaderHot = p.key === 'dragon' || p.key === 'hot';
  const killStart = bullish ? 5 : 2;

  for (let i = 1; i <= HORIZON; i += 1) {
    const r1 = pseudo(seed + i * 3);
    const r2 = pseudo(seed + i * 7 + 1);
    const r3 = pseudo(seed + i * 11 + 2);
    const shock = (r1 - 0.5) * 2;
    let gap = shock * vol * 0.22 * p.gapMult;
    let ret = drift + shock * vol * 0.62 + Math.sin((i + (seed % 9)) * 0.8) * vol * 0.18;

    // 承接：前一日急跌后的修复
    if (prevBigDown) {
      ret += Math.abs(prevRet) * p.absorption * (leaderHot ? 0.55 : 0.18);
    }
    let wrapDay = false;

    if (leaderHot) {
      // 龙头/热门：进攻日接近涨停，退潮日急杀；中途分歧下杀 + 承接反包
      const sim3 = simCloses.length > 3 ? (prev / simCloses[simCloses.length - 4] - 1) * 100 : 0;
      const sim10 = simCloses.length > 10 ? (prev / simCloses[simCloses.length - 11] - 1) * 100 : 0;
      const nearAbnormal = sim3 > reg.abnormal3 * 0.82;
      const nearSevere = sim10 > reg.severe10 * 0.88;
      const regFactor = reg.level === 'high' ? 0.78 : reg.level === 'medium' ? 0.9 : 1;
      const eventFactor = (p.key === 'dragon' ? 0.88 : 0.64) * regFactor;
      const allowSecondEvent = reg.level === 'low' && f.score >= 68;
      const upEvents = reg.level === 'high' ? [2, 9] : reg.level === 'medium' ? [2, 8, 14] : [2, 7, 13, 17];
      const downEvents = [2, 8, 14];
      const divergenceDays = [5, 11, 16];
      const wantUp =
        bullish &&
        upEvents.includes(i) &&
        (i === upEvents[0] || allowSecondEvent) &&
        !(reg.level === 'high' && i > 2);
      if (wantUp) {
        if (nearAbnormal || nearSevere || (reg.level === 'high' && i > 2)) {
          // 绕异动：不封板，改为断板/震荡，避免触发 3 日偏离或 10 日严重异动
          ret = -Math.max(0.004, vol * 0.45) * (0.8 + 0.4 * r3) + shock * vol * 0.25;
          gap = -vol * 0.15;
          wrapDay = true;
        } else {
          ret = limitMove * eventFactor * (0.78 + 0.22 * r2) + (p.key === 'dragon' ? 0.006 : 0.003) * (reg.level === 'high' ? 0.5 : 1);
          gap = Math.max(gap, limitPct * 0.02);
        }
      } else if (!bullish && downEvents.includes(i)) {
        ret = -limitMove * eventFactor * (0.78 + 0.22 * r2) - (p.key === 'dragon' ? 0.005 : 0.002);
        gap = -limitPct * 0.02;
      }
      if (bullish && reg.level === 'high' && (i === 4 || i === 10)) {
        // 高位异动风险：强制断板/回踩绕异动
        ret = -Math.max(0.006, vol * 0.65) * (0.8 + 0.4 * r3) + shock * vol * 0.2;
        gap = Math.min(gap, -vol * 0.25);
        wrapDay = true;
      } else if (bullish && divergenceDays.includes(i) && pseudo(seed + i * 23 + 5) > 0.36) {
        const drop = -vol * (1.5 + 0.9 * pseudo(seed + i * 29 + 6));
        ret = Math.min(ret, drop);
        if (p.key === 'dragon') gap = Math.min(gap, -vol * 0.4);
      }
      if (!wrapDay && bullish && (sim3 > reg.abnormal3 * 0.9 || sim10 > reg.severe10 * 0.92) && ret > 0) {
        ret = -vol * 0.25 + shock * vol * 0.3;
        wrapDay = true;
      }
      // 接近推演上沿后自然回落，避免连续封在区间顶部
      if (prev > maxP * 0.975) ret -= vol * 0.85;
    } else if (p.key === 'follower') {
      // 杂毛/跟风：先跟涨，随后 A 杀，弱反抽后再走弱
      if (i < killStart) {
        ret = Math.max(ret, vol * (0.35 + 0.25 * shock)) + (bullish ? vol * 0.25 : 0);
        gap = Math.max(gap, vol * 0.15);
      } else if (i >= killStart && i < killStart + 3) {
        const j = i - killStart;
        ret = -Math.max(vol * (1.35 + 0.25 * j), 0.018 + 0.006 * j) * (0.9 + 0.2 * pseudo(seed + i * 31 + 7));
        gap = Math.min(gap, -vol * 0.25);
      } else if (i >= killStart + 3 && i < killStart + 5) {
        ret = Math.max(0, vol * 0.18) + shock * vol * 0.2;
      } else {
        ret = drift * 0.6 + shock * vol * 0.45 - vol * 0.15;
      }
    } else {
      // 非人气：平庸、波动收敛
      ret = drift * 0.8 + shock * vol * 0.55 + Math.sin((i + (seed % 7)) * 0.9) * vol * 0.12;
      ret = clamp(ret, -Math.min(0.028, limitPct * 0.4), Math.min(0.028, limitPct * 0.4));
    }

    // A 股涨跌停 + 推演区间双重约束
    const upLimit = prev * (1 + limitPct * 0.98);
    const downLimit = prev * (1 - limitPct * 0.98);
    let open = prev * (1 + gap);
    let close = prev * (1 + ret);
    if (close > hiBand) close = hiBand + (close - hiBand) * 0.3;
    if (close < loBand) close = loBand - (loBand - close) * 0.3;
    close = Math.min(upLimit, Math.max(downLimit, close));
    close = clamp(close, minP, maxP);
    open = Math.min(upLimit, Math.max(downLimit, open));
    open = clamp(open, minP, maxP);
    const bodyTop = Math.max(open, close);
    const bodyBot = Math.min(open, close);
    const upWick = Math.abs(r2 - 0.5) * vol * base * (1.4 + 1.1 * p.aggression) + atr * 0.12;
    const downWick = Math.abs(r3 - 0.5) * vol * base * (1.4 + 1.2 * p.downForce) + atr * 0.12;
    let high = Math.min(upLimit, Math.min(maxP, bodyTop + upWick));
    let low = Math.max(downLimit, Math.max(minP, bodyBot - downWick));
    high = Math.max(high, bodyTop);
    low = Math.min(low, bodyBot);
    const actualRet = close / prev - 1;
    prevBigDown = actualRet <= -Math.max(vol * 1.15, 0.018);
    prevRet = actualRet;
    bars.push({
      date: `T+${i}`,
      open: round2(open),
      high: round2(high),
      low: round2(low),
      close: round2(close),
      pct: round1(actualRet * 100),
      forecast: true,
      ...(wrapDay ? { tag: '绕异动' } : {}),
    });
    simCloses.push(close);
    prev = close;
  }
  return bars;
}

function rsi14(closes) {
  if (closes.length < 15) return null;
  let gain = 0;
  let loss = 0;
  for (let i = closes.length - 14; i < closes.length; i += 1) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gain += diff;
    else loss -= diff;
  }
  if (loss === 0) return 100;
  const rs = gain / loss;
  return 100 - 100 / (1 + rs);
}

function atr14(bars) {
  if (bars.length < 15) return null;
  const trs = [];
  for (let i = bars.length - 14; i < bars.length; i += 1) {
    const b = bars[i];
    const prev = bars[i - 1];
    const tr = Math.max(
      Number(b.high) - Number(b.low),
      Math.abs(Number(b.high) - Number(prev.close)),
      Math.abs(Number(b.low) - Number(prev.close)),
    );
    if (Number.isFinite(tr)) trs.push(tr);
  }
  return trs.length ? avg(trs) : null;
}

function buildLevels(close, ma20, ma60, bars) {
  const highs = bars.slice(-20).map((b) => Number(b.high)).filter(Number.isFinite);
  const lows = bars.slice(-20).map((b) => Number(b.low)).filter(Number.isFinite);
  const allHighs = bars.map((b) => Number(b.high)).filter(Number.isFinite);
  const allLows = bars.map((b) => Number(b.low)).filter(Number.isFinite);
  const high20 = highs.length ? Math.max(...highs) : null;
  const low20 = lows.length ? Math.min(...lows) : null;
  const high60 = allHighs.length ? Math.max(...allHighs) : null;
  const low60 = allLows.length ? Math.min(...allLows) : null;

  const supports = [];
  const resistances = [];
  const add = (arr, label, price) => {
    if (price == null || !Number.isFinite(price) || price <= 0) return;
    const p = round2(price);
    if (arr.some((x) => Math.abs(x.price - p) / p < 0.004)) return;
    arr.push({ label, price: p });
  };
  for (const [label, p] of [
    ['MA20', ma20],
    ['MA60', ma60],
    ['20日低点', low20],
    ['60日低点', low60],
  ]) {
    if (p != null && p < close) add(supports, label, p);
    else if (p != null && p > close) add(resistances, label, p);
  }
  for (const [label, p] of [
    ['20日高点', high20],
    ['60日高点', high60],
  ]) {
    if (p != null && p > close) add(resistances, label, p);
    else if (p != null && p < close) add(supports, label, p);
  }
  supports.sort((a, b) => b.price - a.price);
  resistances.sort((a, b) => a.price - b.price);
  return { supports: supports.slice(0, 2), resistances: resistances.slice(0, 2), high20, low20, high60, low60 };
}

function buildForecast(d) {
  const bars = (d.kline || []).filter((b) => Number.isFinite(Number(b.close)));
  const closes = bars.map((b) => Number(b.close));
  const close = Number(d.close ?? closes[closes.length - 1]);
  if (!bars.length || !Number.isFinite(close)) {
    return {
      horizon: HORIZON,
      bias: '震荡',
      biasKey: 'neutral',
      score: 50,
      confidence: '低',
      confidenceScore: 30,
      upProb: 33,
      sideProb: 34,
      downProb: 33,
      expectedLow: round2(close),
      expectedHigh: round2(close),
      support: [],
      resistance: [],
      futureKline: [],
      personality: { key: 'ordinary', label: '非人气/平庸', desc: '数据不足，按中性处理。' },
      positives: [],
      risks: ['K线数据不足，无法判断'],
      summary: '该股票历史 K 线不足，暂只能给出中性判断。',
      indicators: { close: round2(close) },
      disclaimer: '规则化倾向判断，不构成投资建议。',
    };
  }

  const ma = (n) => (closes.length >= n ? avg(closes.slice(-n)) : null);
  const ma5 = ma(5);
  const ma10 = ma(10);
  const ma20 = ma(20);
  const ma60 = ma(60);
  const ma20Prev5 = closes.length >= 25 ? avg(closes.slice(-25, -5)) : null;
  const slope20 = ma20 && ma20Prev5 ? (ma20 / ma20Prev5 - 1) * 100 : 0;
  const gain5 = d.gain5 ?? (closes.length > 5 ? (close / closes[closes.length - 6] - 1) * 100 : null);
  const gain20 = d.gain20 ?? (closes.length > 20 ? (close / closes[closes.length - 21] - 1) * 100 : null);
  const highDist = d.highDist ?? (closes.length ? (close / Math.max(...bars.map((b) => Number(b.high))) - 1) * 100 : null);
  const rsi = rsi14(closes);
  const atr = atr14(bars);
  const atrPct = atr && close ? (atr / close) * 100 : null;

  const prevAmts = bars
    .slice(-6, -1)
    .map((b) => Number(b.amountYi))
    .filter((v) => Number.isFinite(v) && v > 0);
  const todayAmt = Number(d.amountYi ?? bars[bars.length - 1].amountYi);
  const volRatio = prevAmts.length && todayAmt > 0 ? todayAmt / avg(prevAmts) : null;

  const main5Yi = d.mainNet5Yi != null ? Number(d.mainNet5Yi) : null;
  const main5Ratio = main5Yi != null && todayAmt > 0 ? (main5Yi / todayAmt) * 100 : null;
  const sectorHeat = d.sector?.heat ?? d.themeHeat ?? 0;
  const personality = classifyPersonality(d);
  const regulatory = regulatoryProfile(d, closes);

  // 1) 趋势结构
  const posScore = ma20 ? clamp(50 + ((close / ma20 - 1) * 100) * 5) : 50;
  const pos60Score = ma60 ? clamp(50 + ((close / ma60 - 1) * 100) * 3.5) : 50;
  const slopeScore = clamp(50 + slope20 * 12);
  const align = ma5 && ma10 && ma20 ? (ma5 >= ma10 && ma10 >= ma20 ? 100 : ma5 >= ma10 ? 78 : close >= ma20 ? 60 : 35) : 50;
  const trend = clamp(0.35 * posScore + 0.2 * pos60Score + 0.25 * slopeScore + 0.2 * align);

  // 2) 动量与位置
  const mom5 = clamp(50 + (gain5 || 0) * 3);
  const mom20 = clamp(50 + (gain20 || 0) * 1.6);
  const rsiScore = rsi == null ? 50 : clamp(100 - Math.abs(rsi - 58) * 2.2);
  const highPos = highDist == null ? 50 : clamp(50 + (highDist + 10) * 1.8);
  const momentum = clamp(0.35 * mom5 + 0.35 * mom20 + 0.15 * rsiScore + 0.15 * highPos);

  // 3) 资金
  const fund = clamp(50 + (main5Ratio || 0) * 6 + (d.mainNetYi > 0 ? 8 : 0));
  // 4) 量能（放量偏正向，但需结合价格）
  let volScore = volRatio == null ? 50 : clamp(50 + (volRatio - 1) * 35);
  if (volRatio != null && volRatio > 1.4 && d.pct < -3) volScore = clamp(volScore - 15);
  // 5) 题材
  const theme = clamp(40 + sectorHeat * 0.45 + (d.themeHot ? 10 : 0));
  // 6) 模型最佳分
  const modelBest = Math.max(
    d.emotionScore || 0,
    d.trendScore || 0,
    d.w2sScore || 0,
    d.patternScore || 0,
    d.pullbackScore || 0,
  );

  let score = clamp(
    0.30 * trend + 0.20 * momentum + 0.15 * fund + 0.10 * volScore + 0.10 * theme + 0.15 * modelBest,
  );
  if (d.broken) score -= 5;
  if (d.pct != null && d.pct < -5) score -= 5;
  if (d.turnover != null && d.turnover > 30) score -= 4;
  if (highDist != null && highDist < -30) score -= 4;
  if (d.pct != null && d.pct > 9 && d.turnover != null && d.turnover > 25) score -= 3;
  score = clamp(score);

  let biasKey;
  let bias;
  if (score >= 68 && close >= ma20) {
    biasKey = 'bullish';
    bias = '偏多';
  } else if (score >= 58) {
    biasKey = 'lean_bull';
    bias = '震荡偏强';
  } else if (score >= 42) {
    biasKey = 'neutral';
    bias = '震荡';
  } else if (score >= 32) {
    biasKey = 'lean_bear';
    bias = '震荡偏弱';
  } else {
    biasKey = 'bearish';
    bias = '偏空';
  }
  if ((biasKey === 'bullish' || biasKey === 'lean_bull') && ma60 && close < ma60 && slope20 < 0) {
    biasKey = 'neutral';
    bias = '震荡';
  }

  // 5 日倾向概率（不是统计保证）
  let up = clamp(15 + (score - 20) * 0.75, 15, 72);
  let down = clamp(15 + (80 - score) * 0.75, 15, 72);
  let side = Math.max(10, 100 - up - down);
  // 按股性调整分布：龙头/热门更极端，跟风防 A 杀，非人气更平庸
  if (personality.key === 'dragon') {
    side -= 6;
    if (score >= 50) up += 6;
    else down += 6;
  } else if (personality.key === 'hot') {
    side -= 3;
    if (score >= 50) up += 3;
    else down += 3;
  } else if (personality.key === 'follower') {
    side -= 3;
    if (score >= 55) up += 2;
    else down += 2;
    down += 1;
  } else {
    side += 12;
    up -= 6;
    down -= 6;
  }
  // 异动监管压力会压缩继续加速的空间
  if (regulatory.level === 'high') {
    up -= 8;
    side += 4;
    down += 4;
  } else if (regulatory.level === 'medium') {
    up -= 4;
    side += 2;
    down += 2;
  }
  up = Math.max(8, up);
  down = Math.max(8, down);
  side = Math.max(8, side);
  const total = up + side + down;
  up = Math.round((up / total) * 100);
  down = Math.round((down / total) * 100);
  side = 100 - up - down;

  const levels = buildLevels(close, ma20, ma60, bars);
  const swingMult =
    personality.key === 'dragon' ? 1.45 : personality.key === 'hot' || personality.key === 'follower' ? 1.25 : 0.8;
  const swing = clamp((atrPct || 3) * 1.8 * swingMult * 1.28, 3.5, 22);
  const expectedLow = close * (1 - (swing * 1.1) / 100);
  const expectedHigh = close * (1 + (swing * 1.1) / 100);
  if (!levels.supports.length) levels.supports.push({ label: '推演下沿', price: round2(expectedLow) });
  if (!levels.resistances.length) levels.resistances.push({ label: '推演上沿', price: round2(expectedHigh) });

  const agreement = close >= ma20 && ma20 >= (ma60 || ma20) ? 1 : close <= ma20 && ma20 <= (ma60 || ma20) ? -1 : 0;
  const confScore = clamp(35 + Math.abs(score - 50) * 1.5 + agreement * 10, 20, 85);
  const confidence = confScore >= 70 ? '高' : confScore >= 50 ? '中' : '低';

  const positives = [];
  const risks = [];
  if (ma20 && close >= ma20) positives.push('收盘站上MA20');
  else if (ma20) risks.push('收盘低于MA20');
  if (ma20 && ma60 && ma20 > ma60) positives.push('MA20在MA60上方');
  if (ma5 && ma10 && ma20 && ma5 >= ma10 && ma10 >= ma20) positives.push('均线多头排列');
  if (slope20 > 0.2) positives.push('MA20上行');
  else if (slope20 < -0.2) risks.push('MA20下行');
  if (gain20 != null && gain20 > 0) positives.push(`20日涨幅${gain20 >= 0 ? '+' : ''}${round1(gain20)}%`);
  if (gain20 != null && gain20 > 60) risks.push('20日涨幅过大，注意兑现');
  if (main5Yi != null && main5Yi > 0) positives.push(`5日主力净流入${round2(main5Yi)}亿`);
  if (main5Yi != null && main5Yi < 0) risks.push(`5日主力净流出${Math.abs(round2(main5Yi))}亿`);
  if (sectorHeat >= 60 || d.themeHot) positives.push('所属板块热度较高');
  if (d.limit10 >= 1) positives.push(`近10日涨停${d.limit10}次`);
  if (d.trendScore >= 75) positives.push(`趋势龙头评分${round1(d.trendScore)}`);
  if (d.patternScore >= 75) positives.push(`启动形态评分${round1(d.patternScore)}`);
  if (d.pullbackScore >= 70 && d.pullback) positives.push('回踩20日线形态');
  if (d.w2sScore >= 75 && d.w2s) positives.push('弱转强形态');
  if (regulatory.level === 'high') {
    risks.unshift(
      `异动监管高风险：10日${regulatory.ret10 != null ? `${regulatory.ret10}%` : '—'}、3日${regulatory.ret3 != null ? `${regulatory.ret3}%` : '—'}，需断板/震荡绕异动`,
    );
  } else if (regulatory.level === 'medium') {
    risks.push(`异动监管关注：10日${regulatory.ret10 != null ? `${regulatory.ret10}%` : '—'}，控制连续加速`);
  }
  if (d.broken) risks.push('当日炸板');
  if (d.pct != null && d.pct < -5) risks.push('当日跌幅超过5%');
  if (d.turnover != null && d.turnover > 30) risks.push('换手率过高，筹码不稳');
  if (highDist != null && highDist < -30) risks.push('距60日高回撤超过30%');
  if (atrPct != null && atrPct > 7) risks.push('近期波动较大');
  if (!positives.length) positives.push('暂无明显趋势优势');
  if (!risks.length) risks.push('暂无明显结构性风险');

  const posTxt = ma20 ? (close >= ma20 ? '站上MA20' : '仍低于MA20') : '均线数据不足';
  const slopeTxt = slope20 > 0.2 ? 'MA20上行' : slope20 < -0.2 ? 'MA20下行' : 'MA20走平';
  const fundTxt =
    main5Yi == null ? '资金数据不足' : main5Yi >= 0 ? `5日主力净流入${round2(main5Yi)}亿` : `5日主力净流出${Math.abs(round2(main5Yi))}亿`;
  const sup = levels.supports[0]?.price;
  const res = levels.resistances[0]?.price;
  const summary = `${d.name} 最新收盘 ${round2(close)}，${posTxt}（MA20 ${ma20 ? round2(ma20) : '—'}），${slopeTxt}；20日涨幅 ${
    gain20 != null ? `${gain20 >= 0 ? '+' : ''}${round1(gain20)}%` : '—'
  }，${fundTxt}。未来20个交易日（约1个月）模型倾向「${bias}」（${Math.round(score)}/100，置信度${confidence}），关注支撑 ${
    sup ?? '—'
  } 与压力 ${res ?? '—'}。股性判定：${personality.label}——${personality.desc} 异动监管：${
    regulatory.level === 'low' ? '暂未触发' : `${regulatory.label}风险，${regulatory.action}`
  }`;

  return {
    horizon: HORIZON,
    bias,
    biasKey,
    score: Math.round(score * 10) / 10,
    confidence,
    confidenceScore: Math.round(confScore),
    upProb: up,
    sideProb: side,
    downProb: down,
    expectedLow: round2(expectedLow),
    expectedHigh: round2(expectedHigh),
    expectedRangePct: round1(((expectedHigh - expectedLow) / close) * 100),
    support: levels.supports,
    resistance: levels.resistances,
    personality: {
      key: personality.key,
      label: personality.label,
      desc: personality.desc,
      aggression: round2(personality.aggression),
      downForce: round2(personality.downForce),
      absorption: round2(personality.absorption),
    },
    regulatory,
    futureKline: buildFutureKline(d, { score, expectedLow, expectedHigh, regulatory }, personality),
    positives: positives.slice(0, 5),
    risks: risks.slice(0, 5),
    summary,
    indicators: {
      close: round2(close),
      ma5: round2(ma5),
      ma10: round2(ma10),
      ma20: round2(ma20),
      ma60: round2(ma60),
      slope20: round1(slope20),
      gain5: round1(gain5),
      gain20: round1(gain20),
      rsi14: round1(rsi),
      atrPct: round1(atrPct),
      volRatio: round1(volRatio),
      main5Yi: round2(main5Yi),
      main5Ratio: round2(main5Ratio),
      turnover: round1(d.turnover),
      amountYi: round2(d.amountYi),
      highDist: round1(highDist),
      sectorHeat: round1(sectorHeat),
      themeHot: Boolean(d.themeHot),
      board: d.board || 0,
      limit10: d.limit10 || 0,
      trendScore: round1(d.trendScore),
      patternScore: round1(d.patternScore),
      pullbackScore: round1(d.pullbackScore),
      w2sScore: round1(d.w2sScore),
    },
    disclaimer: '走势倾向与未来20日（约1个月）K线为均线/动量/资金/量能/题材与模型评分的规则化推演（基准情景），不是概率保证、价格承诺或投资建议。',
  };
}

module.exports = { buildForecast, buildFutureKline, HORIZON };
