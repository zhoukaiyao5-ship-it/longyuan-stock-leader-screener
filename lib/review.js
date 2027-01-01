'use strict';

/**
 * 股票审视：输入代码 → 六模型打分 + 10 日走势倾向 / 推演 K 线
 */

const store = require('./store');
const screener = require('./screener');
const forecast = require('./forecast');

function inferSuffix(six) {
  if (/^(4|8|92)/.test(six)) return 'BJ';
  if (/^6/.test(six)) return 'SH';
  return 'SZ';
}

function normalizeCode(input) {
  const raw = String(input || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
  if (!raw) return null;
  const m = /(?:^|\.)(\d{6})(?:\.(SH|SZ|BJ))?$/.exec(raw) || /^(\d{6})$/.exec(raw) || /^(?:SH|SZ|BJ)(\d{6})$/.exec(raw);
  const six = m ? (m[1] || '').slice(0, 6) : (/\d{6}/.exec(raw) || [])[0];
  if (!six || !/^\d{6}$/.test(six)) return null;
  const candidates = [];
  const explicit = /\.(SH|SZ|BJ)$/.exec(raw)?.[1];
  if (explicit) candidates.push(`${six}.${explicit}`);
  candidates.push(`${six}.${inferSuffix(six)}`, `${six}.SZ`, `${six}.SH`, `${six}.BJ`);
  for (const code of [...new Set(candidates)]) {
    if (store.state.basicMap.has(code)) return code;
  }
  return null;
}

function getReview(inputCode, date) {
  const code = normalizeCode(inputCode);
  if (!code) {
    const err = new Error('请输入有效的 6 位 A 股代码，例如 002657 或 600519');
    err.status = 400;
    throw err;
  }
  const basic = store.state.basicMap.get(code);
  const targetDate = date || store.state.meta?.latestDate;
  const detail = screener.getStockDetail(code, targetDate, 'emotion', null, 'total');
  if (!detail) {
    const err = new Error(`${code} 在 ${targetDate || '所选日期'} 暂无行情数据`);
    err.status = 404;
    throw err;
  }

  const scores = [
    { key: 'emotion', label: '情绪龙头', score: detail.emotionScore, grade: detail.emotionGrade },
    { key: 'trend', label: '趋势龙头', score: detail.trendScore, grade: detail.trendGrade },
    { key: 'yin', label: '阴线吸筹', score: detail.yinScore, grade: detail.yinGrade },
    { key: 'w2s', label: '弱转强', score: detail.w2sScore, grade: detail.w2sGrade },
    { key: 'pattern', label: '启动形态', score: detail.patternScore, grade: detail.patternGrade },
    { key: 'pullback', label: '人气回踩', score: detail.pullbackScore, grade: detail.pullbackGrade },
  ];
  const best = [...scores].sort((a, b) => b.score - a.score)[0];

  return {
    ok: true,
    code: detail.code,
    date: detail.date,
    name: detail.name || basic?.name || code,
    industry: detail.industry,
    market: detail.market,
    close: detail.close,
    pct: detail.pct,
    turnover: detail.turnover,
    amountYi: detail.amountYi,
    circMvYi: detail.stats?.circMvYi ?? null,
    flags: detail.flags || [],
    theme: { hot: detail.themeHot, label: detail.themeLabel, heat: detail.themeHeat },
    sector: detail.sector,
    kline: detail.kline || [],
    scores,
    bestModel: { key: best.key, label: best.label, score: best.score, grade: best.grade },
    forecast: detail.forecast || forecast.buildForecast(detail),
  };
}

module.exports = { normalizeCode, getReview };
