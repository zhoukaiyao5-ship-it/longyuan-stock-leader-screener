'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const config = require('./lib/config');
const store = require('./lib/store');
const build = require('./lib/build');
const market = require('./lib/market');
const screener = require('./lib/screener');
const minuteMonitor = require('./lib/minute_monitor');
const hotRadar = require('./lib/hot_radar');
const newsPush = require('./lib/news_push');
const review = require('./lib/review');

const PORT = Number(process.env.PORT || config.port || 8787);
const HOST = config.host || '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, 'public');
const startedAt = Date.now();
let lastRefreshAt = 0;

// 公开部署（Render）时，写配置 / 测试推送 / 手动刷新需管理员 Token；本机不受限
function adminAllowed(req) {
  if (!process.env.RENDER) return true;
  const expected = String(config.adminToken || '').trim();
  return Boolean(expected) && String(req.headers['x-admin-token'] || '') === expected;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1e6) {
        reject(new Error('请求体过大'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('JSON 格式错误'));
      }
    });
    req.on('error', reject);
  });
}

function statusPayload() {
  const meta = store.state.meta;
  return {
    ok: true,
    ready: store.state.ready,
    hasData: store.state.days.size > 0,
    latestDate: meta?.latestDate || null,
    builtAt: meta?.builtAt || null,
    stockCount: meta?.stockCount || store.state.basic.length,
    cacheDays: meta?.dates?.length || store.state.days.size,
    dates: market.getAvailableDates(),
    job: store.state.job,
    uptimeSec: Math.round((Date.now() - startedAt) / 1000),
    version: '1.0.0',
  };
}

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  rel = decodeURIComponent(rel);
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
    });
    res.end(data);
  });
}

async function handleApi(req, res, url) {
  const pathname = url.pathname;
  const method = req.method;

  if (pathname === '/api/status' && method === 'GET') {
    sendJson(res, 200, statusPayload());
    return true;
  }

  if (pathname === '/api/refresh' && method === 'POST') {
    if (!adminAllowed(req)) {
      sendJson(res, 403, {
        ok: false,
        error: '公开部署已关闭手动刷新；数据会在服务启动时自动更新。',
      });
      return true;
    }
    let body = {};
    try {
      body = await readBody(req);
    } catch {
      body = {};
    }
    if (store.state.job.running) {
      sendJson(res, 202, { ok: true, started: false, message: '构建已在进行中', job: store.state.job });
      return true;
    }
    const cooldown = Number(config.refreshCooldownMs) || 0;
    const canBypass = !store.state.ready || Boolean(store.state.job.error);
    const wait = lastRefreshAt + cooldown - Date.now();
    if (!canBypass && wait > 0) {
      sendJson(res, 429, {
        ok: false,
        error: `刷新过于频繁，请 ${Math.ceil(wait / 1000)} 秒后再试`,
        retryAfterSec: Math.ceil(wait / 1000),
        job: store.state.job,
      });
      return true;
    }
    lastRefreshAt = Date.now();
    build.startBuild('manual');
    sendJson(res, 202, { ok: true, started: true, job: store.state.job });
    return true;
  }

  if (pathname === '/api/monitor/minute' && method === 'GET') {
    try {
      const data = await minuteMonitor.getMonitor();
      sendJson(res, 200, data);
    } catch (err) {
      console.error('[api] minute-monitor', err.message);
      sendJson(res, 502, {
        ok: false,
        error: `实时行情获取失败：${err.message}`,
        market: minuteMonitor.marketState(),
      });
    }
    return true;
  }

  if (pathname === '/api/monitor/hot' && method === 'GET') {
    try {
      const data = await hotRadar.getHotRadar(url.searchParams.get('force') === '1');
      sendJson(res, 200, data);
    } catch (err) {
      console.error('[api] hot-radar', err.message);
      sendJson(res, 502, {
        ok: false,
        error: `热点数据获取失败：${err.message}`,
        market: minuteMonitor.marketState(),
      });
    }
    return true;
  }

  if ((pathname === '/api/review' || pathname.startsWith('/api/review/')) && method === 'GET') {
    const code = pathname.startsWith('/api/review/')
      ? decodeURIComponent(pathname.slice('/api/review/'.length))
      : url.searchParams.get('code');
    try {
      const data = review.getReview(code, url.searchParams.get('date') || undefined);
      sendJson(res, 200, data);
    } catch (err) {
      const status = err.status || 500;
      if (status >= 500) console.error('[api] review', err.message);
      sendJson(res, status, { ok: false, error: err.message || '审视失败' });
    }
    return true;
  }

  if (pathname === '/api/push/status' && method === 'GET') {
    sendJson(res, 200, newsPush.getStatus());
    return true;
  }

  if (pathname === '/api/push/config' && method === 'POST') {
    if (!adminAllowed(req)) {
      sendJson(res, 403, {
        ok: false,
        error: '公开部署请在 Render 的环境变量中配置 SERVERCHAN_KEY（不要把 SendKey 发给他人）。',
      });
      return true;
    }
    try {
      const body = await readBody(req);
      const status = newsPush.setConfig({
        key: body?.key,
        mode: body?.mode,
        clear: Boolean(body?.clear),
      });
      sendJson(res, 200, { ok: true, ...status });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
    return true;
  }

  if (pathname === '/api/push/test' && method === 'POST') {
    if (!adminAllowed(req)) {
      sendJson(res, 403, {
        ok: false,
        error: '公开部署仅允许通过 Render 环境变量配置 ServerChan，测试推送已关闭。',
      });
      return true;
    }
    try {
      const result = await newsPush.sendTest();
      sendJson(res, 200, result);
    } catch (err) {
      const status = /请先保存|未配置/.test(err.message) ? 400 : 502;
      sendJson(res, status, { ok: false, error: err.message, push: newsPush.getStatus() });
    }
    return true;
  }

  if (pathname === '/api/dashboard' && method === 'GET') {
    if (!store.state.days.size) {
      sendJson(res, 409, { ok: false, error: '数据尚未构建完成', job: store.state.job });
      return true;
    }
    const params = {
      date: url.searchParams.get('date') || undefined,
      mode: url.searchParams.get('mode') || 'emotion',
    };
    try {
      const data = screener.getDashboard(params);
      if (!data) {
        sendJson(res, 404, { ok: false, error: '所选日期暂无数据', dates: market.getAvailableDates() });
        return true;
      }
      sendJson(res, 200, { ok: true, ...data });
    } catch (err) {
      console.error('[api] dashboard', err);
      sendJson(res, 500, { ok: false, error: err.message });
    }
    return true;
  }

  if (pathname === '/api/screen' && method === 'POST') {
    if (!store.state.days.size) {
      sendJson(res, 409, { ok: false, error: '数据尚未构建完成', job: store.state.job });
      return true;
    }
    try {
      const body = await readBody(req);
      const data = screener.getDashboard(body);
      if (!data) {
        sendJson(res, 404, { ok: false, error: '所选日期暂无数据' });
        return true;
      }
      sendJson(res, 200, { ok: true, ...data });
    } catch (err) {
      console.error('[api] screen', err);
      sendJson(res, 500, { ok: false, error: err.message });
    }
    return true;
  }

  if (pathname.startsWith('/api/stock/') && method === 'GET') {
    const code = decodeURIComponent(pathname.slice('/api/stock/'.length));
    if (!/^\d{6}\.(SH|SZ|BJ)$/.test(code)) {
      sendJson(res, 400, { ok: false, error: '股票代码格式有误' });
      return true;
    }
    try {
      let weights = null;
      const weightsRaw = url.searchParams.get('weights');
      if (weightsRaw) {
        try {
          weights = JSON.parse(weightsRaw);
        } catch {
          weights = null;
        }
      }
      const data = screener.getStockDetail(
        code,
        url.searchParams.get('date') || undefined,
        url.searchParams.get('mode') || 'emotion',
        weights,
        url.searchParams.get('flowType') || 'total',
      );
      if (!data) {
        sendJson(res, 404, { ok: false, error: '未找到该股票在所选日期的数据' });
        return true;
      }
      sendJson(res, 200, { ok: true, ...data });
    } catch (err) {
      console.error('[api] stock', err);
      sendJson(res, 500, { ok: false, error: err.message });
    }
    return true;
  }

  if (pathname === '/api/meta' && method === 'GET') {
    sendJson(res, 200, { ok: true, ...statusPayload(), defaults: screener.DEFAULT_WEIGHTS, filters: screener.DEFAULT_FILTERS });
    return true;
  }

  return false;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname.startsWith('/api/')) {
      const handled = await handleApi(req, res, url);
      if (!handled) sendJson(res, 404, { ok: false, error: '接口不存在' });
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
      return;
    }
    serveStatic(req, res, url.pathname);
  } catch (err) {
    console.error('[server]', err);
    if (!res.headersSent) sendJson(res, 500, { ok: false, error: '服务器内部错误' });
    else res.end();
  }
});

store.loadFromDisk();
newsPush.start();

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  🐉  龙渊 · 龙头股智能筛选系统');
  console.log(`  监听：${HOST}:${PORT}`);
  console.log(`  本地访问：http://127.0.0.1:${PORT}`);
  if (process.env.RENDER_EXTERNAL_URL) console.log(`  公网访问：${process.env.RENDER_EXTERNAL_URL}`);
  console.log(`  数据缓存：${store.CACHE_DIR}`);
  console.log(`  已缓存交易日：${store.state.days.size}  |  最新：${store.state.meta?.latestDate || '无'}`);
  if (!config.token) console.warn('  未配置 TUSHARE_TOKEN：实时刷新将失败，仅能浏览已有缓存。');
  console.log('');

  let needAuto = !store.state.ready;
  if (config.autoRefresh && store.state.ready) {
    const builtAt = store.state.meta?.builtAt ? new Date(store.state.meta.builtAt).getTime() : 0;
    const ageHours = builtAt ? (Date.now() - builtAt) / 3600000 : Infinity;
    const maxAge = Number(config.autoRefreshMaxAgeHours) || 0;
    if (!maxAge || ageHours >= maxAge) needAuto = true;
  }
  if (needAuto) {
    build.startBuild(store.state.days.size ? 'auto-refresh' : 'initial');
  } else {
    console.log('  自动刷新已跳过（AUTO_REFRESH=0 或缓存仍新鲜），使用本地快照。');
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`端口 ${PORT} 已被占用，请修改 config.json 中的 port 或设置环境变量 PORT/HOST`);
  } else {
    console.error('服务启动失败：', err);
  }
  process.exit(1);
});
