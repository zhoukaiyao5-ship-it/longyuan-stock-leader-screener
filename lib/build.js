'use strict';

const store = require('./store');
const tu = require('./tushare');
const config = require('./config');

const DATA_VERSION = 2;
const INDEXES = [
  { code: '000001.SH', name: '上证指数' },
  { code: '399001.SZ', name: '深证成指' },
  { code: '399006.SZ', name: '创业板指' },
];

const COLS = [
  'code', 'open', 'high', 'low', 'close', 'pre', 'pct', 'amount', 'vol', 'up',
  'turnover', 'circMv', 'totalMv', 'pe', 'pb', 'netMF', 'mainNet',
];

function beijingToday() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, '');
}

function addDays(dateStr, delta) {
  const y = Number(dateStr.slice(0, 4));
  const m = Number(dateStr.slice(4, 6));
  const d = Number(dateStr.slice(6, 8));
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10).replace(/-/g, '');
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function setProgress(patch) {
  store.setJob(patch);
}

async function optionalCall(name, params, fields) {
  try {
    return await tu.call(name, params, fields);
  } catch (err) {
    console.warn(`[build] 可选接口 ${name} 跳过：${err.message}`);
    return [];
  }
}

async function findLatestTradeDate(openDates) {
  const recent = openDates.slice(-10).reverse();
  for (const date of recent) {
    setProgress({ message: `检查 ${date} 行情数据…` });
    const rows = await tu.call('daily', { trade_date: date }, 'ts_code');
    if (rows.length > 0) return date;
  }
  throw new Error('最近 10 个交易日均无行情数据，请检查 Tushare 权限或网络');
}

function applyLimits(rows, limitRows) {
  if (!limitRows.length) return;
  const map = new Map(limitRows.map((r) => [r.ts_code, r]));
  for (const r of rows) {
    const l = map.get(r[0]);
    if (l) r[9] = num(l.up_limit);
  }
}

function buildRows(dailyRows, limitRows, basicRows, mfRows, existingRows) {
  const limitMap = new Map(limitRows.map((r) => [r.ts_code, r]));
  const basicMap = new Map(basicRows.map((r) => [r.ts_code, r]));
  const mfMap = new Map(mfRows.map((r) => [r.ts_code, r]));
  const oldMap = new Map((existingRows || []).map((r) => [r[0], r]));

  const out = [];
  for (const d of dailyRows) {
    const code = d.ts_code;
    if (!code) continue;
    const lim = limitMap.get(code);
    const base = basicMap.get(code);
    const mf = mfMap.get(code);
    const old = oldMap.get(code);
    let mainNet = null;
    if (mf) {
      mainNet = (num(mf.buy_elg_amount) || 0) + (num(mf.buy_lg_amount) || 0)
        - (num(mf.sell_elg_amount) || 0) - (num(mf.sell_lg_amount) || 0);
    } else if (old) {
      mainNet = old[16];
    }
    out.push([
      code,
      num(d.open),
      num(d.high),
      num(d.low),
      num(d.close),
      num(d.pre_close),
      num(d.pct_chg),
      num(d.amount),
      num(d.vol),
      lim ? num(lim.up_limit) : (old ? old[9] : null),
      old ? old[10] : null,
      old ? old[11] : null,
      old ? old[12] : null,
      old ? old[13] : null,
      old ? old[14] : null,
      mf ? num(mf.net_mf_amount) : (old ? old[15] : null),
      mainNet,
    ]);
    // basicMap 此处只用于确认股票存在；名称等行业信息单独缓存
    if (!base) {
      out[out.length - 1][0] = code;
    }
  }
  return out;
}

async function fetchFullDay(date, rows) {
  const [dbasic, mf] = await Promise.all([
    tu.call('daily_basic', { trade_date: date }, 'ts_code,turnover_rate,turnover_rate_f,circ_mv,total_mv,pe_ttm,pb'),
    tu.call('moneyflow', { trade_date: date }, 'ts_code,buy_lg_amount,sell_lg_amount,buy_elg_amount,sell_elg_amount,net_mf_amount'),
  ]);
  const dbMap = new Map(dbasic.map((r) => [r.ts_code, r]));
  const mfMap = new Map(mf.map((r) => [r.ts_code, r]));
  for (const r of rows) {
    const code = r[0];
    const db = dbMap.get(code);
    if (db) {
      r[10] = num(db.turnover_rate);
      r[11] = num(db.circ_mv);
      r[12] = num(db.total_mv);
      r[13] = num(db.pe_ttm);
      r[14] = num(db.pb);
    }
    const m = mfMap.get(code);
    if (m) {
      r[15] = num(m.net_mf_amount);
      r[16] = (num(m.buy_elg_amount) || 0) + (num(m.buy_lg_amount) || 0)
        - (num(m.sell_elg_amount) || 0) - (num(m.sell_lg_amount) || 0);
    }
  }
}

function mapTopList(rows) {
  return rows.map((r) => ({
    code: r.ts_code,
    name: r.name,
    pct: num(r.pct_change),
    turnover: num(r.turnover_rate),
    amount: num(r.amount),
    buy: num(r.l_buy),
    sell: num(r.l_sell),
    net: num(r.net_amount),
    netRate: num(r.net_rate),
    reason: r.reason || '',
  }));
}

function mapTopInst(rows) {
  const map = new Map();
  for (const r of rows) {
    const code = r.ts_code;
    const exalter = String(r.exalter || '').trim();
    if (!code || !exalter) continue;
    const side = String(r.side);
    const buy = num(r.buy) || 0;
    const sell = num(r.sell) || 0;
    const net = num(r.net_buy) || 0;
    const key = `${code}|${exalter}|${side}|${buy}|${sell}|${net}`;
    let rec = map.get(key);
    if (!rec) {
      rec = {
        code,
        exalter,
        side,
        buy,
        sell,
        net,
        buyRate: num(r.buy_rate),
        sellRate: num(r.sell_rate),
        reasons: new Set(),
      };
      map.set(key, rec);
    }
    if (r.reason) rec.reasons.add(r.reason);
  }
  return [...map.values()].map((r) => ({ ...r, reasons: [...r.reasons] }));
}

async function runBuild(reason = 'manual') {
  if (store.state.job.running) return store.state.job;
  const startedAt = new Date().toISOString();
  setProgress({
    running: true,
    phase: '准备',
    message: '读取交易日历…',
    done: 0,
    total: 0,
    error: null,
    startedAt,
    finishedAt: null,
  });

  try {
    const today = beijingToday();
    const start = addDays(today, -220);
    const cal = await tu.call(
      'trade_cal',
      { exchange: 'SSE', start_date: start, end_date: today },
      'cal_date,is_open',
    );
    const openDates = cal
      .filter((r) => Number(r.is_open) === 1)
      .map((r) => r.cal_date)
      .sort();
    if (!openDates.length) throw new Error('无法获取交易日历');

    setProgress({ phase: '行情日期', message: '定位最新交易日…' });
    const latest = await findLatestTradeDate(openDates);

    const cacheDays = Math.max(20, Math.min(Number(config.cacheDays) || 60, 120));
    const fullDays = Math.max(5, Math.min(Number(config.fullDays) || 30, cacheDays));
    const topListDays = Math.max(3, Math.min(Number(config.topListDays) || 10, fullDays));

    const allBefore = openDates.filter((d) => d <= latest);
    const dates = allBefore.slice(-cacheDays);
    if (dates.length < 20) throw new Error('可用交易日不足，无法构建分析数据');

    setProgress({ phase: '股票列表', message: '获取 A 股基础信息…', total: dates.length });
    const basic = await tu.call(
      'stock_basic',
      { list_status: 'L' },
      'ts_code,symbol,name,area,industry,market,list_date',
    );
    const basicRows = basic.map((r) => ({
      code: r.ts_code,
      symbol: r.symbol,
      name: r.name,
      area: r.area,
      industry: r.industry || '其他',
      market: r.market || '',
      listDate: r.list_date || '',
    }));
    if (!basicRows.length) throw new Error('股票列表为空，请检查 Tushare 权限');
    store.saveBasic(basicRows);
    const basicForRows = basicRows.map((r) => ({ ts_code: r.code }));

    // 只保留本次需要的缓存天数，避免内存持续增长
    for (const key of [...store.state.days.keys()]) {
      if (!dates.includes(key)) store.state.days.delete(key);
    }

    let done = 0;
    for (let i = 0; i < dates.length; i += 1) {
      const date = dates[i];
      const inFull = i >= dates.length - fullDays;
      const inTop = i >= dates.length - topListDays;
      const isLatest = date === latest;
      const existing = store.state.days.get(date);
      const rebuild = !existing || existing.v !== DATA_VERSION;
      const fetchDaily = rebuild || isLatest;
      const fetchFull = inFull && (rebuild || !existing.full || isLatest);
      const needLimits = inFull || isLatest;
      const fetchLimits = needLimits && (rebuild || isLatest || !existing?.exactUp);
      const recent3 = i >= dates.length - 3;

      setProgress({
        phase: '拉取行情',
        message: `${date} 日线${fetchLimits ? ' / 涨跌停价' : ''}${fetchFull ? ' / 换手 / 资金流' : ''}…`,
        done,
        total: dates.length,
      });

      let rows = existing?.rows || [];
      let tl = existing?.tl;
      let limitRows = [];
      if (fetchLimits) {
        limitRows = await tu.call('stk_limit', { trade_date: date }, 'ts_code,up_limit,down_limit');
      }
      if (fetchDaily) {
        const dailyRows = await tu.call(
          'daily',
          { trade_date: date },
          'ts_code,open,high,low,close,pre_close,pct_chg,amount,vol',
        );
        rows = buildRows(dailyRows, limitRows, basicForRows, [], rows);
      } else if (fetchLimits) {
        applyLimits(rows, limitRows);
      }
      if (fetchFull) {
        await fetchFullDay(date, rows);
      }
      const fetchTL =
        inTop &&
        (rebuild || isLatest || !existing || existing.tl === undefined || (recent3 && (!existing.tl || existing.tl.length === 0)));
      if (fetchTL) {
        const tlRows = await optionalCall(
          'top_list',
          { trade_date: date },
          'ts_code,name,close,pct_change,turnover_rate,amount,l_buy,l_sell,net_amount,net_rate,reason',
        );
        tl = mapTopList(tlRows);
      }

      let ti = existing?.ti;
      const fetchTI =
        inTop &&
        (rebuild || isLatest || !existing?.tiLoaded || (recent3 && (!existing.ti || existing.ti.length === 0)));
      if (fetchTI) {
        const tiRows = await optionalCall(
          'top_inst',
          { trade_date: date },
          'ts_code,exalter,buy,buy_rate,sell,sell_rate,net_buy,side,reason',
        );
        ti = mapTopInst(tiRows);
      }

      const fullNow = fetchFull ? true : Boolean(existing?.full);
      const exactUpNow = needLimits ? true : Boolean(existing?.exactUp);
      const tiLoadedNow = inTop ? true : Boolean(existing?.tiLoaded);
      if (fetchDaily || fetchFull || fetchTL || fetchTI || fetchLimits) {
        store.saveDay({
          d: date,
          v: DATA_VERSION,
          full: fullNow,
          exactUp: exactUpNow,
          tiLoaded: tiLoadedNow,
          cols: COLS,
          rows,
          tl: tl || [],
          ti: ti || [],
        });
      }
      done += 1;
      setProgress({
        done,
        total: dates.length,
        message: `${date} 完成（${rows.length} 只）`,
        phase: '拉取行情',
      });
    }

    setProgress({ phase: '指数', message: '获取大盘指数…' });
    const indices = [];
    for (const idx of INDEXES) {
      const rows = await optionalCall(
        'index_daily',
        { ts_code: idx.code, start_date: dates[0], end_date: latest },
        'ts_code,trade_date,close,pct_chg',
      );
      for (const r of rows) {
        indices.push({ code: idx.code, name: idx.name, date: r.trade_date, close: num(r.close), pct: num(r.pct_chg) });
      }
    }
    indices.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    store.saveIndices(indices);

    const meta = {
      version: DATA_VERSION,
      latestDate: latest,
      dates,
      fullDays,
      topListDays,
      builtAt: new Date().toISOString(),
      stockCount: basicRows.length,
      reason,
      sentimentSample: null,
    };
    store.saveMeta(meta);

    setProgress({
      running: false,
      phase: '完成',
      message: `数据就绪：${dates[0]} ~ ${latest}，共 ${dates.length} 个交易日`,
      done: dates.length,
      total: dates.length,
      finishedAt: new Date().toISOString(),
    });
    store.state.ready = true;
    return store.state.job;
  } catch (err) {
    console.error('[build] 构建失败', err);
    setProgress({
      running: false,
      phase: '失败',
      error: err.message,
      message: `构建失败：${err.message}`,
      finishedAt: new Date().toISOString(),
    });
    return store.state.job;
  }
}

let activePromise = null;
function startBuild(reason = 'manual') {
  if (store.state.job.running) return Promise.resolve(store.state.job);
  activePromise = runBuild(reason).finally(() => {
    activePromise = null;
  });
  return activePromise;
}

module.exports = { startBuild, runBuild, addDays, beijingToday, INDEXES };
