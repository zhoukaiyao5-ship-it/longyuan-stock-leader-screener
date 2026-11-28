'use strict';

const clamp = (v, min = 0, max = 100) => Math.min(max, Math.max(min, v));
const round = (v, n = 1) => {
  if (!Number.isFinite(v)) return null;
  const p = 10 ** n;
  return Math.round(v * p) / p;
};

function timeSec(t) {
  const m = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(String(t || ''));
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

function inRegularSession(t) {
  const s = timeSec(t);
  if (s == null) return false;
  return (s >= 9 * 3600 + 30 * 60 && s <= 11 * 3600 + 30 * 60) || (s >= 13 * 3600 && s <= 15 * 3600);
}

function secondsBetween(a, b) {
  const sa = timeSec(a);
  const sb = timeSec(b);
  if (sa == null || sb == null) return 9999;
  return Math.abs(sa - sb);
}

function quantile(sorted, q) {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  return sorted[base + 1] !== undefined
    ? sorted[base] + rest * (sorted[base + 1] - sorted[base])
    : sorted[base];
}

function analyze(ticks, quote, market = {}) {
  const all = (ticks || [])
    .filter((t) => t && inRegularSession(t.time))
    .sort((a, b) => (timeSec(a.time) || 0) - (timeSec(b.time) || 0));
  const recent = all.slice(-400);
  const amounts = recent.map((t) => t.amount).filter((x) => x > 0 && Number.isFinite(x));
  const p80 = quantile([...amounts].sort((a, b) => a - b), 0.8);
  const largeThreshold = Math.max(500000, Math.min(3000000, p80 || 0));
  const isLarge = (t) =>
    t.amount >= largeThreshold ||
    (t.orderCount <= 3 && t.amount >= 250000) ||
    t.amount / Math.max(t.orderCount, 1) >= 150000;

  const largeTicks = recent.filter(isLarge);
  const largeSells = largeTicks.filter((t) => t.direction === 'sell');
  const largeBuys = largeTicks.filter((t) => t.direction === 'buy');
  const largeSellAmount = largeSells.reduce((a, t) => a + t.amount, 0);
  const largeBuyAmount = largeBuys.reduce((a, t) => a + t.amount, 0);

  const waves = [];
  let i = 0;
  while (i < recent.length) {
    const start = recent[i];
    if (start.direction !== 'sell' || !isLarge(start)) {
      i += 1;
      continue;
    }
    let j = i;
    let sellAmount = start.amount;
    let count = 1;
    while (
      j + 1 < recent.length &&
      recent[j + 1].direction === 'sell' &&
      isLarge(recent[j + 1]) &&
      secondsBetween(recent[j].time, recent[j + 1].time) <= 45
    ) {
      j += 1;
      sellAmount += recent[j].amount;
      count += 1;
    }
    const startPrice = start.price;
    let lowPrice = startPrice;
    let buyAmount = 0;
    let lastBuy = null;
    let k = j + 1;
    while (k < recent.length && secondsBetween(recent[j].time, recent[k].time) <= 60) {
      lowPrice = Math.min(lowPrice, recent[k].price);
      if (recent[k].direction === 'buy' && isLarge(recent[k])) {
        buyAmount += recent[k].amount;
        lastBuy = recent[k];
      }
      k += 1;
    }
    const qualifies = (count >= 2 && sellAmount >= 2000000) || sellAmount >= 5000000;
    if (qualifies) {
      const lastPrice = lastBuy ? lastBuy.price : quote.price;
      const drop = startPrice - lowPrice;
      const recovery = drop > 0 ? (lastPrice - lowPrice) / drop : buyAmount > 0 ? 1 : 0;
      const buyNeeded = Math.max(800000, sellAmount * 0.4);
      const absorbed =
        buyAmount >= buyNeeded &&
        (recovery >= 0.3 || lastPrice >= startPrice * 0.998 || quote.price >= startPrice * 0.996);
      waves.push({
        startTime: start.time,
        endTime: recent[j].time,
        sellWan: sellAmount / 1e4,
        buyWan: buyAmount / 1e4,
        startPrice,
        lowPrice,
        lastBuyTime: lastBuy?.time || null,
        recovery: clamp(recovery * 100, -100, 200),
        absorbed,
      });
    }
    // 把一次抛压及其承接观察窗口视为一个完整周期，避免同一段抛压被拆成几十个“波次”。
    i = Math.max(j + 1, k);
  }

  const absorbedWaves = waves.filter((w) => w.absorbed).length;
  const absorptionRate = waves.length ? absorbedWaves / waves.length : 0;
  const totalVol = recent.reduce((a, t) => a + t.volumeLots * 100, 0);
  const totalAmount = recent.reduce((a, t) => a + t.amount, 0);
  const vwap = totalVol > 0 ? totalAmount / totalVol : null;
  const lastPrice = recent.length ? recent[recent.length - 1].price : quote.price;
  const lastTickTime = recent.length ? recent[recent.length - 1].time : null;
  const buyAmount = recent.filter((t) => t.direction === 'buy').reduce((a, t) => a + t.amount, 0);
  const sellAmount = recent.filter((t) => t.direction === 'sell').reduce((a, t) => a + t.amount, 0);
  const netLarge = largeBuyAmount - largeSellAmount;
  const avgRecovery = waves.length
    ? waves.reduce((a, w) => a + (w.absorbed ? Math.max(w.recovery, 0) : 0), 0) / waves.length
    : 0;

  let score = 0;
  if (waves.length) {
    score += absorptionRate * 100 * 0.32;
    score += Math.min(1, largeSellAmount > 0 ? largeBuyAmount / largeSellAmount : 0) * 20;
    score += netLarge > 0 ? 10 : 0;
    score += Math.min(1, Math.max(0, avgRecovery / 80)) * 15;
    score += vwap != null && lastPrice >= vwap ? 10 : 0;
    score += waves.length >= 3 ? 8 : waves.length >= 2 ? 5 : 0;
    score += Math.min(5, Math.max(0, (quote.amountYi || 0) / 3));
  }
  score = clamp(score);

  const limitPct = /^(300|301|688|689)/.test(quote.code || '') ? 19.5 : 9.5;
  const strongSeal =
    quote.pct != null &&
    quote.pct >= limitPct &&
    quote.high != null &&
    quote.price >= quote.high * 0.995 &&
    waves.length === 0;
  let status = '观察';
  if (recent.length < 20) status = '数据不足';
  else if (strongSeal) status = '强势封板';
  else if (
    waves.length >= 2 &&
    absorptionRate >= 0.5 &&
    netLarge > 0 &&
    largeBuyAmount >= largeSellAmount * 0.7
  ) {
    status = '强承接';
  } else if (absorbedWaves >= 1 && absorptionRate >= 0.3) status = '承接中';
  else if (waves.length >= 2 && absorptionRate < 0.3 && vwap != null && lastPrice < vwap) status = '抛压失控';
  if (waves.length === 0 && recent.length >= 20) score = strongSeal ? 30 : Math.min(score, 20);

  const fmtYuan = (v) => {
    const n = Math.abs(Number(v) || 0);
    return n >= 100000000 ? `${(n / 100000000).toFixed(2)}亿` : `${Math.round(n / 10000)}万`;
  };
  const reasons = [];
  if (waves.length) {
    reasons.push(`${waves.length}波大额抛压，${absorbedWaves}波被承接`);
    if (largeSellAmount > 0) reasons.push(`抛压 ${fmtYuan(largeSellAmount)} / 承接 ${fmtYuan(largeBuyAmount)}`);
    if (netLarge > 0) reasons.push(`大额净承接 +${fmtYuan(netLarge)}`);
    else reasons.push(`大额净流出 ${fmtYuan(netLarge)}`);
  } else {
    reasons.push('近期无连续大额抛压');
  }
  if (vwap != null) reasons.push(lastPrice >= vwap ? '现价站上逐笔均价' : '现价低于逐笔均价');

  const recentLarge = largeTicks
    .slice(-16)
    .reverse()
    .map((t) => ({
      time: t.time,
      price: t.price,
      amountWan: round(t.amount / 1e4, 1),
      direction: t.direction,
      orderCount: t.orderCount,
      perOrderWan: round(t.amount / Math.max(t.orderCount, 1) / 1e4, 2),
    }));

  return {
    status,
    score: round(score, 1),
    waves,
    waveCount: waves.length,
    absorbedWaves,
    absorptionRate: round(absorptionRate * 100, 1),
    largeSellWan: round(largeSellAmount / 1e4, 0),
    largeBuyWan: round(largeBuyAmount / 1e4, 0),
    netLargeWan: round(netLarge / 1e4, 0),
    largeSellCount: largeSells.length,
    largeBuyCount: largeBuys.length,
    totalBuyWan: round(buyAmount / 1e4, 0),
    totalSellWan: round(sellAmount / 1e4, 0),
    vwap: vwap != null ? round(vwap, 2) : null,
    lastPrice,
    lastTickTime,
    tickCount: recent.length,
    windowStart: recent.length ? recent[0].time : null,
    windowEnd: lastTickTime,
    largeThresholdWan: round(largeThreshold / 1e4, 0),
    reasons: reasons.slice(0, 4),
    recentLarge,
    spark: recent.slice(-120).map((t) => ({
      time: t.time,
      price: t.price,
      amountWan: round(t.amount / 1e4, 0),
      direction: t.direction,
    })),
    market,
  };
}

module.exports = { analyze, inRegularSession, timeSec };
