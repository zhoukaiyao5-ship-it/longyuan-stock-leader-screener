'use strict';

/**
 * 盘中热点雷达：
 * - 东方财富 7x24 快讯（带关联个股/板块代码）
 * - 涨停池 / 强势股池 / 炸板池
 * - 行业/概念板块涨幅与领涨股
 * 将快讯、涨停池与板块信息合并为「题材 → 热股」映射。
 */

const store = require('./store');
const minuteMonitor = require('./minute_monitor');

const NEWS_URL = 'https://np-listapi.eastmoney.com/comm/web/getFastNewsList';
const POOL_BASE = 'https://push2ex.eastmoney.com';
const PUSH_BASE = 'https://push2.eastmoney.com';
const PUSH_HOSTS = ['https://push2.eastmoney.com', 'https://push2delay.eastmoney.com', 'https://push2his.eastmoney.com'];
const UT = '7eea3edcaed734bea9cbfc24409ed989';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const REFERER = 'https://quote.eastmoney.com/';

const NEWS_KEEP = 300;
const NEWS_OUTPUT = 90;
const THEME_LIMIT = 20;

const EXCLUDE_BOARD =
  /昨日|涨停|连板|打板|百元股|低价股|微盘|大盘股|中盘股|小盘股|高换手|次新|新股|ST股|ST板块|退市|破净|高股息|送转|融资融券|沪股通|深股通|机构重仓|基金重仓|社保重仓|QFII|券商重仓|预盈|预亏|预增|预减|业绩|AH股|B股|转债|东方财富热股|历史新高|IPO受益|大基金持股|证金|汇金|央企|国资|股权转让|参股|MSCI|富时|标普|深成500|中证|上证|创业板综|专精特新|科创板|注册制|同花顺|东方财富/;

const STATUS_PRIORITY = { 涨停: 6, 炸板: 5, 龙头: 4, 强势: 3, 新闻: 2, 其他: 1 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isAShareCode6 = (code) => /^(0|3|6|4|8)\d{5}$/.test(String(code)) || /^92\d{4}$/.test(String(code));
const round = (v, n = 2) => {
  const num = Number(v);
  if (!Number.isFinite(num)) return null;
  const p = 10 ** n;
  return Math.round(num * p) / p;
};
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

let newsCache = [];
let boardCache = { ts: 0, map: new Map(), list: [] };
let boardFailAt = 0;
let quoteCache = { ts: 0, key: '', map: new Map() };
let snapshot = { ts: 0, data: null };
let inflight = null;
let newsInflight = null;
let directoryCache = { ts: 0, map: new Map() };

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

async function fetchJson(url, timeout = 10000) {
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const target = url.includes(PUSH_BASE) ? url.replace(PUSH_BASE, PUSH_HOSTS[attempt]) : url;
    try {
      const res = await fetch(target, {
        headers: {
          'User-Agent': UA,
          Referer: REFERER,
          Accept: 'application/json,text/plain,*/*',
          Connection: 'close',
        },
        signal: AbortSignal.timeout(timeout),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (json.rc !== undefined && json.rc !== 0) throw new Error(`rc=${json.rc}`);
      return json;
    } catch (err) {
      lastErr = err;
      if (attempt < 2) await sleep(500 + attempt * 600);
    }
  }
  throw lastErr;
}

/* ---------------- 股票目录 ---------------- */

function getDirectory() {
  if (directoryCache.map.size && Date.now() - directoryCache.ts < 60000) return directoryCache.map;
  directoryCache = { ts: Date.now(), map: buildDirectory() };
  return directoryCache.map;
}

function buildDirectory() {
  const map = new Map();
  for (const b of store.state.basic || []) {
    const code6 = String(b.symbol || b.code || '').slice(0, 6);
    if (!/^\d{6}$/.test(code6)) continue;
    map.set(code6, {
      code: b.code,
      code6,
      name: b.name,
      industry: b.industry || '',
      market: b.market || '',
    });
  }
  return map;
}

function tsCodeFor(code6, directory) {
  const known = directory.get(code6);
  if (known?.code) return known.code;
  if (/^6/.test(code6)) return `${code6}.SH`;
  if (/^(4|8|92)/.test(code6)) return `${code6}.BJ`;
  return `${code6}.SZ`;
}

/* ---------------- 公告板/快讯/行情 ---------------- */

function fetchNews() {
  if (newsInflight) return newsInflight;
  newsInflight = doFetchNews().finally(() => {
    newsInflight = null;
  });
  return newsInflight;
}

async function doFetchNews() {
  const url =
    `${NEWS_URL}?client=web&biz=web_724&fastColumn=102&sortEnd=&pageSize=100&req_trace=${Date.now()}`;
  const json = await fetchJson(url);
  const list = Array.isArray(json.data?.fastNewsList) ? json.data.fastNewsList : [];
  const seen = new Set(newsCache.map((x) => x.code));
  const merged = [...newsCache];
  for (const item of list) {
    if (!item?.code || seen.has(item.code)) continue;
    seen.add(item.code);
    merged.push({
      code: String(item.code),
      time: item.showTime || '',
      title: item.title || '',
      summary: item.summary || '',
      titleColor: Number(item.titleColor) || 0,
      stockList: Array.isArray(item.stockList) ? item.stockList : [],
    });
  }
  merged.sort((a, b) => (a.time < b.time ? 1 : a.time > b.time ? -1 : 0));
  newsCache = merged.slice(0, NEWS_KEEP);
  return newsCache;
}

async function fetchBoardPages(fs, maxPages) {
  const fields = 'f3,f12,f14,f104,f105,f128,f136,f140';
  const urlFor = (pn) =>
    `${PUSH_BASE}/api/qt/clist/get?pn=${pn}&pz=100&po=1&np=1&fltt=2&invt=2&fid=f3&fs=${encodeURIComponent(
      fs,
    )}&fields=${fields}`;
  const out = [];
  const first = await fetchJson(urlFor(1));
  const rows = (json) => (Array.isArray(json.data?.diff) ? json.data.diff : []);
  out.push(...rows(first));
  const total = num(first.data?.total) || out.length;
  const pages = Math.min(maxPages || 1, Math.ceil(total / 100));
  for (let pn = 2; pn <= pages; pn += 1) {
    await sleep(120);
    try {
      const next = await fetchJson(urlFor(pn));
      out.push(...rows(next));
    } catch {
      /* 单页失败不阻塞其余页 */
    }
  }
  return out;
}

async function fetchBoardLists() {
  if (boardCache.map.size && Date.now() - boardCache.ts < 10 * 60 * 1000) return boardCache;
  if (!boardCache.map.size && Date.now() - boardFailAt < 60000) return boardCache;
  const results = await Promise.allSettled([
    fetchBoardPages('m:90+t:2+f:!50', 1),
    fetchBoardPages('m:90+t:3+f:!50', 1),
  ]);
  const map = new Map();
  const list = [];
  for (const r of results) {
    if (r.status !== 'fulfilled') continue;
    for (const row of r.value) {
      const code = String(row.f12 || '');
      const name = String(row.f14 || '');
      if (!/^BK\d+$/.test(code) || !name) continue;
      const board = {
        code,
        name,
        pct: round(num(row.f3)),
        up: num(row.f104) ?? 0,
        down: num(row.f105) ?? 0,
        leaderName: String(row.f128 || ''),
        leaderCode: String(row.f140 || ''),
        leaderPct: round(num(row.f136)),
        heat: round((num(row.f3) || 0) * 0.7 + Math.max(0, (num(row.f104) || 0) - (num(row.f105) || 0)) * 0.02),
      };
      if (!map.has(code)) list.push(board);
      map.set(code, board);
    }
  }
  if (map.size) {
    boardCache = { ts: Date.now(), map, list };
    boardFailAt = 0;
  } else {
    boardFailAt = Date.now();
  }
  return boardCache;
}

async function fetchBoardQuotes(codes) {
  const need = [...new Set(codes)].filter((c) => /^BK\d+$/.test(c) && !boardCache.map.has(c));
  if (!need.length) return new Map();
  const fields = 'f3,f12,f14,f104,f105,f128,f136,f140';
  const map = new Map();
  for (let i = 0; i < need.length; i += 40) {
    const chunk = need.slice(i, i + 40);
    const secids = chunk.map((c) => `90.${c}`).join(',');
    try {
      const json = await fetchJson(
        `${PUSH_BASE}/api/qt/ulist.np/get?fltt=2&invt=2&secids=${encodeURIComponent(secids)}&fields=${fields}`,
      );
      const rows = Array.isArray(json.data?.diff) ? json.data.diff : [];
      for (const row of rows) {
        const code = String(row.f12 || '');
        const name = String(row.f14 || '');
        if (!/^BK\d+$/.test(code) || !name) continue;
        map.set(code, {
          code,
          name,
          pct: round(num(row.f3)),
          up: num(row.f104) ?? 0,
          down: num(row.f105) ?? 0,
          leaderName: String(row.f128 || ''),
          leaderCode: String(row.f140 || ''),
          leaderPct: round(num(row.f136)),
          heat: round((num(row.f3) || 0) * 0.7 + Math.max(0, (num(row.f104) || 0) - (num(row.f105) || 0)) * 0.02),
        });
      }
    } catch {
      /* skip chunk */
    }
  }
  for (const [k, v] of map) {
    boardCache.map.set(k, v);
    if (!boardCache.list.some((b) => b.code === k)) boardCache.list.push(v);
  }
  return map;
}

async function fetchPool(kind, date) {
  const map = {
    zt: `getTopicZTPool?dpt=wz.ztzt&Pageindex=0&pagesize=200&sort=fbt:asc&date=${date}`,
    qs: `getTopicQSPool?dpt=wz.ztzt&Pageindex=0&pagesize=200&sort=zdp:desc&date=${date}`,
    zb: `getTopicZBPool?dpt=wz.ztzt&Pageindex=0&pagesize=200&sort=fbt:asc&date=${date}`,
  };
  const json = await fetchJson(`${POOL_BASE}/${map[kind]}&ut=${UT}`);
  const d = json.data || {};
  return { pool: Array.isArray(d.pool) ? d.pool : [], qdate: String(d.qdate || ''), tc: num(d.tc) || 0 };
}

async function fetchQuotes(codes, directory) {
  const list = [...new Set(codes)].filter((c) => isAShareCode6(c));
  if (!list.length) return new Map();
  const key = list.slice().sort().join(',');
  if (quoteCache.key === key && Date.now() - quoteCache.ts < 12000) return quoteCache.map;
  const fields = 'f2,f3,f6,f8,f12,f14,f20';
  const map = new Map();
  for (let i = 0; i < list.length; i += 40) {
    const chunk = list.slice(i, i + 40);
    const secids = chunk.map((c) => `${/^(6|9)/.test(c) && !/^92/.test(c) ? 1 : 0}.${c}`).join(',');
    try {
      const json = await fetchJson(
        `${PUSH_BASE}/api/qt/ulist.np/get?fltt=2&invt=2&secids=${encodeURIComponent(secids)}&fields=${fields}`,
      );
      const rows = Array.isArray(json.data?.diff) ? json.data.diff : [];
      for (const row of rows) {
        const code6 = String(row.f12 || '');
        if (!/^\d{6}$/.test(code6)) continue;
        map.set(code6, {
          code6,
          code: tsCodeFor(code6, directory),
          name: String(row.f14 || ''),
          price: round(num(row.f2)),
          pct: round(num(row.f3)),
          amountYi: num(row.f6) != null ? round(num(row.f6) / 1e8) : null,
          turnover: round(num(row.f8)),
          totalMvYi: num(row.f20) != null ? round(num(row.f20) / 1e8, 1) : null,
        });
      }
    } catch {
      /* skip chunk */
    }
  }
  quoteCache = { ts: Date.now(), key, map };
  return map;
}

/* ---------------- 解析 ---------------- */

function parseRefs(stockList) {
  const stocks = [];
  const boards = [];
  const seenS = new Set();
  const seenB = new Set();
  for (const raw of stockList || []) {
    const m = /^(\d+)\.([A-Za-z0-9]+)$/.exec(String(raw || ''));
    if (!m) continue;
    const market = m[1];
    const code = m[2];
    if (market === '90' && /^BK\d+$/.test(code)) {
      if (!seenB.has(code)) {
        seenB.add(code);
        boards.push(code);
      }
      continue;
    }
    if ((market === '0' || market === '1') && isAShareCode6(code) && !seenS.has(code)) {
      seenS.add(code);
      stocks.push(code);
    }
  }
  return { stocks, boards };
}

function parseTime(t) {
  const v = Number(t);
  if (!Number.isFinite(v)) return '';
  const s = String(Math.round(v)).padStart(6, '0');
  return `${s.slice(0, 2)}:${s.slice(2, 4)}:${s.slice(4, 6)}`;
}

function poolStock(row, kind, directory) {
  const code6 = String(row.c || '');
  if (!isAShareCode6(code6)) return null;
  const known = directory.get(code6);
  const hybk = String(row.hybk || '').trim();
  const zttj = row.zttj || {};
  const con = num(row.lbc) || 0;
  let boardLabel = con ? `${con}连板` : '';
  if (zttj.days && zttj.ct && zttj.days > zttj.ct) boardLabel = `${zttj.days}天${zttj.ct}板`;
  if (kind === 'zb') boardLabel = `炸板${num(row.zbc) ? ` · ${row.zbc}次` : ''}`;
  if (kind === 'qs' && !boardLabel) boardLabel = num(row.nh) ? '强势 · 新高' : '强势';
  const status = kind === 'zt' ? '涨停' : kind === 'zb' ? '炸板' : '强势';
  return {
    code: tsCodeFor(code6, directory),
    code6,
    name: row.n || known?.name || code6,
    industry: known?.industry || '',
    hybk,
    status,
    board: kind === 'zt' ? con : 0,
    boardLabel,
    pct: round(num(row.zdp)),
    price: num(row.p) != null ? round(num(row.p) / 1000) : null,
    amountYi: num(row.amount) != null ? round(num(row.amount) / 1e8) : null,
    turnover: round(num(row.hs)),
    fundYi: num(row.fund) != null ? round(num(row.fund) / 1e8) : null,
    firstTime: parseTime(row.fbt),
    lastTime: parseTime(row.lbt),
    openTimes: num(row.zbc) || 0,
    amplitude: round(num(row.zf)),
    source: kind === 'zt' ? '涨停池' : kind === 'zb' ? '炸板池' : '强势股池',
  };
}

function normName(name) {
  return String(name || '')
    .replace(/(Ⅱ|Ⅲ|Ⅱ|Ⅲ|Ⅱ|Ⅲ)$/g, '')
    .replace(/\s+/g, '')
    .trim();
}

function findBoardByName(name, boards, preferConcept = false) {
  const target = normName(name);
  if (!target) return null;
  const matches = [];
  for (const b of boards) {
    const n = normName(b.name);
    if (!n) continue;
    let overlap = 0;
    if (n === target) overlap = 1000 + target.length;
    else if (n.startsWith(target) || target.startsWith(n)) overlap = Math.min(n.length, target.length);
    if (!overlap) continue;
    // 避免把「汽车零部」匹配到只有两个字的宽泛板块
    if (n !== target && overlap < 3) continue;
    matches.push({ b, overlap });
  }
  if (!matches.length) return null;
  matches.sort((a, b) => {
    if (a.overlap !== b.overlap) return b.overlap - a.overlap;
    if (preferConcept) return 0;
    const ai = /行业|制造|设备|服务|材料|零部件|贸易|加工|电力|物流|电池|造纸|软件|通信|汽车|小金属|家居|多元金融|环境|电网|专用|食品|炼化|玻璃|IT服务/.test(
      a.b.name,
    )
      ? 0
      : 1;
    const bi = /行业|制造|设备|服务|材料|零部件|贸易|加工|电力|物流|电池|造纸|软件|通信|汽车|小金属|家居|多元金融|环境|电网|专用|食品|炼化|玻璃|IT服务/.test(
      b.b.name,
    )
      ? 0
      : 1;
    return ai - bi;
  });
  return matches[0].b;
}

function isImportant(item) {
  if (item.titleColor > 0) return true;
  return /涨停|跌停|大涨|大跌|利好|利空|政策|证监会|央行|国务院|部委|发布|签约|中标|订单|涨价|提价|突破|重组|并购|回购|增持|减持|业绩|预增|预减|龙头|连板|出口管制|关税|降息|加息/.test(
    item.title || '',
  );
}

/* ---------------- 构建 ---------------- */

async function build() {
  const market = minuteMonitor.marketState();
  const today = beijingDate();
  const directory = buildDirectory();

  const [newsRes, ztRes, qsRes, zbRes, boardsRes] = await Promise.allSettled([
    fetchNews(),
    fetchPool('zt', today),
    fetchPool('qs', today),
    fetchPool('zb', today),
    fetchBoardLists(),
  ]);

  const news = newsRes.status === 'fulfilled' ? newsRes.value : newsCache;
  const zt = ztRes.status === 'fulfilled' ? ztRes.value : { pool: [], qdate: '', tc: 0 };
  const qs = qsRes.status === 'fulfilled' ? qsRes.value : { pool: [], qdate: '', tc: 0 };
  const zb = zbRes.status === 'fulfilled' ? zbRes.value : { pool: [], qdate: '', tc: 0 };
  const boardCacheNow = boardsRes.status === 'fulfilled' ? boardsRes.value : boardCache;
  const boards = boardCacheNow.list || [];
  const boardByCode = boardCacheNow.map || new Map();

  if (!news.length && !zt.pool.length && !qs.pool.length && !zb.pool.length) {
    throw new Error('热点资讯与涨停池均获取失败');
  }

  const refs = news.map((item) => parseRefs(item.stockList));
  const unknownBoards = refs.flatMap((r) => r.boards).filter((c) => !boardByCode.has(c));
  if (unknownBoards.length) await fetchBoardQuotes(unknownBoards);

  const ztStocks = zt.pool.map((r) => poolStock(r, 'zt', directory)).filter(Boolean);
  const qsStocks = qs.pool.map((r) => poolStock(r, 'qs', directory)).filter(Boolean);
  const zbStocks = zb.pool.map((r) => poolStock(r, 'zb', directory)).filter(Boolean);
  const poolByCode = new Map();
  for (const s of [...zbStocks, ...qsStocks, ...ztStocks]) poolByCode.set(s.code6, s);

  const refStockCodes = [...new Set(refs.flatMap((r) => r.stocks))];
  const quoteCodes = refStockCodes.filter((c) => !poolByCode.has(c));
  let quotes = new Map();
  try {
    quotes = await fetchQuotes(quoteCodes, directory);
  } catch {
    quotes = new Map();
  }

  const stockDirectory = new Map();
  for (const [code6, info] of directory) {
    stockDirectory.set(code6, { ...info, pct: null, price: null, status: '', boardLabel: '' });
  }
  for (const [code6, q] of quotes) {
    const prev = stockDirectory.get(code6) || {};
    stockDirectory.set(code6, { ...prev, ...q, industry: prev.industry || '' });
  }
  for (const [code6, s] of poolByCode) {
    const prev = stockDirectory.get(code6) || {};
    stockDirectory.set(code6, {
      ...prev,
      code: s.code,
      code6,
      name: s.name,
      pct: s.pct,
      price: s.price,
      industry: prev.industry || s.industry || '',
      status: s.status,
      board: s.board,
      boardLabel: s.boardLabel,
      amountYi: s.amountYi,
      turnover: s.turnover,
      fundYi: s.fundYi,
    });
  }

  const themes = new Map();
  const themeByBoard = new Map();
  const themeByStock = new Map();

  function ensureTheme(board, fallbackName) {
    const name = board?.name || fallbackName || '其他';
    const code = board?.code || '';
    let key = code && themeByBoard.has(code) ? code : `name:${name}`;
    if (themes.has(key)) return themes.get(key);
    // 同名合并
    for (const [k, t] of themes) {
      if (t.name === name || normName(t.name) === normName(name)) return t;
      if (code && t.code === code) return t;
    }
    const t = {
      key,
      name,
      code,
      pct: board?.pct ?? null,
      up: board?.up ?? null,
      down: board?.down ?? null,
      leaderName: board?.leaderName || '',
      leaderCode: board?.leaderCode || '',
      leaderPct: board?.leaderPct ?? null,
      ztCount: 0,
      zbCount: 0,
      maxBoard: 0,
      ztFundYi: 0,
      newsCount: 0,
      boards: [],
      stocks: [],
      news: [],
      heat: 0,
    };
    themes.set(key, t);
    if (code) themeByBoard.set(code, t);
    return t;
  }

  function addStock(theme, stock) {
    if (!stock?.code6) return;
    const existing = theme.stocks.find((s) => s.code6 === stock.code6);
    const incoming = {
      code: stock.code,
      code6: stock.code6,
      name: stock.name,
      industry: stock.industry || '',
      status: stock.status || '新闻',
      board: stock.board || 0,
      boardLabel: stock.boardLabel || '',
      pct: stock.pct ?? null,
      price: stock.price ?? null,
      amountYi: stock.amountYi ?? null,
      turnover: stock.turnover ?? null,
      fundYi: stock.fundYi ?? null,
      firstTime: stock.firstTime || '',
      lastTime: stock.lastTime || '',
      openTimes: stock.openTimes || 0,
      source: stock.source || '',
    };
    if (!existing) {
      theme.stocks.push(incoming);
    } else {
      const oldPriority = STATUS_PRIORITY[existing.status] || 0;
      const newPriority = STATUS_PRIORITY[incoming.status] || 0;
      for (const [k, v] of Object.entries(incoming)) {
        if ((existing[k] == null || existing[k] === '') && v != null && v !== '') existing[k] = v;
      }
      if (newPriority > oldPriority) {
        existing.status = incoming.status;
        existing.source = incoming.source || existing.source;
        existing.boardLabel = incoming.boardLabel || existing.boardLabel;
        existing.board = incoming.board || existing.board;
        if (incoming.pct != null) existing.pct = incoming.pct;
        if (incoming.price != null) existing.price = incoming.price;
        if (incoming.fundYi != null) existing.fundYi = incoming.fundYi;
        if (incoming.firstTime) existing.firstTime = incoming.firstTime;
      }
    }
    if (theme.stocks.length) {
      const best = theme.stocks.find((s) => s.code6 === stock.code6);
      if (best) themeByStock.set(stock.code6, theme);
    }
  }

  // 1) 涨停池按行业分组成立题材
  const ztGroups = new Map();
  for (const s of ztStocks) {
    const key = s.hybk || s.industry || '其他';
    if (!ztGroups.has(key)) ztGroups.set(key, []);
    ztGroups.get(key).push(s);
  }
  for (const [hybk, list] of ztGroups) {
    const board = findBoardByName(hybk, boards);
    const t = ensureTheme(board, board?.name || hybk);
    t.name = board?.name || hybk;
    if (board && !t.boards.includes(board.code)) t.boards.push(board.code);
    for (const s of list) {
      t.ztCount += 1;
      t.maxBoard = Math.max(t.maxBoard, s.board || 0);
      t.ztFundYi += s.fundYi || 0;
      addStock(t, s);
    }
  }

  // 2) 炸板池 / 强势股池挂到已有行业题材
  for (const s of zbStocks) {
    const name = s.hybk || s.industry;
    const board = findBoardByName(name, boards);
    const t = board ? ensureTheme(board, name) : [...themes.values()].find((x) => normName(x.name) === normName(name));
    if (!t) continue;
    t.zbCount += 1;
    addStock(t, s);
  }
  for (const s of qsStocks) {
    if ((s.pct ?? -99) < 2) continue;
    const name = s.hybk || s.industry;
    const board = findBoardByName(name, boards);
    const t = board ? ensureTheme(board, name) : [...themes.values()].find((x) => normName(x.name) === normName(name));
    if (!t || !t.ztCount) continue;
    if (t.stocks.filter((x) => x.status === '强势').length >= 2) continue;
    addStock(t, s);
  }

  // 3) 板块涨幅榜靠前的行业/概念
  const hotBoards = boards
    .filter((b) => !EXCLUDE_BOARD.test(b.name))
    .filter((b) => (b.pct ?? -99) >= 0.8 && (b.up ?? 0) >= 3 && (b.up ?? 0) >= (b.down ?? 0))
    .sort((a, b) => (b.heat ?? 0) - (a.heat ?? 0))
    .slice(0, 10);
  for (const b of hotBoards) {
    // 同一领涨股已在涨停题材中，且本板块涨幅不突出时，不重复生成题材
    if (
      b.leaderCode &&
      themeByStock.has(b.leaderCode) &&
      (b.pct ?? 0) < 3 &&
      ![...themes.values()].some((t) => t.code === b.code)
    ) {
      continue;
    }
    const t = ensureTheme(b);
    t.pct = b.pct;
    t.up = b.up;
    t.down = b.down;
    if (b.leaderName) {
      t.leaderName = b.leaderName;
      t.leaderCode = b.leaderCode;
      t.leaderPct = b.leaderPct;
    }
    if (!t.boards.includes(b.code)) t.boards.push(b.code);
  }

  // 4) 快讯关联板块与个股
  const newsOut = [];
  for (let i = 0; i < news.length; i += 1) {
    const item = news[i];
    const r = refs[i] || { stocks: [], boards: [] };
    const relatedBoards = [];
    for (const code of r.boards) {
      const b = boardByCode.get(code);
      if (!b || EXCLUDE_BOARD.test(b.name)) continue;
      relatedBoards.push(b);
    }
    let attachedTheme = null;
    for (const b of relatedBoards) {
      const t = ensureTheme(b);
      t.newsCount += 1;
      if (!t.boards.includes(b.code)) t.boards.push(b.code);
      if (t.pct == null && b.pct != null) {
        t.pct = b.pct;
        t.up = b.up;
        t.down = b.down;
        t.leaderName = b.leaderName || t.leaderName;
        t.leaderCode = b.leaderCode || t.leaderCode;
        t.leaderPct = b.leaderPct ?? t.leaderPct;
      }
      t.news.push({ code: item.code, time: item.time, title: item.title });
      attachedTheme = attachedTheme || t;
    }
    const relatedStocks = [];
    for (const code6 of r.stocks) {
      const info = stockDirectory.get(code6);
      if (!info) continue;
      const stock = {
        code: info.code || tsCodeFor(code6, directory),
        code6,
        name: info.name || code6,
        industry: info.industry || '',
        status: poolByCode.get(code6)?.status || '新闻',
        board: poolByCode.get(code6)?.board || 0,
        boardLabel: poolByCode.get(code6)?.boardLabel || '',
        pct: poolByCode.get(code6)?.pct ?? info.pct ?? null,
        price: poolByCode.get(code6)?.price ?? info.price ?? null,
        amountYi: poolByCode.get(code6)?.amountYi ?? info.amountYi ?? null,
        turnover: poolByCode.get(code6)?.turnover ?? info.turnover ?? null,
        fundYi: poolByCode.get(code6)?.fundYi ?? null,
        firstTime: poolByCode.get(code6)?.firstTime || '',
        source: '快讯',
      };
      const poolTheme = themeByStock.get(code6);
      const target =
        poolTheme ||
        attachedTheme ||
        [...themes.values()].find((t) => normName(t.name) === normName(info.industry)) ||
        null;
      if (target) {
        addStock(target, stock);
        if (attachedTheme && attachedTheme !== target) addStock(attachedTheme, stock);
        if (!attachedTheme) attachedTheme = target;
      }
      relatedStocks.push({
        ...stock,
        themeName: target?.name || attachedTheme?.name || null,
      });
    }
    newsOut.push({
      id: item.code,
      time: item.time,
      title: item.title,
      summary: item.summary,
      important: isImportant(item),
      aShare: r.stocks.length > 0 || relatedBoards.length > 0,
      boards: relatedBoards.map((b) => ({
        code: b.code,
        name: b.name,
        pct: b.pct,
        leaderName: b.leaderName,
        leaderCode: b.leaderCode,
        theme: Boolean(themes.get(b.code) || [...themes.values()].find((t) => t.name === b.name)),
      })),
      stocks: relatedStocks,
      themeNames: [...new Set([...relatedBoards.map((b) => b.name), ...relatedStocks.map((s) => s.themeName).filter(Boolean)])],
    });
  }

  // 4.5) 合并「汽车零部/汽车零部件」「炼化及贸/炼化及贸易」这类被截断或同义的题材
  const mergedThemes = [];
  for (const t of themes.values()) {
    const target = mergedThemes.find((m) => {
      const a = normName(m.name);
      const b = normName(t.name);
      if (!a || !b) return false;
      if (a === b) return true;
      const overlap = a.startsWith(b) || b.startsWith(a) ? Math.min(a.length, b.length) : 0;
      return overlap >= 3 && Math.abs(a.length - b.length) <= 3;
    });
    if (!target) {
      mergedThemes.push(t);
      continue;
    }
    if ((t.name || '').length > (target.name || '').length) {
      target.name = t.name;
      if (t.code) {
        target.code = t.code;
        themeByBoard.set(t.code, target);
      }
    }
    if (target.pct == null && t.pct != null) {
      target.pct = t.pct;
      target.up = t.up;
      target.down = t.down;
    }
    if (!target.leaderCode && t.leaderCode) {
      target.leaderName = t.leaderName;
      target.leaderCode = t.leaderCode;
      target.leaderPct = t.leaderPct;
    }
    target.ztCount += t.ztCount;
    target.zbCount += t.zbCount;
    target.maxBoard = Math.max(target.maxBoard, t.maxBoard);
    target.ztFundYi += t.ztFundYi;
    target.newsCount += t.newsCount;
    for (const code of t.boards) if (!target.boards.includes(code)) target.boards.push(code);
    for (const s of t.stocks) addStock(target, s);
    for (const n of t.news) target.news.push(n);
  }

  // 5) 领涨股补进题材热股
  for (const t of mergedThemes) {
    if (!t.leaderCode || !/^\d{6}$/.test(t.leaderCode)) continue;
    const code6 = t.leaderCode;
    const info = stockDirectory.get(code6);
    const pool = poolByCode.get(code6);
    addStock(t, {
      code: tsCodeFor(code6, directory),
      code6,
      name: t.leaderName || info?.name || code6,
      industry: info?.industry || '',
      status: pool?.status || '龙头',
      board: pool?.board || 0,
      boardLabel: pool?.boardLabel || '板块领涨',
      pct: pool?.pct ?? info?.pct ?? t.leaderPct ?? null,
      price: pool?.price ?? info?.price ?? null,
      amountYi: pool?.amountYi ?? info?.amountYi ?? null,
      turnover: pool?.turnover ?? info?.turnover ?? null,
      fundYi: pool?.fundYi ?? null,
      firstTime: pool?.firstTime || '',
      source: '板块领涨',
    });
  }

  // 6) 计算热度、排序
  const themeList = mergedThemes.map((t) => {
    const maxBoard = t.stocks.filter((s) => s.status === '涨停').reduce((m, s) => Math.max(m, s.board || 0), t.maxBoard);
    t.maxBoard = maxBoard;
    t.stocks.sort((a, b) => {
      const ap = STATUS_PRIORITY[a.status] || 0;
      const bp = STATUS_PRIORITY[b.status] || 0;
      if (ap !== bp) return bp - ap;
      return (b.board || 0) - (a.board || 0) || (b.pct ?? -999) - (a.pct ?? -999);
    });
    const leaderInZt = t.stocks.some((s) => s.code6 === t.leaderCode && s.status === '涨停');
    t.heat = round(
      t.ztCount * 12 +
        t.maxBoard * 7 +
        Math.max(0, t.pct ?? 0) * 4 +
        t.newsCount * 3 +
        (leaderInZt ? 4 : 0) +
        (t.ztCount >= 2 ? 6 : 0),
    );
    t.news.sort((a, b) => (a.time < b.time ? 1 : -1));
    t.latestNews = t.news[0] || null;
    t.news = t.news.slice(0, 4);
    t.stocks = t.stocks.slice(0, 9);
    t.ztFundYi = round(t.ztFundYi || 0);
    t.stockCount = t.stocks.length;
    t.hot = t.ztCount > 0 || t.newsCount > 0 || (t.pct ?? 0) >= 1;
    return t;
  });

  themeList.sort((a, b) => {
    const ah = a.hot ? 1 : 0;
    const bh = b.hot ? 1 : 0;
    if (ah !== bh) return bh - ah;
    return b.heat - a.heat || b.ztCount - a.ztCount || (b.pct ?? -99) - (a.pct ?? -99);
  });

  const topThemes = themeList.filter((t) => t.hot && (t.ztCount > 0 || t.newsCount > 0 || (t.pct ?? 0) >= 1)).slice(0, THEME_LIMIT);

  // 题材排行字段瘦身
  for (const t of topThemes) {
    delete t.boards;
    t.news = t.news.map((n) => ({ time: n.time, title: n.title }));
  }

  const latestNews = newsOut.slice(0, NEWS_OUTPUT);
  const sessionDate = zt.qdate || qs.qdate || zb.qdate || today;
  const importantCount = latestNews.filter((n) => n.important).length;
  const aShareCount = latestNews.filter((n) => n.aShare).length;

  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    market: { ...market, sessionDate, dataDate: sessionDate },
    sessionDate,
    dateLabel: `${sessionDate.slice(0, 4)}-${sessionDate.slice(4, 6)}-${sessionDate.slice(6, 8)}`,
    stats: {
      limitUp: zt.pool.length,
      broken: zb.pool.length,
      strong: qs.pool.length,
      themes: topThemes.length,
      news: latestNews.length,
      aShareNews: aShareCount,
      importantNews: importantCount,
    },
    themes: topThemes,
    news: latestNews,
    sources: [
      '东方财富 7×24 快讯（np-listapi.eastmoney.com）',
      '东方财富 涨停池 / 强势股池 / 炸板池（push2ex.eastmoney.com）',
      '东方财富 行业/概念板块涨幅（push2.eastmoney.com）',
    ],
    notes: [
      '题材由「快讯关联板块 + 涨停池行业 + 板块涨幅榜」合并而来；热股包含涨停、炸板、强势、板块领涨及快讯关联个股。',
      '概念/行业板块名称与涨幅为东方财富公开接口口径；关联个股来自快讯 stockList、涨停/强势/炸板池与板块领涨。Tushare 当前权限不含概念成分。',
      '公开接口可能延迟、限流或变更；仅用于研究与复盘，不构成投资建议。',
    ],
  };
}

/**
 * 解析单条快讯关联的 A 股与板块（供 Server酱 推送使用）。
 * 直接关联个股 + 板块领涨股 + 当前热点雷达中的题材/状态。
 */
async function resolveNewsRefs(item) {
  const directory = getDirectory();
  const r = parseRefs(item?.stockList || []);
  try {
    await fetchBoardLists();
  } catch {
    /* ignore */
  }
  if (r.boards.length) {
    try {
      await fetchBoardQuotes(r.boards);
    } catch {
      /* ignore */
    }
  }

  const hotByCode = new Map();
  if (snapshot.data?.themes) {
    for (const t of snapshot.data.themes) {
      for (const s of t.stocks || []) {
        if (!hotByCode.has(s.code6)) {
          hotByCode.set(s.code6, { theme: t.name, status: s.status, boardLabel: s.boardLabel, pct: s.pct });
        }
      }
    }
  }

  const stocks = [];
  for (const code6 of r.stocks) {
    const info = directory.get(code6);
    const hot = hotByCode.get(code6);
    stocks.push({
      code: tsCodeFor(code6, directory),
      code6,
      name: info?.name || hot?.name || code6,
      industry: info?.industry || '',
      status: hot?.status || '',
      boardLabel: hot?.boardLabel || '',
      pct: hot?.pct ?? null,
      theme: hot?.theme || '',
      direct: true,
    });
  }

  const boards = [];
  for (const code of r.boards) {
    const b = boardCache.map.get(code);
    if (!b || EXCLUDE_BOARD.test(b.name)) continue;
    boards.push({
      code: b.code,
      name: b.name,
      pct: b.pct,
      up: b.up,
      down: b.down,
      leaderName: b.leaderName,
      leaderCode: b.leaderCode,
      leaderPct: b.leaderPct,
    });
  }

  const leaders = [];
  for (const b of boards) {
    if (!b.leaderCode || !isAShareCode6(b.leaderCode)) continue;
    const code6 = b.leaderCode;
    if (stocks.some((s) => s.code6 === code6) || leaders.some((s) => s.code6 === code6)) continue;
    const info = directory.get(code6);
    const hot = hotByCode.get(code6);
    leaders.push({
      code: tsCodeFor(code6, directory),
      code6,
      name: b.leaderName || info?.name || hot?.name || code6,
      industry: info?.industry || '',
      status: hot?.status || '板块领涨',
      boardLabel: hot?.boardLabel || '板块领涨',
      pct: hot?.pct ?? b.leaderPct ?? null,
      theme: hot?.theme || b.name,
      direct: false,
    });
  }

  return { stocks, boards, leaders };
}

async function getHotRadar(force = false) {
  const market = minuteMonitor.marketState();
  const ttl = market.isOpen ? 15000 : 180000;
  if (!force && snapshot.data && Date.now() - snapshot.ts < ttl) return snapshot.data;
  if (inflight) return inflight;
  inflight = build()
    .then((data) => {
      snapshot = { ts: Date.now(), data };
      return data;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

module.exports = {
  getHotRadar,
  fetchLatestNews: fetchNews,
  resolveNewsRefs,
  isImportantNews: isImportant,
};
