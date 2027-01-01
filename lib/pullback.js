'use strict';

/**
 * 人气回踩：最热门题材 + 上升趋势 + 刚好回踩 20 日线 + 人气股
 *
 * 热门题材：所选交易日行业热度前 8（Tushare 无概念成分，以行业板块近似）。
 * 上升趋势：MA20 相比 5/10 日前抬升，MA20 > MA60，收盘 > MA60，20 日涨幅为正。
 * 回踩 20 日线：今日最低价触及/接近 MA20，收盘在 MA20 -3%~+2.5%，
 *              前 1-3 日曾高于 MA20（回踩前处于上方），且较 10 日高点回撤 4%-18%。
 * 人气：换手、成交额、近 10 日涨停、20 日涨幅等综合。
 */

const market = require('./market');

const HOT_TOP_N = 8;
const clamp = market.clamp;
const round1 = (v) => Math.round(v * 10) / 10;
const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);

function getHotThemes(ctx) {
  if (ctx._pullbackHot) return ctx._pullbackHot;
  const list = (ctx.sectors || []).slice(0, HOT_TOP_N).map((s, i) => ({
    rank: i + 1,
    name: s.name,
    heat: round1(s.heat),
    limitUp: s.limitUpCount,
    upRatio: Math.round(s.upRatio * 100),
    momentum5: s.momentum5 != null ? round1(s.momentum5) : null,
  }));
  const map = new Map(list.map((x) => [x.name, x]));
  ctx._pullbackHot = { list, map };
  return ctx._pullbackHot;
}

function analyze(s, ctx, hotThemes) {
  if (s.sealed || s.touched || s.broken) return null;
  if (s.seriesLen < 60) return null;
  if (s.pct == null || s.pct > 0.8 || s.pct <= -7) return null;
  const hot = hotThemes || getHotThemes(ctx);
  const sector = hot.map.get(s.industry);
  if (!sector) return null;

  const idx = ctx.dates.indexOf(ctx.date);
  const bars = [];
  for (let k = idx; k >= 0 && bars.length < 60; k -= 1) {
    const row = market.getRowMap(ctx.dates[k]).get(s.code);
    if (row) bars.push(row);
  }
  if (bars.length < 60) return null;
  bars.reverse();
  const closes = bars.map((r) => Number(r[4]));
  const ma = (n) => avg(closes.slice(-n));
  const ma20 = ma(20);
  const ma20_5 = avg(closes.slice(-25, -5));
  const ma20_10 = avg(closes.slice(-30, -10));
  const ma60 = ma(60);
  if (!ma20 || !ma60 || !ma20_5 || !ma20_10) return null;

  // 上升趋势
  const ma20Slope5 = (ma20 / ma20_5 - 1) * 100;
  const ma20Slope10 = (ma20 / ma20_10 - 1) * 100;
  const maPremium = (ma20 / ma60 - 1) * 100;
  if (!(ma20 > ma20_5 * 1.001 && ma20 > ma20_10 * 1.001)) return null;
  if (!(ma20 > ma60 && s.close > ma60)) return null;
  if (!(s.gain20 != null && s.gain20 > 0)) return null;

  // 回踩 20 日线
  const today = bars[bars.length - 1];
  const low = Number(today[3]);
  const distMa20 = (s.close / ma20 - 1) * 100;
  const lowTouchPct = (low / ma20 - 1) * 100;
  const high10 = Math.max(...bars.slice(-10).map((r) => Number(r[2])));
  const pullbackFromHigh = high10 ? (s.close / high10 - 1) * 100 : null;
  if (!(distMa20 >= -3 && distMa20 <= 2.5)) return null;
  if (!(lowTouchPct <= 1)) return null;
  if (!(pullbackFromHigh != null && pullbackFromHigh <= -4 && pullbackFromHigh >= -18)) return null;

  const maPrev = avg(closes.slice(0, 59).slice(-20));
  const prevDev = maPrev ? (closes[58] / maPrev - 1) * 100 : null;
  const ma3 = avg(closes.slice(0, 57).slice(-20));
  const dev3 = ma3 ? (closes[56] / ma3 - 1) * 100 : null;
  if (prevDev == null || dev3 == null) return null;
  if (!(prevDev >= 1.5 && Math.max(prevDev, dev3) >= 2.5)) return null;

  // 人气股
  if (s.amountYi == null || s.amountYi < 1) return null;
  if (s.turnover == null || s.turnover < 2.5) return null;
  if (s.gain20 > 80) return null;
  const popular =
    s.limit10 >= 1 || s.gain20 >= 10 || s.turnover >= 5 || s.amountYi >= 5;
  if (!popular) return null;

  const mainRatio5 =
    s.mainNet5 != null && s.amountYi > 0 ? (s.mainNet5 / (s.amountYi * 10000)) * 100 : null;

  return {
    ma20,
    ma60,
    ma20Slope5,
    ma20Slope10,
    maPremium,
    distMa20,
    lowTouchPct,
    prevDev,
    dev3,
    high10,
    pullbackFromHigh,
    gain20: s.gain20,
    gain5: s.gain5,
    pct: s.pct,
    turnover: s.turnover,
    amountYi: s.amountYi,
    limit10: s.limit10,
    limit30: s.limit30,
    mainRatio5,
    hotRank: sector.rank,
    sectorHeat: sector.heat,
    sectorLimitUp: sector.limitUp,
  };
}

function getInfo(s, ctx, hotThemes) {
  return analyze(s, ctx, hotThemes);
}

function evaluate(s, ctx, weights, info, hotThemes) {
  const x = info || analyze(s, ctx, hotThemes);
  if (!x) {
    return {
      mode: 'pullback',
      score: 0,
      factors: { trend: 0, touch: 0, pop: 0, theme: 0, fund: 0 },
      penalty: 0,
      sector: null,
      pullback: null,
    };
  }

  // 上升趋势
  const slopeScore = clamp(50 + x.ma20Slope5 * 18 + x.ma20Slope10 * 10);
  const premiumScore = clamp(50 + x.maPremium * 8);
  const gainScore = clamp(40 + x.gain20 * 3);
  const trend = clamp(0.35 * slopeScore + 0.25 * premiumScore + 0.4 * gainScore);

  // 回踩 20 日线
  const distScore = clamp(100 - Math.abs(x.distMa20 - 0.5) * 35);
  const lowScore = clamp(100 - Math.abs(x.lowTouchPct) * 35);
  const prevScore = clamp(40 + x.prevDev * 15);
  const pullScore = clamp(100 - Math.abs(x.pullbackFromHigh + 8) * 8);
  const touch = clamp(0.35 * distScore + 0.25 * lowScore + 0.2 * prevScore + 0.2 * pullScore);

  // 人气
  const turnScore = market.TURNOVER_SCORE(x.turnover);
  const amtScore = market.AMOUNT_SCORE(x.amountYi);
  const limitScore = x.limit10 >= 3 ? 100 : x.limit10 === 2 ? 88 : x.limit10 === 1 ? 70 : 35;
  const popGainScore = clamp(40 + x.gain20 * 2.5);
  let pop = 0.3 * turnScore + 0.25 * amtScore + 0.2 * limitScore + 0.25 * popGainScore;
  if (s.mainNet != null && s.mainNet > 0) pop += 5;
  pop = clamp(pop);

  // 热门题材
  const rankScore = clamp(105 - (x.hotRank - 1) * 6);
  const theme = clamp(40 + 0.45 * rankScore + 0.35 * x.sectorHeat);

  // 资金承接
  const fund = clamp(50 + (x.mainRatio5 || 0) * 6 + (s.mainNet > 0 ? 8 : 0));

  const factors = {
    trend: round1(trend),
    touch: round1(touch),
    pop: round1(pop),
    theme: round1(theme),
    fund: round1(fund),
  };
  const raw = Object.keys(weights).reduce((a, k) => a + (factors[k] ?? 0) * weights[k], 0);
  let penalty = 0;
  if (x.pct < -5) penalty += 5;
  if (x.maPremium > 20) penalty += 5;
  if (x.distMa20 < -2) penalty += 3;
  if (x.gain20 > 60) penalty += 3;
  if (x.limit10 === 0 && x.turnover < 5) penalty += 3;
  const score = clamp(raw - penalty);
  const sec = ctx.sectorMap.get(s.industry);
  return {
    mode: 'pullback',
    score,
    factors,
    penalty,
    pullback: x,
    sector: sec
      ? { score: sec.heat, rank: sec.boardRank.get(s.code) || null, heat: sec.heat, limitUp: sec.limitUpCount, stockCount: sec.stockCount }
      : { score: 35, rank: null, heat: 0, limitUp: 0 },
  };
}

function publicMeta(ctx) {
  const hot = getHotThemes(ctx);
  return {
    topN: HOT_TOP_N,
    rule: '所选交易日行业热度前 8；Tushare 无概念成分，以行业热度近似题材',
    hotThemes: hot.list,
  };
}

module.exports = {
  HOT_TOP_N,
  getHotThemes,
  analyze,
  getInfo,
  evaluate,
  publicMeta,
};
