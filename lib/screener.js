'use strict';

const market = require('./market');
const store = require('./store');
const hotmoney = require('./hotmoney');
const pattern = require('./pattern');
const pullback = require('./pullback');
const forecast = require('./forecast');
const leaderRole = require('./leader_role');

const DEFAULT_WEIGHTS = {
  emotion: { height: 22, sector: 22, seal: 12, fund: 14, liq: 10, trend: 12, cap: 8 },
  trend: { gain20: 22, gain5: 8, high: 14, ma: 12, fund: 16, liq: 10, sector: 10, cap: 8 },
  yin: { flow: 30, main: 20, streak: 15, liq: 10, pullback: 15, cap: 10 },
  w2s: { reversal: 28, divergence: 16, fund: 16, sector: 15, trend: 15, recency: 10 },
  pattern: { turn: 26, range: 18, low: 24, vol: 10, ma: 10, fund: 12 },
  pullback: { trend: 25, touch: 25, pop: 25, theme: 15, fund: 10 },
};

const DEFAULT_FILTERS = {
  minBoard: 1,
  includeBroken: false,
  excludeST: true,
  excludeNew: true,
  includeBJ: false,
  minAmount: 1,
  minTurnover: 5,
  listStage: 'all',
  minMv: 0,
  maxMv: 0,
  industry: '',
  keyword: '',
  minGain: 5,
  yinDays: 2,
  flowType: 'total',
  hotTheme: true,
  minScore: 0,
  limit: 60,
};

const clamp = market.clamp;
const round1 = (v) => Math.round(v * 10) / 10;

function normalizeWeights(mode, custom) {
  const def = DEFAULT_WEIGHTS[mode];
  const out = { ...def };
  if (custom && typeof custom === 'object') {
    for (const key of Object.keys(def)) {
      const v = Number(custom[key]);
      if (Number.isFinite(v) && v >= 0) out[key] = v;
    }
  }
  const sum = Object.values(out).reduce((a, b) => a + b, 0) || 1;
  for (const key of Object.keys(out)) out[key] /= sum;
  return out;
}

function daysBetween(a, b) {
  if (!a || !b) return 9999;
  const parse = (s) => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8)));
  return Math.round((parse(b) - parse(a)) / 86400000);
}

function isST(name) {
  return /ST|退/i.test(name || '');
}

function baseEligible(s, f, date) {
  if (f.excludeST && isST(s.name)) return false;
  if (!f.includeBJ && (s.market === '北交所' || s.code.endsWith('.BJ'))) return false;
  const listAge = daysBetween(s.listDate, date);
  if (f.excludeNew && listAge < 60) return false;
  if (f.listStage === 'subnew' && listAge > 365) return false;
  if (f.listStage === 'old' && listAge <= 365) return false;
  if (s.amountYi == null || s.amountYi < Number(f.minAmount || 0)) return false;
  if (Number(f.minTurnover) > 0 && s.turnover != null && s.turnover < Number(f.minTurnover)) return false;
  if (Number(f.minMv) > 0 && (s.circMvYi == null || s.circMvYi < Number(f.minMv))) return false;
  if (Number(f.maxMv) > 0 && (s.circMvYi == null || s.circMvYi > Number(f.maxMv))) return false;
  if (f.industry && s.industry !== f.industry) return false;
  if (f.keyword) {
    const kw = String(f.keyword).trim().toLowerCase();
    if (kw && !s.name.toLowerCase().includes(kw) && !s.code.toLowerCase().includes(kw)) return false;
  }
  return true;
}

function boardLabel(s, ctx) {
  if (s.sealed && s.board >= 2) return { text: `${s.board}连板`, type: 'board' };
  if (s.broken && s.board >= 1) return { text: `${s.board}板断板`, type: 'broken' };
  if (s.limit10 >= 2) {
    const recent = s.limitDates.slice(0, s.limit10);
    const oldest = recent[recent.length - 1];
    const idxNew = ctx.dates.indexOf(s.limitDates[0]);
    const idxOld = ctx.dates.indexOf(oldest);
    const span = Math.max(s.limit10, idxNew - idxOld + 1);
    return { text: `${span}天${s.limit10}板`, type: 'nday' };
  }
  if (s.sealed) return { text: '首板', type: 'first' };
  return { text: '—', type: 'none' };
}

function heightFactor(s) {
  const map = { 0: 0, 1: 30, 2: 55, 3: 72, 4: 84, 5: 91, 6: 95, 7: 97, 8: 100 };
  let base = map[Math.min(s.board, 8)] ?? 100;
  if (s.broken) base = Math.max(8, base * 0.62);
  const bonus = Math.min(12, Math.max(0, s.limit10 - 1) * 3);
  return clamp(base + bonus);
}

function rankScore(rank) {
  if (!rank) return 40;
  const map = [100, 86, 74, 64, 56];
  return rank <= map.length ? map[rank - 1] : 48;
}

function sectorFactor(s, ctx) {
  const sec = ctx.sectorMap.get(s.industry);
  if (!sec) return { score: 35, rank: null, heat: 0, limitUp: 0, momentum: null };
  const rank = sec.boardRank.get(s.code) || null;
  const rs = rankScore(rank);
  const leadership = sec.limitUpCount >= 4 ? 100 : sec.limitUpCount === 3 ? 88 : sec.limitUpCount === 2 ? 76 : 60;
  const rankComposite = 0.62 * rs + 0.38 * leadership;
  const score = clamp(0.45 * sec.heat + 0.55 * rankComposite);
  return { score, rank, heat: sec.heat, limitUp: sec.limitUpCount, momentum: sec.momentum5, stockCount: sec.stockCount };
}

function trendSectorFactor(s, ctx) {
  const sec = ctx.sectorMap.get(s.industry);
  if (!sec) return { score: 35, rank: null, heat: 0, limitUp: 0 };
  const rank = sec.trendRank.get(s.code) || null;
  const rs = rankScore(rank);
  return {
    score: clamp(0.45 * sec.heat + 0.55 * rs),
    rank,
    heat: sec.heat,
    limitUp: sec.limitUpCount,
    stockCount: sec.stockCount,
  };
}

function sealFactor(s) {
  if (s.oneWord) return s.board >= 2 ? 100 : 96;
  if (s.sealed) {
    let v = 90;
    if (s.turnover != null && s.turnover < 3) v += 7;
    else if (s.turnover != null && s.turnover < 8) v += 3;
    if (s.board >= 3) v += 3;
    return clamp(v);
  }
  if (s.broken) {
    const near = s.upLimit && s.close ? (s.close / s.upLimit - 1) * 100 : -5;
    return clamp(30 + Math.max(-10, near * 2));
  }
  return 45;
}

function fundFactor(s, ctx, withLhb = true) {
  const amountWan = s.amount != null ? s.amount / 10 : null;
  const ratio = amountWan && s.mainNet != null ? s.mainNet / amountWan : null;
  const ratioScore = ratio == null ? 50 : clamp(50 + ratio * 320);
  const sizeScore = market.percentile(ctx.pct.mainNet, s.mainNet);
  const fiveScore = market.percentile(ctx.pct.mainNet5, s.mainNet5);
  let score = 0.4 * ratioScore + 0.25 * sizeScore + 0.35 * fiveScore;
  if (withLhb) {
    const tl = ctx.topMap.get(s.code);
    if (tl && tl.net != null) {
      const netWan = Number(tl.net) / 1e4;
      if (netWan > 0) score += Math.min(8, 2 + Math.log10(1 + netWan / 500) * 3);
      else score -= 4;
    }
  }
  return clamp(score);
}

function liqFactor(s) {
  return clamp(0.5 * market.AMOUNT_SCORE(s.amountYi) + 0.5 * market.TURNOVER_SCORE(s.turnover));
}

function emotionTrendFactor(s, ctx) {
  const g5 = market.percentile(ctx.pct.gain5, s.gain5);
  const g20 = market.percentile(ctx.pct.gain20, s.gain20);
  return clamp(0.35 * g5 + 0.25 * g20 + 0.25 * market.maScore(s) + 0.15 * market.highScore(s));
}

function capFactor(s) {
  return market.CAP_SCORE(s.circMvYi);
}

function riskPenalty(s, ctx, mode) {
  let p = 0;
  if (s.gain20 != null && s.gain20 > 100) p += 7;
  else if (s.gain20 != null && s.gain20 > 70) p += 4;
  if (s.turnover != null && s.turnover > 80) p += 3;
  if (s.highDist != null && s.highDist < -25) p += 3;
  const tl = ctx.topMap.get(s.code);
  if (tl && tl.net != null && Number(tl.net) / 1e4 < -5000) p += 3;
  if (s.broken) p += 4;
  if (mode === 'emotion') {
    const sec = ctx.sectorMap.get(s.industry);
    if (sec && sec.limitUpCount <= 1) p += 3;
    if (s.board === 0) p += 5;
  } else {
    if (s.highDist != null && s.highDist < -20) p += 4;
    if (s.gain60 != null && s.gain60 > 180) p += 4;
    if (s.amountYi != null && s.amountYi < 2) p += 4;
  }
  return p;
}

function getHotInfo(ctx, code) {
  if (!ctx._hotCache) ctx._hotCache = new Map();
  if (ctx._hotCache.has(code)) return ctx._hotCache.get(code);
  const info = hotmoney.buySeatsFor(ctx.day, code);
  ctx._hotCache.set(code, info);
  return info;
}

function getHotSellInfo(ctx, code) {
  if (!ctx._hotSellCache) ctx._hotSellCache = new Map();
  if (ctx._hotSellCache.has(code)) return ctx._hotSellCache.get(code);
  const info = hotmoney.sellSeatsFor(ctx.day, code);
  ctx._hotSellCache.set(code, info);
  return info;
}

function firstStrongHot(info) {
  return (info?.hot || []).find((h) => h.confidence === 'high' || h.confidence === 'medium') || null;
}

function makeFlags(s, ctx, mode, ev) {
  const flags = [];
  if (s.oneWord) flags.push({ type: 'gold', text: '一字板' });
  if (s.broken) flags.push({ type: 'danger', text: '炸板' });
  if (mode === 'yin' && ev?.yin) flags.push({ type: 'yin', text: '逆势吸筹' });
  if (mode === 'w2s' && ev?.w2s) {
    flags.push({ type: 'w2s', text: '弱转强' });
    if (ev.w2s.weakOpen) flags.push({ type: 'weakopen', text: '低开转强' });
  }
  if (mode === 'pattern' && ev?.pattern) {
    flags.push({ type: 'pattern', text: '启动形态' });
    if (ev.factors?.turn >= 70) flags.push({ type: 'vol', text: '换手活跃' });
    if (ev.factors?.range >= 70) flags.push({ type: 'ma', text: '弹性活跃' });
  }
  if (mode === 'pullback' && ev?.pullback) {
    flags.push({ type: 'pullback', text: '回踩20日线' });
    if (ev.pullback.hotRank <= 3) flags.push({ type: 'gold', text: '热门题材' });
    if (ev.pullback.limit10 >= 1) flags.push({ type: 'hot', text: `近10日${ev.pullback.limit10}板` });
    if (s.turnover != null && s.turnover >= 10) flags.push({ type: 'vol', text: '高换手人气' });
  }
  if (mode === 'emotion' && ev?.leaderRole) {
    flags.push({
      type: 'role',
      text: `${ev.leaderRole.label}${ev.leaderRole.rank > 1 ? ` #${ev.leaderRole.rank}` : ''}`,
    });
  }
  const reg = regRiskApprox(s);
  if (
    reg &&
    (reg.level === 'high' ||
      (reg.level === 'medium' && ((s.board || 0) >= 2 || s.gain10 >= (reg.abnormal3 >= 30 ? 100 : 50))))
  ) {
    flags.push({ type: 'risk', text: reg.level === 'high' ? '异动风险' : '绕异动关注' });
  }
  const hot = firstStrongHot(getHotInfo(ctx, s.code));
  if (hot && hot.netWan > 0 && hot.buyWan >= 500) flags.push({ type: 'hotmoney', text: `游资·${hot.alias}` });
  const hotSell = firstStrongHot(getHotSellInfo(ctx, s.code));
  if (hotSell && hotSell.netWan < 0 && hotSell.sellWan >= 500) {
    flags.push({ type: 'hotmoney-exit', text: `游资离场·${hotSell.alias}` });
  }
  if (s.turnover != null && s.turnover >= 15) flags.push({ type: 'hot', text: '高换手' });
  const listAge = daysBetween(s.listDate, ctx.date);
  if (listAge >= 60 && listAge <= 365) flags.push({ type: 'subnew', text: '次新' });
  const tl = ctx.topMap.get(s.code);
  if (tl && tl.net != null && Number(tl.net) > 0) flags.push({ type: 'lhb', text: '龙虎榜净买' });
  if (s.highDist != null && s.highDist >= -1) flags.push({ type: 'new', text: '60日新高' });
  if (s.gain20 != null && s.gain20 > 70 && mode === 'emotion') flags.push({ type: 'risk', text: '高位' });
  if (s.limit10 >= 3 && s.board < 2) flags.push({ type: 'nday', text: '反复活跃' });
  return flags.slice(0, 4);
}

function makeReasons(s, ctx, mode, ev) {
  const out = [];
  if (mode === 'emotion' && ev?.leaderRole) out.push(ev.leaderRole.reason);
  const sec = ctx.sectorMap.get(s.industry);
  const y = ev?.yin;
  const w2s = ev?.w2s;
  if (mode === 'w2s' && w2s) {
    const fmt = (d) => `${d.slice(4, 6)}-${d.slice(6, 8)}`;
    out.push(`分歧日 ${fmt(w2s.divergenceDate)}：换手${w2s.divergenceTurnover != null ? w2s.divergenceTurnover.toFixed(1) : '—'}% / 振幅${w2s.divergenceAmplitude}%${w2s.failedLimit ? ' / 炸板' : w2s.longUpper ? ' / 长上影' : ' / 阴线'}`);
    out.push(`转强日 ${fmt(w2s.reversalDate)}：${w2s.reversalPct >= 0 ? '+' : ''}${w2s.reversalPct}%${w2s.reversalLimitUp ? '，涨停' : ''}${w2s.weakOpen ? '，低开转强' : ''}`);
    out.push(`距今 ${w2s.daysSince} 个交易日`);
    if (w2s.mainNetReversal > 0) out.push(`转强日主力净流入${(w2s.mainNetReversal / 1e4).toFixed(2)}亿`);
  } else if (mode === 'pattern' && ev?.pattern) {
    const p = ev.pattern;
    if (s.turnover != null) out.push(`今日换手${s.turnover.toFixed(1)}%，10日均换手${p.turnoverAvg != null ? p.turnoverAvg.toFixed(1) : '—'}%`);
    if (p.todayRange != null) out.push(`今日振幅${p.todayRange.toFixed(1)}%，10日均振幅${p.amp10.toFixed(1)}%`);
    if (p.highDist != null) out.push(`距60日高${p.highDist.toFixed(1)}%，5日${p.ret5 != null ? `${p.ret5 >= 0 ? '+' : ''}${p.ret5.toFixed(1)}%` : '—'}`);
    if (p.closeVsMa20 != null) out.push(`收盘较MA20 ${p.closeVsMa20 >= 0 ? '+' : ''}${p.closeVsMa20.toFixed(1)}%，5日主力占比 ${p.main5Ratio != null ? `${(p.main5Ratio * 100).toFixed(1)}%` : '—'}`);
  } else if (mode === 'pullback' && ev?.pullback) {
    const p = ev.pullback;
    out.push(`MA20 ${p.ma20.toFixed(2)}，较5日前 +${p.ma20Slope5.toFixed(1)}%，高于MA60 ${p.maPremium.toFixed(1)}%`);
    out.push(`今日最低距MA20 ${p.lowTouchPct >= 0 ? '+' : ''}${p.lowTouchPct.toFixed(1)}%，收盘距MA20 ${p.distMa20 >= 0 ? '+' : ''}${p.distMa20.toFixed(1)}%`);
    out.push(`昨日高于MA20 ${p.prevDev.toFixed(1)}%，较10日高回撤 ${p.pullbackFromHigh.toFixed(1)}%`);
    out.push(`换手${s.turnover.toFixed(1)}% · 成交额${s.amountYi.toFixed(1)}亿 · 20日+${p.gain20.toFixed(1)}% · 近10日涨停${p.limit10}次`);
  } else if (mode === 'yin' && y) {
    out.push(`连续${y.days}根阴线`);
    out.push(`区间总净流入${(y.netMF / 1e4).toFixed(2)}亿`);
    out.push(`主力净流入${(y.mainNet / 1e4).toFixed(2)}亿`);
    if (y.cumPct != null) out.push(`区间涨跌${y.cumPct.toFixed(1)}%`);
    if (y.avgTurnover != null) out.push(`日均换手${y.avgTurnover.toFixed(1)}%`);
  } else if (mode === 'emotion') {
    if (s.board >= 3) out.push(`市场${s.board}连板高度`);
    else if (s.board === 2) out.push('2连板，梯队中坚');
    else if (s.sealed) out.push('首板涨停');
    if (sec && sec.limitUpCount >= 2) {
      const rank = sec.boardRank.get(s.code);
      out.push(`${s.industry}板块${sec.limitUpCount}家涨停${rank === 1 ? '，居板块首位' : rank ? `，板块第${rank}` : ''}`);
    }
    if (s.oneWord) out.push('一字板封死，强度高但难买入');
    if (s.turnover != null && s.turnover >= 15) out.push(`换手${s.turnover.toFixed(1)}%，筹码交换充分`);
    if (s.broken) out.push('盘中炸板，封板质量偏弱');
  } else {
    if (s.gain20 != null) out.push(`20日涨幅${s.gain20.toFixed(1)}%`);
    if (s.highDist != null && s.highDist >= -1) out.push('创60日新高');
    if (s.ma5 != null && s.ma10 != null && s.ma20 != null && s.ma5 > s.ma10 && s.ma10 > s.ma20) {
      out.push('均线多头排列');
    }
  }
  const hot = firstStrongHot(getHotInfo(ctx, s.code));
  if (hot && hot.netWan > 0) out.push(`游资${hot.alias}净买${(hot.netWan / 1e4).toFixed(2)}亿`);
  const hotSell = firstStrongHot(getHotSellInfo(ctx, s.code));
  if (hotSell && hotSell.netWan < 0) out.push(`游资${hotSell.alias}净卖${(Math.abs(hotSell.netWan) / 1e4).toFixed(2)}亿`);
  if (s.mainNet5 != null && s.mainNet5 > 0) out.push(`5日主力净流入${(s.mainNet5 / 1e4).toFixed(2)}亿`);
  if (s.mainNet != null && s.mainNet < 0) out.push('今日主力净流出');
  const regReason = regRiskApprox(s);
  if (regReason && regReason.level !== 'low' && ((s.board || 0) >= 2 || regReason.gain10 >= 40)) {
    out.push(`10日涨幅${regReason.gain10.toFixed(1)}%（近似），${regReason.action}`);
  }
  const tl = ctx.topMap.get(s.code);
  if (tl && tl.net != null && Number(tl.net) > 0) out.push(`龙虎榜净买入${(Number(tl.net) / 1e4).toFixed(2)}亿`);
  if (mode === 'emotion' && sec && sec.limitUpCount <= 1) out.push('板块效应不足，独立性偏强');
  return out.slice(0, 4);
}

function evaluateEmotion(s, ctx, weights) {
  const sec = sectorFactor(s, ctx);
  const factors = {
    height: round1(heightFactor(s)),
    sector: round1(sec.score),
    seal: round1(sealFactor(s)),
    fund: round1(fundFactor(s, ctx, true)),
    liq: round1(liqFactor(s)),
    trend: round1(emotionTrendFactor(s, ctx)),
    cap: round1(capFactor(s)),
  };
  const raw = Object.keys(weights).reduce((a, k) => a + factors[k] * weights[k], 0);
  const reg = regRiskApprox(s);
  const regPenalty = reg?.level === 'high' ? 5 : reg?.level === 'medium' ? 2 : 0;
  const penalty = riskPenalty(s, ctx, 'emotion') + regPenalty;
  const score = clamp(raw - penalty);
  return { mode: 'emotion', score, factors, sector: sec, penalty };
}

function getYinInfo(s, ctx, maxDays = 20) {
  const idx = ctx.dates.indexOf(ctx.date);
  let days = 0;
  let netMF = 0;
  let mainNet = 0;
  let amount = 0;
  let turnoverSum = 0;
  let flowComplete = true;
  let startDate = null;
  let pctBase = null;
  for (let i = idx; i >= 0 && days < maxDays; i -= 1) {
    const row = market.getRowMap(ctx.dates[i]).get(s.code);
    if (!row) break;
    if (!(Number(row[4]) < Number(row[1]))) break;
    if (row[15] == null || row[16] == null) flowComplete = false;
    netMF += Number(row[15]) || 0;
    mainNet += Number(row[16]) || 0;
    amount += Number(row[7]) || 0;
    turnoverSum += Number(row[10]) || 0;
    pctBase = Number(row[5]);
    startDate = ctx.dates[i];
    days += 1;
  }
  const current = market.getRowMap(ctx.date).get(s.code);
  const close = current ? Number(current[4]) : s.close;
  const cumPct = pctBase ? (close / pctBase - 1) * 100 : null;
  const amountYi = amount / 1e5;
  return {
    days,
    netMF,
    mainNet,
    amountYi,
    avgAmountYi: days ? amountYi / days : null,
    avgTurnover: days ? turnoverSum / days : null,
    cumPct,
    flowComplete,
    startDate,
    close,
  };
}

function yinFlowOk(info, flowType) {
  if (flowType === 'total') return info.netMF > 0;
  if (flowType === 'both') return info.netMF > 0 && info.mainNet > 0;
  return info.mainNet > 0;
}

function evaluateYin(s, ctx, weights, info, flowType = 'main') {
  const y = info || getYinInfo(s, ctx);
  const amountWan = Math.max(y.amountYi * 10000, 1);
  const flowRatio = y.netMF / amountWan;
  const mainRatio = y.mainNet / amountWan;
  const flowScore = clamp(50 + flowRatio * 500);
  const mainScore = clamp(50 + mainRatio * 600);
  const streakMap = [0, 0, 55, 70, 82, 90, 95, 97, 100];
  const streakScore = streakMap[Math.min(y.days, 8)] ?? 100;
  const liqScore = clamp(
    0.6 * market.AMOUNT_SCORE(y.avgAmountYi) + 0.4 * market.TURNOVER_SCORE(y.avgTurnover),
  );
  const cp = y.cumPct;
  let pullbackScore = 50;
  if (cp != null) {
    if (cp >= 0) pullbackScore = 45;
    else if (cp >= -2) pullbackScore = 60;
    else if (cp >= -6) pullbackScore = 80;
    else if (cp >= -12) pullbackScore = 100;
    else if (cp >= -20) pullbackScore = 75;
    else pullbackScore = 45;
  }
  const factors = {
    flow: round1(flowScore),
    main: round1(mainScore),
    streak: round1(streakScore),
    liq: round1(liqScore),
    pullback: round1(pullbackScore),
    cap: round1(capFactor(s)),
  };
  const raw = Object.keys(weights).reduce((a, k) => a + (factors[k] ?? 0) * weights[k], 0);
  let penalty = 0;
  if (flowType === 'main' && y.netMF <= 0) penalty += 3;
  if (flowType === 'total' && y.mainNet <= 0) penalty += 4;
  if (y.cumPct != null && y.cumPct < -25) penalty += 5;
  if (y.avgAmountYi != null && y.avgAmountYi < 2) penalty += 3;
  if (y.days >= 8) penalty += 2;
  const score = clamp(raw - penalty);
  const sec = ctx.sectorMap.get(s.industry);
  return {
    mode: 'yin',
    score,
    factors,
    penalty,
    yin: y,
    sector: sec
      ? { score: sec.heat, rank: null, heat: sec.heat, limitUp: sec.limitUpCount, stockCount: sec.stockCount }
      : { score: 35, rank: null, heat: 0, limitUp: 0 },
  };
}

function getW2SInfo(s, ctx) {
  const idx = ctx.dates.indexOf(ctx.date);
  if (idx < 6) return null;
  const ratio = market.limitRatio(s.code, s.name, s.market);
  const limitPct = ratio * 100;

  const bar = (i) => market.getRowMap(ctx.dates[i]).get(s.code);
  const upOf = (row, pre) => (row[9] != null ? Number(row[9]) : market.round2(pre * (1 + ratio)));

  const reversalRange = [];
  for (let rj = idx; rj >= Math.max(0, idx - 3); rj -= 1) {
    const rev = bar(rj);
    if (!rev) continue;
    const revPre = Number(rev[5]);
    const revUp = upOf(rev, revPre);
    const revClose = Number(rev[4]);
    const revOpen = Number(rev[1]);
    const revLow = Number(rev[3]);
    const revPct = Number(rev[6]);
    const revTurnover = Number(rev[10]);
    const revAmountYi = Number(rev[7]) / 1e5;
    const revLimitUp = revClose >= revUp - 0.005;
    const weakOpen = revOpen < revPre || revLow < revPre * 0.98;
    if (!(revPct >= Math.max(4.5, limitPct * 0.5) && revClose > revOpen)) continue;
    if (revAmountYi < 1) continue;
    if (revTurnover != null && revTurnover < 5) continue;
    const oneWord = revLimitUp && revOpen >= revUp - 0.005 && revLow >= revUp - 0.005;
    reversalRange.push({
      rj,
      date: ctx.dates[rj],
      pct: revPct,
      close: revClose,
      low: revLow,
      amountYi: revAmountYi,
      turnover: revTurnover,
      limitUp: revLimitUp,
      oneWord,
      weakOpen,
      mainNet: Number(rev[16]) || 0,
    });
  }

  for (const rev of reversalRange) {
    for (let di = rev.rj - 1; di >= Math.max(0, rev.rj - 3); di -= 1) {
      const div = bar(di);
      if (!div) continue;
      const pre = Number(div[5]);
      const open = Number(div[1]);
      const high = Number(div[2]);
      const low = Number(div[3]);
      const close = Number(div[4]);
      const pct = Number(div[6]);
      const amountYi = Number(div[7]) / 1e5;
      const turnover = Number(div[10]);
      const up = upOf(div, pre);
      if (!(pre > 0) || amountYi < 1) continue;
      const amplitude = ((high - low) / pre) * 100;
      const failedLimit = high >= up - 0.005 && close < up - 0.005;
      const longUpper = high > low && (high - close) / (high - low) >= 0.45;
      const weakClose = close < open && pct < 0;
      const highDivergence = (turnover != null && turnover >= 10) || amplitude >= 7;
      if (!highDivergence || !(failedLimit || longUpper || weakClose)) continue;

      let priorStrength = false;
      for (let k = 1; k <= 5; k += 1) {
        const pj = di - k;
        if (pj < 0) break;
        if (market.getSealed(ctx.dates[pj]).sealed.has(s.code)) {
          priorStrength = true;
          break;
        }
        const prow = bar(pj);
        if (prow && Number(prow[6]) >= limitPct * 0.9) {
          priorStrength = true;
          break;
        }
      }
      if (!priorStrength) continue;

      const latest = bar(idx);
      const latestClose = latest ? Number(latest[4]) : s.close;
      if (latestClose < low * 0.99) continue;

      return {
        divergenceDate: ctx.dates[di],
        reversalDate: ctx.dates[rev.rj],
        daysSince: idx - rev.rj,
        divergenceTurnover: turnover,
        divergenceAmplitude: Math.round(amplitude * 10) / 10,
        divergenceAmountYi: Math.round(amountYi * 100) / 100,
        failedLimit,
        longUpper,
        weakClose,
        divergenceLow: low,
        priorLimit: priorStrength,
        reversalPct: Math.round(rev.pct * 10) / 10,
        reversalAmountYi: Math.round(rev.amountYi * 100) / 100,
        reversalTurnover: rev.turnover,
        reversalClose: rev.close,
        reversalLow: rev.low,
        reversalLimitUp: rev.limitUp,
        reversalOneWord: rev.oneWord,
        weakOpen: rev.weakOpen,
        mainNetReversal: rev.mainNet,
      };
    }
  }
  return null;
}

function getLeaderRoleMap(ctx) {
  if (ctx._leaderRoles) return ctx._leaderRoles;
  const w = normalizeWeights('emotion', null);
  const entries = [];
  for (const s of ctx.stocks || []) {
    if (!s.sealed && !s.broken) continue;
    entries.push({ s, ev: evaluateEmotion(s, ctx, w) });
  }
  ctx._leaderRoles = leaderRole.assign(ctx, entries);
  return ctx._leaderRoles;
}

function regRiskApprox(s) {
  if (s.gain10 == null) return null;
  const limitPct = market.limitRatio(s.code, s.name, s.market);
  const isST = /ST|退/i.test(s.name || '');
  const abnormal3 = isST ? 12 : limitPct >= 0.3 ? 40 : limitPct >= 0.2 ? 30 : 20;
  const high = s.gain10 >= 75 || (s.board || 0) >= 5;
  const medium = s.gain10 >= 50 || (s.board || 0) >= 3;
  return {
    level: high ? 'high' : medium ? 'medium' : 'low',
    gain10: s.gain10,
    abnormal3,
    severe10: 100,
    action: high
      ? '接近严重异动线，需断板/震荡绕异动'
      : medium
        ? '进入异动监管视野，控制连续加速'
        : '暂未触发异动约束',
    note: '按10日涨幅近似，未扣除对应指数',
  };
}

function hotSectorInfo(s, ctx) {
  const sec = ctx.sectorMap.get(s.industry);
  if (!sec) {
    return { hot: false, label: s.industry, heat: 0, limitUp: 0, rank: null, upRatio: null, momentum5: null };
  }
  return {
    hot: sec.limitUpCount >= 2 || sec.heat >= 70,
    label: s.industry,
    heat: round1(sec.heat),
    limitUp: sec.limitUpCount,
    rank: sec.boardRank.get(s.code) || null,
    upRatio: Math.round(sec.upRatio * 100),
    momentum5: sec.momentum5 != null ? round1(sec.momentum5) : null,
  };
}

function evaluateW2S(s, ctx, weights, info) {
  const y = info || getW2SInfo(s, ctx);
  if (!y) {
    return {
      mode: 'w2s',
      score: 0,
      factors: { reversal: 0, divergence: 0, fund: 0, sector: 0, trend: 0, recency: 0 },
      penalty: 0,
      sector: null,
      w2s: null,
    };
  }
  const limitPct = market.limitRatio(s.code, s.name, s.market) * 100;
  const reversalRatio = y.reversalPct / Math.max(1, limitPct);
  let reversalScore = 50 + Math.min(1, reversalRatio) * 35 + (y.weakOpen ? 8 : 0) + (y.reversalLimitUp ? 5 : 0);
  reversalScore = clamp(reversalScore);
  const typeScore = y.failedLimit ? 15 : y.longUpper ? 11 : 6;
  const divergenceScore = clamp(
    Math.min(1, (y.divergenceTurnover || 0) / 30) * 35 +
      Math.min(1, y.divergenceAmplitude / 15) * 35 +
      typeScore +
      (y.priorLimit ? 15 : 7),
  );
  const revAmountWan = Math.max(y.reversalAmountYi * 10000, 1);
  const revFund = clamp(50 + (y.mainNetReversal / revAmountWan) * 300);
  const fund = clamp(0.6 * fundFactor(s, ctx, true) + 0.4 * revFund);
  const sector = trendSectorFactor(s, ctx);
  const trend = emotionTrendFactor(s, ctx);
  const recency = [100, 86, 72, 58][Math.min(y.daysSince, 3)] ?? 50;
  const factors = {
    reversal: round1(reversalScore),
    divergence: round1(divergenceScore),
    fund: round1(fund),
    sector: round1(sector.score),
    trend: round1(trend),
    recency: round1(recency),
  };
  const raw = Object.keys(weights).reduce((a, k) => a + (factors[k] ?? 0) * weights[k], 0);
  let penalty = 0;
  if (s.pct != null && s.pct < -5) penalty += 3;
  if (y.daysSince >= 3 && s.close < y.reversalClose * 0.95) penalty += 3;
  if (s.gain20 != null && s.gain20 > 100) penalty += 3;
  const score = clamp(raw - penalty);
  return { mode: 'w2s', score, factors, penalty, sector, w2s: y };
}

function evaluateTrend(s, ctx, weights) {
  const sec = trendSectorFactor(s, ctx);
  const factors = {
    gain20: round1(market.percentile(ctx.pct.gain20, s.gain20)),
    gain5: round1(market.percentile(ctx.pct.gain5, s.gain5)),
    high: round1(market.highScore(s)),
    ma: round1(market.maScore(s)),
    fund: round1(fundFactor(s, ctx, true)),
    liq: round1(liqFactor(s)),
    sector: round1(sec.score),
    cap: round1(capFactor(s)),
  };
  const raw = Object.keys(weights).reduce((a, k) => a + factors[k] * weights[k], 0);
  const score = clamp(raw - riskPenalty(s, ctx, 'trend'));
  return { mode: 'trend', score, factors, sector: sec, penalty: riskPenalty(s, ctx, 'trend') };
}

function serialize(s, ctx, ev, mode) {
  const label = boardLabel(s, ctx);
  const tl = ctx.topMap.get(s.code);
  const hotInfo = getHotInfo(ctx, s.code);
  const topHot = firstStrongHot(hotInfo);
  const hotSellInfo = getHotSellInfo(ctx, s.code);
  const topHotSell = firstStrongHot(hotSellInfo);
  return {
    code: s.code,
    name: s.name,
    industry: s.industry,
    market: s.market,
    close: s.close,
    pct: s.pct != null ? round1(s.pct) : null,
    board: s.board,
    boardLabel: label.text,
    boardType: label.type,
    limit10: s.limit10,
    limit30: s.limit30,
    sealed: s.sealed,
    broken: s.broken,
    oneWord: s.oneWord,
    amountYi: s.amountYi != null ? Math.round(s.amountYi * 100) / 100 : null,
    turnover: s.turnover != null ? round1(s.turnover) : null,
    circMvYi: s.circMvYi != null ? Math.round(s.circMvYi) : null,
    pe: s.pe != null ? round1(s.pe) : null,
    netMF: s.netMF,
    mainNet: s.mainNet,
    mainNetYi: s.mainNet != null ? Math.round(s.mainNet / 1e4 * 100) / 100 : null,
    mainNet5Yi: s.mainNet5 != null ? Math.round(s.mainNet5 / 1e4 * 100) / 100 : null,
    gain5: s.gain5 != null ? round1(s.gain5) : null,
    gain10: s.gain10 != null ? round1(s.gain10) : null,
    gain20: s.gain20 != null ? round1(s.gain20) : null,
    gain60: s.gain60 != null ? round1(s.gain60) : null,
    highDist: s.highDist != null ? round1(s.highDist) : null,
    ma5: s.ma5,
    ma10: s.ma10,
    ma20: s.ma20,
    high60: s.high60,
    score: Math.round(ev.score * 10) / 10,
    grade: ev.score >= 85 ? 'S' : ev.score >= 75 ? 'A' : ev.score >= 65 ? 'B' : ev.score >= 55 ? 'C' : 'D',
    factors: ev.factors,
    sectorRank: ev.sector?.rank ?? null,
    sectorLimitUp: ev.sector?.limitUp ?? null,
    sectorHeat: ev.sector?.heat != null ? round1(ev.sector.heat) : null,
    themeHot: Boolean(ev?.theme?.hot),
    themeLabel: ev?.theme?.label || null,
    themeHeat: ev?.theme?.heat ?? null,
    themeLimitUp: ev?.theme?.limitUp ?? null,
    yin: ev.yin
      ? {
          days: ev.yin.days,
          netMFYi: Math.round((ev.yin.netMF / 1e4) * 100) / 100,
          mainNetYi: Math.round((ev.yin.mainNet / 1e4) * 100) / 100,
          amountYi: Math.round(ev.yin.amountYi * 100) / 100,
          avgTurnover: ev.yin.avgTurnover != null ? round1(ev.yin.avgTurnover) : null,
          cumPct: ev.yin.cumPct != null ? round1(ev.yin.cumPct) : null,
          startDate: ev.yin.startDate,
        }
      : null,
    w2s: ev.w2s
      ? {
          divergenceDate: ev.w2s.divergenceDate,
          reversalDate: ev.w2s.reversalDate,
          daysSince: ev.w2s.daysSince,
          divergenceTurnover: ev.w2s.divergenceTurnover != null ? round1(ev.w2s.divergenceTurnover) : null,
          divergenceAmplitude: ev.w2s.divergenceAmplitude,
          failedLimit: ev.w2s.failedLimit,
          longUpper: ev.w2s.longUpper,
          weakClose: ev.w2s.weakClose,
          reversalPct: ev.w2s.reversalPct,
          reversalAmountYi: ev.w2s.reversalAmountYi,
          reversalLimitUp: ev.w2s.reversalLimitUp,
          reversalOneWord: ev.w2s.reversalOneWord,
          weakOpen: ev.w2s.weakOpen,
        }
      : null,
    pattern: ev.pattern
      ? {
          windowDates: ev.pattern.windowDates,
          amp10: round1(ev.pattern.amp10),
          retStd: round1(ev.pattern.retStd),
          volRatio: ev.pattern.volRatio != null ? round1(ev.pattern.volRatio) : null,
          amtCv: ev.pattern.amtCv != null ? round1(ev.pattern.amtCv) : null,
          maDisp: ev.pattern.maDisp != null ? round1(ev.pattern.maDisp) : null,
          closeVsMa20: ev.pattern.closeVsMa20 != null ? round1(ev.pattern.closeVsMa20) : null,
          highDist: ev.pattern.highDist != null ? round1(ev.pattern.highDist) : null,
          rangePos: ev.pattern.rangePos != null ? round1(ev.pattern.rangePos) : null,
          ret20: ev.pattern.ret20 != null ? round1(ev.pattern.ret20) : null,
          ret5: ev.pattern.ret5 != null ? round1(ev.pattern.ret5) : null,
          last3Ret: ev.pattern.last3Ret != null ? round1(ev.pattern.last3Ret) : null,
          main5Ratio: ev.pattern.main5Ratio != null ? round1(ev.pattern.main5Ratio * 1000) / 10 : null,
          smallBodyRatio: ev.pattern.smallBodyRatio != null ? round1(ev.pattern.smallBodyRatio * 100) : null,
          dojiRatio: ev.pattern.dojiRatio != null ? round1(ev.pattern.dojiRatio * 100) : null,
          bigDropDays: ev.pattern.bigDropDays,
          limitInWindow: ev.pattern.limitInWindow,
          turnoverAvg: ev.pattern.turnoverAvg != null ? round1(ev.pattern.turnoverAvg) : null,
          todayRange: ev.pattern.todayRange != null ? round1(ev.pattern.todayRange) : null,
          todayVol: ev.pattern.todayVol != null ? round1(ev.pattern.todayVol) : null,
        }
      : null,
    pullback: ev.pullback
      ? {
          ma20: round1(ev.pullback.ma20),
          ma60: round1(ev.pullback.ma60),
          ma20Slope5: round1(ev.pullback.ma20Slope5),
          ma20Slope10: round1(ev.pullback.ma20Slope10),
          maPremium: round1(ev.pullback.maPremium),
          distMa20: round1(ev.pullback.distMa20),
          lowTouchPct: round1(ev.pullback.lowTouchPct),
          prevDev: round1(ev.pullback.prevDev),
          dev3: round1(ev.pullback.dev3),
          pullbackFromHigh: round1(ev.pullback.pullbackFromHigh),
          hotRank: ev.pullback.hotRank,
          sectorHeat: ev.pullback.sectorHeat,
          sectorLimitUp: ev.pullback.sectorLimitUp,
          mainRatio5: ev.pullback.mainRatio5 != null ? round1(ev.pullback.mainRatio5) : null,
        }
      : null,
    leaderRole: ev?.leaderRole || null,
    role: ev?.leaderRole?.role || null,
    roleLabel: ev?.leaderRole?.label || null,
    roleRank: ev?.leaderRole?.rank ?? null,
    roleReason: ev?.leaderRole?.reason || null,
    flags: makeFlags(s, ctx, mode, ev),
    reasons: makeReasons(s, ctx, mode, ev),
    topList: tl
      ? { netWan: tl.net != null ? Math.round(Number(tl.net) / 1e4) : null, reason: tl.reason, netRate: tl.netRate }
      : null,
    hotMoney: topHot
      ? {
          alias: topHot.alias,
          type: topHot.type,
          confidence: topHot.confidence,
          buyWan: Math.round(topHot.buyWan),
          netWan: Math.round(topHot.netWan),
          seats: topHot.seats,
        }
      : null,
    hotMoneySell: topHotSell
      ? {
          alias: topHotSell.alias,
          type: topHotSell.type,
          confidence: topHotSell.confidence,
          sellWan: Math.round(topHotSell.sellWan),
          netWan: Math.round(topHotSell.netWan),
          seats: topHotSell.seats,
        }
      : null,
    listDate: s.listDate,
  };
}

function filterStock(s, f, date) {
  return baseEligible(s, f, date);
}

function screen(params = {}) {
  const date = params.date;
  const mode = ['trend', 'yin', 'w2s', 'pattern', 'pullback'].includes(params.mode) ? params.mode : 'emotion';
  const ctx = market.getContext(date);
  if (!ctx) return null;
  const f = { ...DEFAULT_FILTERS, ...(params.filters || {}) };
  const weights = normalizeWeights(mode, params.weights);
  const all = [];
  let rawCount = 0;
  let leaderRoles = null;
  const themeFilterOn = mode === 'w2s' && f.hotTheme !== false && f.hotTheme !== '0';
  let themeExcluded = 0;

  if (mode === 'emotion') {
    for (const s of ctx.stocks) {
      if (!s.sealed && !(f.includeBroken && s.broken)) continue;
      if (s.board < Number(f.minBoard || 1)) continue;
      rawCount += 1;
      if (!filterStock(s, f, ctx.date)) continue;
      const ev = evaluateEmotion(s, ctx, weights);
      all.push({ s, ev });
    }
  } else if (mode === 'yin') {
    const minYin = Math.max(2, Math.min(Number(f.yinDays) || 2, 10));
    const flowType = ['main', 'total', 'both'].includes(f.flowType) ? f.flowType : 'main';
    for (const s of ctx.stocks) {
      const info = getYinInfo(s, ctx);
      if (info.days < minYin || !info.flowComplete || !yinFlowOk(info, flowType)) continue;
      rawCount += 1;
      if (!filterStock(s, f, ctx.date)) continue;
      const ev = evaluateYin(s, ctx, weights, info, flowType);
      all.push({ s, ev });
    }
  } else if (mode === 'w2s') {
    for (const s of ctx.stocks) {
      const info = getW2SInfo(s, ctx);
      if (!info) continue;
      rawCount += 1;
      if (!filterStock(s, f, ctx.date)) continue;
      const ev = evaluateW2S(s, ctx, weights, info);
      ev.theme = hotSectorInfo(s, ctx);
      if (themeFilterOn && !ev.theme.hot) {
        themeExcluded += 1;
        continue;
      }
      all.push({ s, ev });
    }
  } else if (mode === 'pattern') {
    const profile = pattern.getProfile(ctx);
    const dists = pattern.getDistributions(ctx);
    for (const s of ctx.stocks) {
      if (s.sealed || s.touched || s.broken) continue;
      if (s.seriesLen < 25) continue;
      if (s.gain20 != null && s.gain20 > 60) continue;
      const info = pattern.getPatternInfo(s, ctx, profile);
      if (!info || info.limitInWindow > 0 || info.windowDates.length < 8) continue;
      if (s.pct != null && s.pct <= -7) continue;
      if (info.highDist != null && info.highDist < -55) continue;
      if (info.amp10 > 12 || info.retStd > 8) continue;
      if (info.volRatio != null && info.volRatio > 1.8) continue;
      if (info.maDisp != null && info.maDisp > 15) continue;
      if (info.ret20 != null && info.ret20 > 25) continue;
      if (info.last3Ret != null && info.last3Ret > 12) continue;
      rawCount += 1;
      if (!filterStock(s, f, ctx.date)) continue;
      const ev = pattern.evaluatePattern(s, ctx, weights, profile, info, dists);
      all.push({ s, ev });
    }
  } else if (mode === 'pullback') {
    const hotThemes = pullback.getHotThemes(ctx);
    for (const s of ctx.stocks) {
      const info = pullback.getInfo(s, ctx, hotThemes);
      if (!info) continue;
      rawCount += 1;
      if (!filterStock(s, f, ctx.date)) continue;
      const ev = pullback.evaluate(s, ctx, weights, info, hotThemes);
      all.push({ s, ev });
    }
  } else {
    for (const s of ctx.stocks) {
      if (s.seriesLen < 20) continue;
      if (s.gain20 == null || s.gain20 < Number(f.minGain || 0)) continue;
      if (s.ma20 == null || s.close < s.ma20) continue;
      if (s.highDist == null || s.highDist < -25) continue;
      rawCount += 1;
      if (!filterStock(s, f, ctx.date)) continue;
      const ev = evaluateTrend(s, ctx, weights);
      all.push({ s, ev });
    }
  }

  if (mode === 'emotion') {
    const roleData = getLeaderRoleMap(ctx);
    leaderRoles = roleData.summary;
    for (const item of all) {
      item.ev.leaderRole = roleData.map.get(item.s.code) || null;
    }
    const prio = (r) => (r ? leaderRole.PRIORITY[r] ?? 9 : 9);
    all.sort(
      (a, b) =>
        prio(a.ev.leaderRole?.role) - prio(b.ev.leaderRole?.role) ||
        (a.ev.leaderRole?.rank || 99) - (b.ev.leaderRole?.rank || 99) ||
        b.ev.score - a.ev.score ||
        (b.s.amount || 0) - (a.s.amount || 0),
    );
  } else {
    all.sort((a, b) => b.ev.score - a.ev.score || b.s.board - a.s.board || (b.s.amount || 0) - (a.s.amount || 0));
  }
  let matched = all.length;
  if (Number(f.minScore) > 0) {
    for (let i = 0; i < all.length; i += 1) {
      if (all[i].ev.score < Number(f.minScore)) {
        matched = i;
        break;
      }
    }
    all.length = matched;
  }
  const limit = Math.max(1, Math.min(Number(f.limit) || 60, 200));
  const top = all.slice(0, limit).map(({ s, ev }) => serialize(s, ctx, ev, mode));
  return {
    date: ctx.date,
    mode,
    weights,
    stocks: top,
    counts: {
      candidates: rawCount,
      matched,
      returned: top.length,
      limitUp: ctx.market.limitUp,
      broken: ctx.market.broken,
      sectors: ctx.sectors.length,
      themeExcluded,
      themeApplied: themeFilterOn,
    },
    themeMeta: {
      available: true,
      source: 'Tushare 行业板块 · 涨停家数/板块热度',
      rule: '板块涨停 ≥2 家，或板块热度 ≥70',
      hotTheme: themeFilterOn,
    },
    patternMeta: mode === 'pattern' ? pattern.publicProfile(pattern.getProfile(ctx)) : null,
    pullbackMeta: mode === 'pullback' ? pullback.publicMeta(ctx) : null,
    leaderRoles: mode === 'emotion' ? leaderRoles : null,
    market: ctx.market,
    sectors: serializeSectors(ctx, limit),
  };
}

function serializeSectors(ctx, limit = 15) {
  return ctx.sectors.slice(0, limit).map((sec) => ({
    name: sec.name,
    heat: round1(sec.heat),
    limitUpCount: sec.limitUpCount,
    brokenCount: sec.brokenCount,
    avgPct: sec.avgPct != null ? round1(sec.avgPct) : null,
    upRatio: Math.round(sec.upRatio * 100),
    momentum5: sec.momentum5 != null ? round1(sec.momentum5) : null,
    stockCount: sec.stockCount,
    totalAmountYi: Math.round(sec.totalAmountYi),
    leader: sec.leader
      ? { code: sec.leader.code, name: sec.leader.name, board: sec.leader.board, pct: round1(sec.leader.pct) }
      : null,
    stocks: sec.limitStocks.slice(0, 6).map((s) => ({ code: s.code, name: s.name, board: s.board })),
  }));
}

function getDashboard(params = {}) {
  const ctx = market.getContext(params.date);
  if (!ctx) return null;
  const mode = ['trend', 'yin', 'w2s', 'pattern', 'pullback'].includes(params.mode) ? params.mode : 'emotion';
  const weights = normalizeWeights(mode, params.weights);
  const result = screen({ ...params, mode });
  return {
    ...result,
    availableDates: market.getAvailableDates(),
    builtAt: store.state.meta?.builtAt || null,
    latestDate: store.state.meta?.latestDate || ctx.date,
    allSectors: ctx.sectors.map((s) => s.name),
    market: ctx.market,
    seatsAvailable: Boolean(ctx.day?.ti && ctx.day.ti.length),
    defaults: { filters: DEFAULT_FILTERS, weights: DEFAULT_WEIGHTS },
    activeWeights: weights,
  };
}

function getStockDetail(code, date, modeParam, weightsParam, flowTypeParam) {
  const ctx = market.getContext(date);
  if (!ctx) return null;
  const s = ctx.byCode.get(code);
  if (!s) return null;
  const mode = ['trend', 'yin', 'w2s', 'pattern', 'pullback'].includes(modeParam) ? modeParam : 'emotion';
  const emoCustom = weightsParam && typeof weightsParam === 'object'
    ? weightsParam.emotion || (weightsParam.height != null ? weightsParam : null)
    : null;
  const trendCustom = weightsParam && typeof weightsParam === 'object'
    ? weightsParam.trend || (weightsParam.gain20 != null ? weightsParam : null)
    : null;
  const yinCustom = weightsParam && typeof weightsParam === 'object'
    ? weightsParam.yin || (weightsParam.flow != null ? weightsParam : null)
    : null;
  const w2sCustom = weightsParam && typeof weightsParam === 'object'
    ? weightsParam.w2s || (weightsParam.reversal != null ? weightsParam : null)
    : null;
  const patternCustom = weightsParam && typeof weightsParam === 'object'
    ? weightsParam.pattern || (weightsParam.turn != null && weightsParam.low != null ? weightsParam : null)
    : null;
  const pullbackCustom = weightsParam && typeof weightsParam === 'object'
    ? weightsParam.pullback || (weightsParam.trend != null && weightsParam.touch != null ? weightsParam : null)
    : null;
  const ew = normalizeWeights('emotion', emoCustom);
  const tw = normalizeWeights('trend', trendCustom);
  const yw = normalizeWeights('yin', yinCustom);
  const ww = normalizeWeights('w2s', w2sCustom);
  const pw = normalizeWeights('pattern', patternCustom);
  const pbw = normalizeWeights('pullback', pullbackCustom);
  const flowType = ['main', 'total', 'both'].includes(flowTypeParam) ? flowTypeParam : 'total';
  const emotion = evaluateEmotion(s, ctx, ew);
  const trend = evaluateTrend(s, ctx, tw);
  const yinInfo = getYinInfo(s, ctx);
  const yin = evaluateYin(s, ctx, yw, yinInfo, flowType);
  const w2sInfo = getW2SInfo(s, ctx);
  const w2s = evaluateW2S(s, ctx, ww, w2sInfo);
  const patternProfile = pattern.getProfile(ctx);
  const patternInfo = pattern.getPatternInfo(s, ctx, patternProfile);
  const patternDists = pattern.getDistributions(ctx);
  const patternEv = pattern.evaluatePattern(s, ctx, pw, patternProfile, patternInfo, patternDists);
  const pullbackHot = pullback.getHotThemes(ctx);
  const pullbackInfo = pullback.getInfo(s, ctx, pullbackHot);
  const pullbackEv = pullback.evaluate(s, ctx, pbw, pullbackInfo, pullbackHot);
  const active =
    mode === 'trend'
      ? trend
      : mode === 'yin'
        ? yin
        : mode === 'w2s'
          ? w2s
          : mode === 'pattern'
            ? patternEv
            : mode === 'pullback'
              ? pullbackEv
              : emotion;

  const idx = ctx.dates.indexOf(ctx.date);
  const kline = [];
  for (let i = Math.max(0, idx - 59); i <= idx; i += 1) {
    const d = ctx.dates[i];
    const row = market.getRowMap(d).get(code);
    if (!row) continue;
    const sealed = market.getSealed(d).sealed.has(code);
    kline.push({
      date: d,
      open: row[1],
      high: row[2],
      low: row[3],
      close: row[4],
      pct: row[6] != null ? round1(row[6]) : null,
      amountYi: row[7] != null ? Math.round((row[7] / 1e5) * 100) / 100 : null,
      sealed,
      board: sealed ? market.boardCount(code, d, ctx.dates) : 0,
    });
  }

  const limits = [];
  for (const d of s.limitDates.slice(0, 20)) {
    const row = market.getRowMap(d).get(code);
    if (!row) continue;
    limits.push({
      date: d,
      close: row[4],
      pct: round1(row[6]),
      board: market.boardCount(code, d, ctx.dates),
      oneWord: market.getSealed(d).limitUp.get(code)?.oneWord || false,
    });
  }

  const mf = [];
  for (let i = Math.max(0, idx - 9); i <= idx; i += 1) {
    const d = ctx.dates[i];
    const row = market.getRowMap(d).get(code);
    if (!row) continue;
    mf.push({
      date: d,
      netMF: row[15],
      mainNet: row[16],
      amountYi: row[7] != null ? Math.round((row[7] / 1e5) * 100) / 100 : null,
    });
  }

  const sec = ctx.sectorMap.get(s.industry);
  const peers = (sec?.limitStocks || [])
    .filter((p) => p.code !== code)
    .slice(0, 6)
    .map((p) => ({ code: p.code, name: p.name, board: p.board, pct: round1(p.pct) }));

  const tl = ctx.topMap.get(code);
  const lhbHistory = [];
  for (let i = idx; i >= 0 && i >= idx - 9; i -= 1) {
    const d = ctx.dates[i];
    const entry = (store.getDay(d)?.tl || []).find((x) => x.code === code);
    if (entry) {
      lhbHistory.push({
        date: d,
        netWan: entry.net != null ? Math.round(Number(entry.net) / 1e4) : null,
        netRate: entry.netRate,
        reason: entry.reason,
      });
    }
  }
  const recentDays = ctx.dates
    .slice(Math.max(0, idx - 9), idx + 1)
    .map((d) => store.getDay(d))
    .filter(Boolean);
  const seatInfo = getHotInfo(ctx, code);
  const sellInfo = getHotSellInfo(ctx, code);
  const buySeats = seatInfo.seats.slice(0, 8).map((seat) => ({
    ...seat,
    recent: hotmoney.recentSeatStats(recentDays, seat.exalter, '0'),
  }));
  const sellSeats = sellInfo.seats.slice(0, 8).map((seat) => ({
    ...seat,
    recent: hotmoney.recentSeatStats(recentDays, seat.exalter, '1'),
  }));
  const hotConfig = hotmoney.configInfo();
  const seatPayload = {
    available: seatInfo.available || sellInfo.available,
    hasStockSeats: buySeats.length > 0,
    hasStockSellSeats: sellSeats.length > 0,
    date: ctx.date,
    buy: buySeats,
    sell: sellSeats,
    hot: seatInfo.hot.slice(0, 5),
    hotSell: sellInfo.hot.slice(0, 5),
    disclaimer: hotConfig.disclaimer,
    sources: hotConfig.sources,
  };

  const payload = serialize(s, ctx, active, mode);
  const themeInfo = hotSectorInfo(s, ctx);
  const roleData = getLeaderRoleMap(ctx);
  const roleInfo = roleData.map.get(code) || null;
  const result = {
    ...payload,
    date: ctx.date,
    mode,
    leaderRole: roleInfo,
    role: roleInfo?.role || null,
    roleLabel: roleInfo?.label || null,
    roleRank: roleInfo?.rank ?? null,
    roleReason: roleInfo?.reason || null,
    leaderRoleMeta: roleData.summary,
    themeHot: themeInfo.hot,
    themeLabel: themeInfo.label,
    themeHeat: themeInfo.heat,
    themeLimitUp: themeInfo.limitUp,
    themeUpRatio: themeInfo.upRatio,
    themeMomentum5: themeInfo.momentum5,
    emotionScore: Math.round(emotion.score * 10) / 10,
    emotionGrade: emotion.score >= 85 ? 'S' : emotion.score >= 75 ? 'A' : emotion.score >= 65 ? 'B' : emotion.score >= 55 ? 'C' : 'D',
    trendScore: Math.round(trend.score * 10) / 10,
    trendGrade: trend.score >= 85 ? 'S' : trend.score >= 75 ? 'A' : trend.score >= 65 ? 'B' : trend.score >= 55 ? 'C' : 'D',
    yinScore: Math.round(yin.score * 10) / 10,
    yinGrade: yin.score >= 85 ? 'S' : yin.score >= 75 ? 'A' : yin.score >= 65 ? 'B' : yin.score >= 55 ? 'C' : 'D',
    w2sScore: Math.round(w2s.score * 10) / 10,
    w2sGrade: w2s.score >= 85 ? 'S' : w2s.score >= 75 ? 'A' : w2s.score >= 65 ? 'B' : w2s.score >= 55 ? 'C' : 'D',
    patternScore: Math.round(patternEv.score * 10) / 10,
    patternGrade: patternEv.score >= 85 ? 'S' : patternEv.score >= 75 ? 'A' : patternEv.score >= 65 ? 'B' : patternEv.score >= 55 ? 'C' : 'D',
    pullbackScore: Math.round(pullbackEv.score * 10) / 10,
    pullbackGrade: pullbackEv.score >= 85 ? 'S' : pullbackEv.score >= 75 ? 'A' : pullbackEv.score >= 65 ? 'B' : pullbackEv.score >= 55 ? 'C' : 'D',
    emotionFactors: emotion.factors,
    trendFactors: trend.factors,
    yinFactors: yin.factors,
    w2sFactors: w2s.factors,
    patternFactors: patternEv.factors,
    pullbackFactors: pullbackEv.factors,
    emotionWeights: ew,
    trendWeights: tw,
    yinWeights: yw,
    w2sWeights: ww,
    patternWeights: pw,
    pullbackWeights: pbw,
    pattern: patternInfo
      ? {
          windowDates: patternInfo.windowDates,
          amp10: round1(patternInfo.amp10),
          retStd: round1(patternInfo.retStd),
          volRatio: patternInfo.volRatio != null ? round1(patternInfo.volRatio) : null,
          amtCv: patternInfo.amtCv != null ? round1(patternInfo.amtCv) : null,
          maDisp: patternInfo.maDisp != null ? round1(patternInfo.maDisp) : null,
          closeVsMa20: patternInfo.closeVsMa20 != null ? round1(patternInfo.closeVsMa20) : null,
          highDist: patternInfo.highDist != null ? round1(patternInfo.highDist) : null,
          rangePos: patternInfo.rangePos != null ? round1(patternInfo.rangePos) : null,
          ret20: patternInfo.ret20 != null ? round1(patternInfo.ret20) : null,
          ret5: patternInfo.ret5 != null ? round1(patternInfo.ret5) : null,
          last3Ret: patternInfo.last3Ret != null ? round1(patternInfo.last3Ret) : null,
          main5Ratio: patternInfo.main5Ratio != null ? round1(patternInfo.main5Ratio * 1000) / 10 : null,
          smallBodyRatio: patternInfo.smallBodyRatio != null ? round1(patternInfo.smallBodyRatio * 100) : null,
          dojiRatio: patternInfo.dojiRatio != null ? round1(patternInfo.dojiRatio * 100) : null,
          bigDropDays: patternInfo.bigDropDays,
          limitInWindow: patternInfo.limitInWindow,
          turnoverAvg: patternInfo.turnoverAvg != null ? round1(patternInfo.turnoverAvg) : null,
          todayRange: patternInfo.todayRange != null ? round1(patternInfo.todayRange) : null,
          todayVol: patternInfo.todayVol != null ? round1(patternInfo.todayVol) : null,
        }
      : null,
    patternMeta: pattern.publicProfile(patternProfile),
    pullback: pullbackInfo
      ? {
          ma20: round1(pullbackInfo.ma20),
          ma60: round1(pullbackInfo.ma60),
          ma20Slope5: round1(pullbackInfo.ma20Slope5),
          ma20Slope10: round1(pullbackInfo.ma20Slope10),
          maPremium: round1(pullbackInfo.maPremium),
          distMa20: round1(pullbackInfo.distMa20),
          lowTouchPct: round1(pullbackInfo.lowTouchPct),
          prevDev: round1(pullbackInfo.prevDev),
          dev3: round1(pullbackInfo.dev3),
          pullbackFromHigh: round1(pullbackInfo.pullbackFromHigh),
          mainRatio5: pullbackInfo.mainRatio5 != null ? round1(pullbackInfo.mainRatio5) : null,
          hotRank: pullbackInfo.hotRank,
          sectorHeat: pullbackInfo.sectorHeat,
          sectorLimitUp: pullbackInfo.sectorLimitUp,
        }
      : null,
    pullbackMeta: pullback.publicMeta(ctx),
    yin: {
      days: yinInfo.days,
      netMFYi: Math.round((yinInfo.netMF / 1e4) * 100) / 100,
      mainNetYi: Math.round((yinInfo.mainNet / 1e4) * 100) / 100,
      amountYi: Math.round(yinInfo.amountYi * 100) / 100,
      avgTurnover: yinInfo.avgTurnover != null ? round1(yinInfo.avgTurnover) : null,
      cumPct: yinInfo.cumPct != null ? round1(yinInfo.cumPct) : null,
      startDate: yinInfo.startDate,
      flowType,
    },
    w2s: w2sInfo
      ? {
          divergenceDate: w2sInfo.divergenceDate,
          reversalDate: w2sInfo.reversalDate,
          daysSince: w2sInfo.daysSince,
          divergenceTurnover: w2sInfo.divergenceTurnover != null ? round1(w2sInfo.divergenceTurnover) : null,
          divergenceAmplitude: w2sInfo.divergenceAmplitude,
          divergenceAmountYi: w2sInfo.divergenceAmountYi,
          failedLimit: w2sInfo.failedLimit,
          longUpper: w2sInfo.longUpper,
          weakClose: w2sInfo.weakClose,
          priorLimit: w2sInfo.priorLimit,
          divergenceLow: w2sInfo.divergenceLow,
          reversalPct: w2sInfo.reversalPct,
          reversalAmountYi: w2sInfo.reversalAmountYi,
          reversalTurnover: w2sInfo.reversalTurnover != null ? round1(w2sInfo.reversalTurnover) : null,
          reversalClose: w2sInfo.reversalClose,
          reversalLimitUp: w2sInfo.reversalLimitUp,
          reversalOneWord: w2sInfo.reversalOneWord,
          weakOpen: w2sInfo.weakOpen,
          mainNetReversal: w2sInfo.mainNetReversal,
        }
      : null,
    kline,
    limits,
    moneyflow: mf,
    topList: tl
      ? {
          netWan: tl.net != null ? Math.round(Number(tl.net) / 1e4) : null,
          netRate: tl.netRate,
          reason: tl.reason,
          buyWan: tl.buy != null ? Math.round(Number(tl.buy) / 1e4) : null,
          sellWan: tl.sell != null ? Math.round(Number(tl.sell) / 1e4) : null,
        }
      : null,
    lhbHistory,
    seats: seatPayload,
    peers,
    sector: sec
      ? {
          name: sec.name,
          heat: round1(sec.heat),
          limitUpCount: sec.limitUpCount,
          avgPct: sec.avgPct != null ? round1(sec.avgPct) : null,
          rank: sec.boardRank.get(code) || null,
        }
      : null,
    stats: {
      amountYi: s.amountYi != null ? Math.round(s.amountYi * 100) / 100 : null,
      turnover: s.turnover != null ? round1(s.turnover) : null,
      circMvYi: s.circMvYi != null ? Math.round(s.circMvYi) : null,
      pe: s.pe != null ? round1(s.pe) : null,
      pb: s.pb != null ? round1(s.pb) : null,
      high60: s.high60,
      ma5: s.ma5,
      ma10: s.ma10,
      ma20: s.ma20,
    },
    limitsSummary: {
      board: s.board,
      limit10: s.limit10,
      limit30: s.limit30,
      oneWord: s.oneWord,
      broken: s.broken,
      highDist: s.highDist != null ? round1(s.highDist) : null,
    },
  };
  result.forecast = forecast.buildForecast(result);
  return result;
}

module.exports = {
  DEFAULT_WEIGHTS,
  DEFAULT_FILTERS,
  screen,
  getDashboard,
  getStockDetail,
  normalizeWeights,
};
