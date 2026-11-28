'use strict';

const eastmoney = require('./eastmoney');
const absorption = require('./absorption');

const LEADER_LIMIT = 12;
let cache = { ts: 0, data: null };
let inflight = null;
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

async function build() {
  const market = marketState();
  const leaders = await eastmoney.getLeaders(LEADER_LIMIT);
  if (!leaders.length) throw new Error('东方财富实时榜单为空');
  const items = [];
  const errors = [];
  await Promise.all(
    leaders.map(async (q) => {
      try {
        const ticks = await eastmoney.getTicks(q.secid);
        const analysis = absorption.analyze(ticks, q, market);
        items.push({
          code: q.code,
          name: q.name,
          secid: q.secid,
          market: q.market,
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
        errors.push(`${q.name}: ${err.message}`);
      }
    }),
  );
  if (!items.length) {
    throw new Error(errors[0] || '逐笔数据获取失败');
  }
  items.sort((a, b) => b.score - a.score || (b.quote.pct || 0) - (a.quote.pct || 0));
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
    summary,
    leaders: items,
    errors,
    source: {
      name: '东方财富 push2 实时行情/逐笔聚合',
      detailInterval: '约 3 秒聚合',
      snapshotCount: eastmoney.DETAIL_COUNT,
      quoteScope: '实时涨幅/成交额前列 A 股',
    },
    disclaimer:
      '本页使用东方财富公开行情接口的 3 秒逐笔聚合与盘口方向，按大额成交近似判断抛压/承接，并非交易所逐笔委托或 Level-2 数据；“大单”为代理指标，接口非官方、可能限流或变更。仅用于研究，不构成投资建议。',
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
  const ttl = market.isOpen ? 3500 : 20000;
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
