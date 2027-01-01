'use strict';

/**
 * 走势倾向 + 未来 7~10 日 K 线推演（纯规则，不依赖具体数据源）
 *
 * 输出：方向倾向、倾向分、上行/震荡/下行倾向比例、支撑压力、ATR 波动区间，
 * 以及 10 根推演 K 线（基准情景，用于图表展示，不是价格承诺）。
 */

const HORIZON = 10;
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

function buildFutureKline(detail, f) {
  const hist = (detail.kline || []).filter((b) => Number.isFinite(Number(b.close)));
  if (!hist.length) return [];
  const last = hist[hist.length - 1];
  const base = Number(last.close);
  if (!(base > 0)) return [];
  const atr = atr14(hist) || base * 0.03;
  const atrPct = (atr / base) * 100;
  const seed = hashString(`${detail.code || ''}|${last.date || ''}`);
  const drift = clamp(((f.score - 50) / 50) * 0.0075, -0.008, 0.008); // 每日基准漂移
  const vol = clamp((atrPct / 100) * 0.72, 0.008, 0.065);
  const maxP = f.expectedHigh || base * 1.1;
  const minP = f.expectedLow || base * 0.9;
  const loBand = minP + (maxP - minP) * 0.08;
  const hiBand = maxP - (maxP - minP) * 0.08;
  const bars = [];
  let prev = base;

  for (let i = 1; i <= HORIZON; i += 1) {
    const shock = (pseudo(seed + i * 3) - 0.5) * 2;
    const gap = shock * vol * 0.18;
    const ret = drift + shock * vol * 0.62 + Math.sin((i + (seed % 9)) * 0.8) * vol * 0.18;
    let open = prev * (1 + gap);
    let close = prev * (1 + ret);
    // 靠近模型区间边界时收敛，避免推演脱离 ATR 区间
    if (close > hiBand) close = hiBand + (close - hiBand) * 0.25;
    if (close < loBand) close = loBand - (loBand - close) * 0.25;
    close = clamp(close, minP, maxP);
    open = clamp(open, minP, maxP);
    const bodyTop = Math.max(open, close);
    const bodyBot = Math.min(open, close);
    const upWick = Math.abs(pseudo(seed + i * 7 + 1) - 0.5) * vol * base * 1.1 + atr * 0.12;
    const downWick = Math.abs(pseudo(seed + i * 11 + 2) - 0.5) * vol * base * 1.1 + atr * 0.12;
    let high = Math.min(maxP, bodyTop + upWick);
    let low = Math.max(minP, bodyBot - downWick);
    high = Math.max(high, bodyTop);
    low = Math.min(low, bodyBot);
    bars.push({
      date: `T+${i}`,
      open: round2(open),
      high: round2(high),
      low: round2(low),
      close: round2(close),
      pct: round1((close / prev - 1) * 100),
      forecast: true,
    });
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
  const total = up + side + down;
  up = Math.round((up / total) * 100);
  down = Math.round((down / total) * 100);
  side = 100 - up - down;

  const levels = buildLevels(close, ma20, ma60, bars);
  const swing = clamp((atrPct || 3) * 1.8, 3.2, 11);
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
  }，${fundTxt}。未来10个交易日模型倾向「${bias}」（${Math.round(score)}/100，置信度${confidence}），关注支撑 ${
    sup ?? '—'
  } 与压力 ${res ?? '—'}。${biasKey === 'bearish' ? '结构偏弱，若跌破支撑需控制风险。' : biasKey === 'bullish' ? '结构偏强，但需放量确认并防范冲高回落。' : '方向未明，等待放量选择方向。'}`;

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
    futureKline: buildFutureKline(d, { score, expectedLow, expectedHigh }),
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
    disclaimer: '走势倾向与未来10日K线为均线/动量/资金/量能/题材与模型评分的规则化推演（基准情景），不是概率保证、价格承诺或投资建议。',
  };
}

module.exports = { buildForecast, buildFutureKline, HORIZON };
