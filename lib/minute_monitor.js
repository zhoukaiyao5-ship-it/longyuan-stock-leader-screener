'use strict';

const eastmoney = require('./eastmoney');
const absorption = require('./absorption');
const screener = require('./screener');
const store = require('./store');

const LEADER_LIMIT = 12;
let cache = { ts: 0, data: null };
let inflight = null;
const pickCache = new Map();

const round = (v, n = 2) => {
  if (!Number.isFinite(Number(v))) return null;
  const p = 10 ** n;
  return Math.round(Number(v) * p) / p;
};

function timeSec(t) {
  const m = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(String(t || ''));
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

function beijingParts() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return {
    y: d.getUTCFullYear(),
    m: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    weekday: d.getUTCDay(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
  };
}

function beijingDate() {
  const p = beijingParts();
  return `${p.y}${String(p.m).padStart(2, '0')}${String(p.day).padStart(2, '0')}`;
}

function marketState() {
  const p = beijingParts();
  const mins = p.hour * 60 + p.minute;
  const time = `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}:${String(p.second).padStart(2, '0')}`;
  const date = `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
  if (p.weekday === 0 || p.weekday === 6) {
    return { isOpen: false, label: '周末休市', session: 'closed', beijingTime: `${date} ${time}` };
  }
  if (mins < 9 * 60 + 30) {
    return { isOpen: false, label: '未开盘', session: 'preopen', beijingTime: `${date} ${time}` };
  }
  if (mins < 11 * 60 + 30) {
    return { isOpen: true, label: '交易中', session: 'morning', beijingTime: `${date} ${time}` };
  }
  if (mins < 13 * 60) {
    return { isOpen: false, label: '午间休市', session: 'lunch', beijingTime: `${date} ${time}` };
  }
  if (mins < 15 * 60) {
    return { isOpen: true, label: '交易中', session: 'afternoon', beijingTime: `${date} ${time}` };
  }
  return { isOpen: false, label: '已收盘', session: 'closed', beijingTime: `${date} ${time}` };
}

/**
 * 监控池只取最近一个已收盘交易日的情绪龙头榜；盘中不扫描全市场。
 * 盘中若当天日线尚未更新，最近交易日自然就是“前一交易日”。
 */
function resolveDates(market) {
  const dates = store.state.meta?.dates || store.sortedDates();
  if (!dates.length) throw new Error('尚无日线缓存，无法确定龙头榜日期');
  const latest = dates[dates.length - 1];
  const p = beijingParts();
  const mins = p.hour * 60 + p.minute;
  const weekday = p.weekday >= 1 && p.weekday <= 5;
  const today = beijingDate();
  // 交易日 09:30 后（含午休、收盘后）目标会话是今天；否则展示最近一个交易会话。
  const sessionDate = weekday && mins >= 9 * 60 + 30 ? today : latest;
  const before = dates.filter((d) => d < sessionDate);
  const pickDate = before.length ? before[before.length - 1] : latest;
  return { pickDate, sessionDate };
}

function getPicks(market) {
  const { pickDate, sessionDate } = resolveDates(market);
  if (pickCache.has(pickDate)) return { picks: pickCache.get(pickDate), pickDate, sessionDate };

  const sources = [
    { mode: 'emotion', label: '情绪' },
    { mode: 'trend', label: '趋势' },
  ];
  const map = new Map();
  for (const source of sources) {
    let result = null;
    try {
      result = screener.screen({
        date: pickDate,
        mode: source.mode,
        filters: { limit: LEADER_LIMIT },
      });
    } catch {
      result = null;
    }
    (result?.stocks || []).slice(0, LEADER_LIMIT).forEach((s, i) => {
      let rec = map.get(s.code);
      if (!rec) {
        rec = {
          date: pickDate,
          code: s.code,
          name: s.name,
          industry: s.industry,
          modes: [],
        };
        map.set(s.code, rec);
      }
      rec.modes.push({
        mode: source.mode,
        label: source.label,
        rank: i + 1,
        score: s.score,
        grade: s.grade,
        boardLabel: s.boardLabel,
      });
    });
  }
  if (!map.size) {
    throw new Error(`${pickDate} 情绪/趋势龙头榜均无符合条件的候选`);
  }
  const picks = [...map.values()].sort((a, b) => {
    const ar = Math.min(...a.modes.map((m) => m.rank));
    const br = Math.min(...b.modes.map((m) => m.rank));
    return ar - br || a.code.localeCompare(b.code);
  });
  pickCache.set(pickDate, picks);
  return { picks, pickDate, sessionDate };
}

async function build() {
  const market = marketState();
  const { picks, pickDate, sessionDate } = getPicks(market);
  const quotes = await eastmoney.getQuotesByCodes(picks.map((p) => p.code));
  const items = [];
  const errors = [];
  await Promise.all(
    picks.map(async (pick) => {
      const q = quotes.get(pick.code);
      if (!q) {
        errors.push(`${pick.name}: 无实时报价`);
        return;
      }
      try {
        const ticks = await eastmoney.getTicks(q.secid);
        const analysis = absorption.analyze(ticks, q, market);
        items.push({
          code: q.code,
          name: pick.name || q.name,
          secid: q.secid,
          market: q.secid.startsWith('1.') ? 'SH' : 'SZ',
          pick,
          quote: {
            price: round(q.price, 2),
            pct: round(q.pct, 2),
            amountYi: round(q.amountYi, 2),
            turnover: round(q.turnover, 2),
            high: round(q.high, 2),
            low: round(q.low, 2),
            open: round(q.open, 2),
            preClose: round(q.preClose, 2),
            totalMvYi: q.totalMv != null ? round(q.totalMv / 1e8, 1) : null,
          },
          ...analysis,
        });
      } catch (err) {
        errors.push(`${pick.name}: ${err.message}`);
      }
    }),
  );
  if (!items.length) {
    throw new Error(errors[0] || '逐笔数据获取失败');
  }
  items.sort((a, b) => b.score - a.score || b.quote.pct - a.quote.pct);
  items.forEach((item, index) => {
    item.rank = index + 1;
  });
  const summary = {
    count: items.length,
    strong: items.filter((x) => x.status === '强承接').length,
    absorbing: items.filter((x) => x.status === '承接中').length,
    uncontrolled: items.filter((x) => x.status === '抛压失控').length,
    sealed: items.filter((x) => x.status === '强势封板').length,
    noPressure: items.filter((x) => x.status === '观察' || x.status === '数据不足').length,
    totalSellWan: Math.round(items.reduce((a, x) => a + (x.largeSellWan || 0), 0)),
    totalBuyWan: Math.round(items.reduce((a, x) => a + (x.largeBuyWan || 0), 0)),
  };
  const data = {
    ok: true,
    generatedAt: new Date().toISOString(),
    market,
    watchlist: {
      date: pickDate,
      sessionDate,
      modes: ['emotion', 'trend'],
      label: '情绪龙头前12 + 趋势龙头前12',
      limitPerMode: LEADER_LIMIT,
      count: picks.length,
      picks,
    },
    summary,
    leaders: items,
    errors,
    source: {
      name: '东方财富 push2 实时行情/逐笔聚合',
      watchlist: 'Tushare 前一交易日情绪龙头前12 + 趋势龙头前12',
      detailInterval: '约 3 秒聚合',
      snapshotCount: eastmoney.DETAIL_COUNT,
    },
    disclaimer:
      '监控池为 Tushare 前一交易日情绪龙头前 12 + 趋势龙头前 12（去重），不扫描全市场；实时逐笔使用东方财富公开接口的 3 秒聚合与方向字段。大额成交是代理指标，并非交易所逐笔委托或 Level-2；接口非官方，可能限流或变更。仅用于研究，不构成投资建议。',
  };
  if (items.length) {
    const lastTimes = items.map((x) => x.lastTickTime).filter(Boolean).sort();
    data.lastTickTime = lastTimes.length ? lastTimes[lastTimes.length - 1] : null;
    const lastSec = timeSec(data.lastTickTime);
    const p = beijingParts();
    const nowSec = p.hour * 3600 + p.minute * 60 + p.second;
    const fresh = lastSec != null && nowSec - lastSec >= -30 && nowSec - lastSec <= 180;
    data.dataLive = Boolean(market.isOpen && fresh);
    data.mode = data.dataLive ? 'live' : market.isOpen ? 'delayed' : 'replay';
    data.market = { ...market, dataLive: data.dataLive };
  }
  return data;
}

async function getMonitor(force = false) {
  const market = marketState();
  const ttl = market.isOpen ? 6000 : 30000;
  if (!force && cache.data && Date.now() - cache.ts < ttl) return cache.data;
  if (inflight) return inflight;
  inflight = build()
    .then((data) => {
      cache = { ts: Date.now(), data };
      return data;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

module.exports = { getMonitor, marketState };
