'use strict';

/**
 * 龙头地位判定：
 * - 第一龙头：市场最高板中情绪分/板块地位最强，且封板
 * - 第二龙头：其余封板股中地位次高（同高度双龙或次高标）
 * - 中军：热门板块内大成交/大市值核心，非第一/第二龙头
 * - 跟涨：其余涨停/炸板股，按情绪分排序
 */

const PRIORITY = { first: 0, second: 1, core: 2, follow: 3 };
const LABEL = { first: '第一龙头', second: '第二龙头', core: '中军', follow: '跟涨' };

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

function boardText(s) {
  if (s.board >= 2) return `${s.board}连板`;
  if (s.limit10 >= 2) return `近10日${s.limit10}板`;
  if (s.broken) return '炸板';
  return '首板';
}

function pub(item) {
  if (!item) return null;
  const { s, score, role, rank, reason } = item;
  return {
    code: s.code,
    name: s.name,
    industry: s.industry,
    board: s.board || 0,
    boardLabel: boardText(s),
    score: Math.round(score * 10) / 10,
    role,
    roleLabel: LABEL[role],
    roleRank: rank,
    roleReason: reason,
  };
}

function assign(ctx, entries) {
  const list = (entries || [])
    .filter((e) => e && e.s && e.ev)
    .map((e) => ({ s: e.s, score: num(e.ev.score), ev: e.ev }));
  if (!list.length) return { map: new Map(), summary: { first: null, second: null, core: [], follow: [] } };

  const sectorOf = (s) => ctx.sectorMap?.get(s.industry) || null;
  const leadScore = (e) => {
    const s = e.s;
    const sec = sectorOf(s);
    const rank = sec?.boardRank?.get(s.code) || null;
    return (
      e.score * 0.6 +
      num(s.board) * 13 +
      Math.min(100, num(sec?.heat)) * 0.16 +
      (rank === 1 ? 7 : 0) +
      (s.oneWord ? 3 : 0)
    );
  };

  const sealed = list.filter((e) => e.s.sealed && !e.s.broken);
  const maxBoard = sealed.reduce((m, e) => Math.max(m, num(e.s.board)), 0);
  let first = null;
  let second = null;

  if (sealed.length) {
    const firstPool = sealed.filter((e) => num(e.s.board) === Math.max(1, maxBoard));
    firstPool.sort((a, b) => leadScore(b) - leadScore(a) || b.score - a.score);
    first = firstPool[0] || null;
    if (first) {
      const rest = sealed.filter((e) => e !== first);
      rest.sort((a, b) => leadScore(b) - leadScore(a) || b.score - a.score);
      second = rest[0] || null;
    }
  }

  const used = new Set([first?.s.code, second?.s.code].filter(Boolean));
  const remaining = list.filter((e) => !used.has(e.s.code));

  // 中军：热门板块内的大成交/大市值核心
  const corePool = [];
  for (const e of remaining) {
    const s = e.s;
    if (s.broken) continue;
    const sec = sectorOf(s);
    const hot = Boolean(sec && (sec.heat >= 60 || sec.limitUpCount >= 2));
    const big = num(s.amountYi) >= 5 || num(s.circMvYi) >= 80;
    if (!hot || !big) continue;
    if (num(s.board) > 3) continue;
    if (e.score < 50) continue;
    const coreScore =
      e.score * 0.5 +
      Math.min(40, num(s.amountYi)) * 1.2 +
      Math.min(300, num(s.circMvYi)) * 0.05 +
      num(sec.heat) * 0.15 +
      (num(s.turnover) >= 10 ? 5 : 0) +
      (num(s.gain20) > 0 ? 5 : 0);
    corePool.push({ ...e, coreScore, hot, sec });
  }
  corePool.sort((a, b) => b.coreScore - a.coreScore);
  let cores = corePool.slice(0, 3);
  if (!cores.length) {
    // 没有明确热门板块大票时，退而取剩余封板股中成交额最大者（需达到一定体量）
    const fallback = remaining
      .filter((e) => !e.s.broken && num(e.s.amountYi) >= 3 && num(e.s.circMvYi) >= 50 && num(e.s.board) <= 3)
      .sort((a, b) => num(b.s.amountYi) - num(a.s.amountYi));
    if (fallback.length) cores = [fallback[0]];
  }

  const coreCodes = new Set(cores.map((e) => e.s.code));
  const followPool = remaining.filter((e) => !coreCodes.has(e.s.code));
  followPool.sort((a, b) => b.score - a.score || num(b.s.board) - num(a.s.board) || leadScore(b) - leadScore(a));

  const map = new Map();
  const put = (e, role, rank, reason) => {
    const rec = { s: e.s, score: e.score, role, rank, reason };
    map.set(e.s.code, {
      role,
      label: LABEL[role],
      rank,
      score: Math.round(e.score * 10) / 10,
      reason,
    });
  };

  if (first) {
    const s = first.s;
    const sec = sectorOf(s);
    put(
      first,
      'first',
      1,
      `${boardText(s)}，市场最高${Math.max(1, maxBoard)}板；情绪分${first.score.toFixed(1)}，${s.industry}${
        sec ? `板块${sec.limitUpCount}家涨停${sec.boardRank?.get(s.code) === 1 ? '居首' : ''}` : ''
      }`,
    );
  }
  if (second) {
    const s = second.s;
    put(
      second,
      'second',
      1,
      `${boardText(s)}，市场次高标/同高度核心；情绪分${second.score.toFixed(1)}${
        s.board === maxBoard ? '（与第一龙头同高度）' : ''
      }`,
    );
  }
  cores.forEach((e, i) => {
    const s = e.s;
    put(
      e,
      'core',
      i + 1,
      `大成交中军：成交额${num(s.amountYi).toFixed(1)}亿，流通市值${Math.round(num(s.circMvYi))}亿，换手${num(s.turnover).toFixed(1)}%${
        e.hot ? '，热门板块' : ''
      }`,
    );
  });
  followPool.forEach((e, i) => {
    const s = e.s;
    put(
      e,
      'follow',
      i + 1,
      `${boardText(s)}，板块跟涨/补涨；情绪分${e.score.toFixed(1)}${s.broken ? '，炸板' : ''}`,
    );
  });

  const coreItems = cores.map((e, i) => ({ s: e.s, score: e.score, role: 'core', rank: i + 1, reason: map.get(e.s.code)?.reason || '' }));
  const followItems = followPool.slice(0, 8).map((e, i) => ({ s: e.s, score: e.score, role: 'follow', rank: i + 1, reason: map.get(e.s.code)?.reason || '' }));

  return {
    map,
    summary: {
      first: pub(first ? { s: first.s, score: first.score, role: 'first', rank: 1, reason: map.get(first.s.code)?.reason } : null),
      second: pub(second ? { s: second.s, score: second.score, role: 'second', rank: 1, reason: map.get(second.s.code)?.reason } : null),
      core: coreItems.map(pub),
      follow: followItems.map(pub),
      total: list.length,
    },
  };
}

module.exports = { PRIORITY, LABEL, assign };
