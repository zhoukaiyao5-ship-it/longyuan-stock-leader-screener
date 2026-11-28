'use strict';

const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'hotmoney-seats.json');

const AGGREGATE_NAMES = new Set([
  '自然人',
  '中小投资者',
  '其他自然人',
  '机构投资者',
  '深股通投资者',
  '沪股通投资者',
  '其他投资者',
  '沪股通',
  '深股通',
]);

let configCache = { stamp: 0, data: { seats: [], sources: [], disclaimer: '' } };

function loadConfig() {
  try {
    const stat = fs.statSync(FILE);
    const stamp = stat.mtimeMs;
    if (stamp !== configCache.stamp) {
      const parsed = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      configCache = {
        stamp,
        data: {
          seats: Array.isArray(parsed.seats) ? parsed.seats : [],
          sources: parsed.sources || [],
          disclaimer: parsed.disclaimer || '',
        },
      };
    }
  } catch (err) {
    console.warn('[hotmoney] 读取席位映射失败：', err.message);
  }
  return configCache.data;
}

function isAggregate(name) {
  const n = String(name || '').trim();
  if (AGGREGATE_NAMES.has(n)) return true;
  return /^(其他)?自然人$|投资者$/.test(n) && n.length <= 12;
}

function classify(exalter) {
  const name = String(exalter || '').trim();
  if (!name || isAggregate(name)) return null;
  const cfg = loadConfig();
  for (const entry of cfg.seats) {
    if (!entry || !Array.isArray(entry.matches)) continue;
    if (entry.matches.some((m) => m && name.includes(m))) {
      return {
        name: entry.name,
        type: entry.type || '游资',
        confidence: entry.confidence || 'medium',
        note: entry.note || '',
      };
    }
  }
  if (name.includes('机构专用')) {
    return { name: '机构专用', type: '机构', confidence: 'high', note: '' };
  }
  if (/沪股通专用|深股通专用/.test(name)) {
    return { name: '北向资金', type: '北向', confidence: 'high', note: '' };
  }
  if (name.includes('证券股份有限公司总部') || name.includes('证券股份有限公司分公司')) {
    return { name: '券商总部/分公司', type: '其他', confidence: 'low', note: '' };
  }
  return { name: null, type: '未收录席位', confidence: null, note: '' };
}

function isHotType(cls) {
  return Boolean(cls && cls.name && /游资/.test(cls.type || ''));
}

function isStrongConfidence(cls) {
  return Boolean(cls && (cls.confidence === 'high' || cls.confidence === 'medium'));
}

function seatsFor(day, code, side = '0') {
  const isBuySide = String(side) === '0';
  const rows = (day?.ti || []).filter(
    (r) => r && r.code === code && String(r.side) === String(side) && !isAggregate(r.exalter),
  );
  const bySeat = new Map();
  for (const r of rows) {
    const cls = classify(r.exalter);
    if (!cls) continue;
    let rec = bySeat.get(r.exalter);
    if (!rec) {
      rec = {
        exalter: r.exalter,
        buy: 0,
        sell: 0,
        net: 0,
        buyRate: 0,
        sellRate: 0,
        cls,
        reasons: new Set(),
      };
      bySeat.set(r.exalter, rec);
    }
    rec.buy += Number(r.buy) || 0;
    rec.sell += Number(r.sell) || 0;
    rec.net += Number(r.net) || 0;
    rec.buyRate += Number(r.buyRate) || 0;
    rec.sellRate += Number(r.sellRate) || 0;
    for (const reason of r.reasons || []) rec.reasons.add(reason);
  }

  const seats = [...bySeat.values()]
    .filter((r) => (isBuySide ? r.buy > 0 : r.sell > 0))
    .sort((a, b) => (isBuySide ? b.buy - a.buy : b.sell - a.sell))
    .map((r) => ({
      exalter: r.exalter,
      alias: r.cls.name,
      type: r.cls.type,
      confidence: r.cls.confidence,
      note: r.cls.note,
      buyWan: r.buy / 1e4,
      sellWan: r.sell / 1e4,
      netWan: r.net / 1e4,
      buyRate: r.buyRate,
      sellRate: r.sellRate,
      reasons: [...r.reasons],
      isHot: isHotType(r.cls),
      strong: isStrongConfidence(r.cls),
    }));

  const hotMap = new Map();
  for (const seat of seats) {
    if (!seat.isHot) continue;
    // 买方榜只把净买入为正的席位视为“进场”；卖方榜只把净卖出为负的视为“离场”。
    if (isBuySide ? !(seat.netWan > 0) : !(seat.netWan < 0)) continue;
    let h = hotMap.get(seat.alias);
    if (!h) {
      h = {
        alias: seat.alias,
        type: seat.type,
        confidence: seat.confidence,
        buyWan: 0,
        sellWan: 0,
        netWan: 0,
        seats: 0,
      };
      hotMap.set(seat.alias, h);
    }
    h.buyWan += seat.buyWan;
    h.sellWan += seat.sellWan;
    h.netWan += seat.netWan;
    h.seats += 1;
  }
  const hot = [...hotMap.values()].sort((a, b) =>
    isBuySide ? b.buyWan - a.buyWan : b.sellWan - a.sellWan,
  );

  return { seats, hot, available: Boolean(day?.ti && day.ti.length) };
}

function buySeatsFor(day, code) {
  return seatsFor(day, code, '0');
}

function sellSeatsFor(day, code) {
  return seatsFor(day, code, '1');
}

/**
 * 统计某席位在最近 N 个交易日的买方上榜情况。
 * days: [{d, ti}, ...]
 */
function recentSeatStats(days, exalter, side = '0') {
  let entries = 0;
  let buy = 0;
  let sell = 0;
  let net = 0;
  const dates = new Set();
  const stocks = new Set();
  for (const day of days || []) {
    for (const r of day?.ti || []) {
      if (r.exalter !== exalter || String(r.side) !== String(side)) continue;
      entries += 1;
      buy += Number(r.buy) || 0;
      sell += Number(r.sell) || 0;
      net += Number(r.net) || 0;
      dates.add(day.d);
      stocks.add(r.code);
    }
  }
  return {
    entries,
    days: dates.size,
    stocks: stocks.size,
    buyWan: buy / 1e4,
    sellWan: sell / 1e4,
    netWan: net / 1e4,
  };
}

function configInfo() {
  const cfg = loadConfig();
  return { disclaimer: cfg.disclaimer, sources: cfg.sources, count: cfg.seats.length };
}

module.exports = {
  loadConfig,
  classify,
  buySeatsFor,
  sellSeatsFor,
  seatsFor,
  recentSeatStats,
  configInfo,
  isAggregate,
  isHotType,
  isStrongConfidence,
};
