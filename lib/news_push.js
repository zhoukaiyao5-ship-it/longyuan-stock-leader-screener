'use strict';

/**
 * 7×24 快讯 → Server酱 手机推送
 *
 * 服务端后台轮询东方财富快讯，不依赖浏览器是否打开。
 * 新快讯出现后，解析关联 A 股/板块领涨股，推送标题含对应个股。
 */

const fs = require('fs');
const path = require('path');
const config = require('./config');
const hotRadar = require('./hot_radar');
const store = require('./store');

const CONFIG_FILE = path.join(store.ROOT, 'config.json');
const STATE_FILE = path.join(store.ROOT, 'data', 'push-state.json');
const MODE_LABEL = {
  stock: 'A股相关（个股/题材领涨）',
  important: '重要快讯',
  all: '全部快讯',
};
const SEEN_MAX = 2000;

let timer = null;
let polling = false;
let seeded = false;
let seen = new Set();
let status = {
  sentCount: 0,
  lastPushAt: null,
  lastError: null,
  lastTitle: null,
  lastNewsAt: null,
  lastTestAt: null,
  startedAt: null,
};

function key() {
  return String(config.serverChanKey || '').trim();
}

function mode() {
  return ['stock', 'important', 'all'].includes(config.serverChanMode) ? config.serverChanMode : 'stock';
}

function pollMs() {
  return Math.max(3000, Number(config.serverChanPollMs) || 5000);
}

function endpointFor(k) {
  if (config.serverChanEndpoint) return String(config.serverChanEndpoint);
  const m = /^sctp(\d+)/i.exec(k);
  if (m) return `https://${m[1]}.push.ft07.com/send/${encodeURIComponent(k)}.send`;
  return `https://sctapi.ftqq.com/${encodeURIComponent(k)}.send`;
}

function loadState() {
  try {
    if (!fs.existsSync(STATE_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (Array.isArray(raw.seen)) {
      seen = new Set(raw.seen.map(String));
    }
    if (Number.isFinite(Number(raw.sentCount))) status.sentCount = Number(raw.sentCount);
    if (raw.lastPushAt) status.lastPushAt = raw.lastPushAt;
    if (raw.lastNewsAt) status.lastNewsAt = raw.lastNewsAt;
  } catch {
    /* ignore corrupted state */
  }
}

function saveState() {
  try {
    if (seen.size > SEEN_MAX * 2) {
      seen = new Set([...seen].slice(-SEEN_MAX));
    }
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(
      STATE_FILE,
      JSON.stringify(
        {
          seen: [...seen].slice(-SEEN_MAX),
          sentCount: status.sentCount,
          lastPushAt: status.lastPushAt,
          lastNewsAt: status.lastNewsAt,
        },
        null,
        2,
      ),
      'utf8',
    );
  } catch {
    /* ignore */
  }
}

function truncate(text, max) {
  const chars = [...String(text || '').replace(/\s+/g, ' ').trim()];
  if (chars.length <= max) return chars.join('');
  return `${chars.slice(0, max - 1).join('')}…`;
}

function cleanSummary(item) {
  let text = String(item.summary || '').trim();
  if (!text) return '';
  const t = String(item.title || '').trim();
  if (t && text.startsWith(`【${t}】`)) text = text.slice(t.length + 2).trim();
  // 摘要常以【另一版标题】开头，去掉即可
  if (text.startsWith('【')) text = text.replace(/^【[^】]{4,}】\s*/, '').trim();
  if (text === t) return '';
  return text;
}

function shouldPush(item, refs) {
  const hasStock = (refs.stocks || []).length > 0 || (refs.leaders || []).length > 0;
  const m = mode();
  if (m === 'all') return true;
  if (m === 'important') return hotRadar.isImportantNews(item);
  return hasStock;
}

function formatStockLine(s) {
  const meta = [];
  if (s.industry) meta.push(s.industry);
  if (s.status) {
    meta.push(`${s.status}${s.boardLabel && s.boardLabel !== s.status ? ` ${s.boardLabel}` : ''}`);
  }
  if (s.pct != null && Number.isFinite(Number(s.pct))) {
    const p = Number(s.pct);
    meta.push(`${p > 0 ? '+' : ''}${p.toFixed(2)}%`);
  }
  if (s.theme && s.theme !== s.industry) meta.push(`题材：${s.theme}`);
  return `- **${s.name}**（${s.code6}）${meta.length ? ` · ${meta.join(' · ')}` : ''}`;
}

function buildMessage(item, refs) {
  const boards = refs.boards || [];
  const direct = refs.stocks || [];
  const leaders = refs.leaders || [];
  const rawTitle = String(item.title || item.summary || '盘中快讯');
  let prefix = '[快讯] ';
  if (direct.length === 1) {
    prefix = rawTitle.startsWith(direct[0].name) ? '' : `[${direct[0].name}] `;
  } else if (direct.length > 1) {
    prefix = `[${direct[0].name}等${direct.length}股] `;
  } else if (boards.length) {
    prefix = `[${boards[0].name}] `;
  }
  const title = truncate(`${prefix}${item.title || item.summary || '盘中快讯'}`, 32);
  const summary = cleanSummary(item);

  const lines = [];
  lines.push(`## ${item.title || '盘中快讯'}`);
  lines.push(`> ${item.time || ''} · 东方财富 7×24 快讯`);
  if (summary) {
    lines.push('');
    lines.push(summary);
  }
  lines.push('');
  if (direct.length) {
    lines.push(`**相关个股（快讯直接提及，${direct.length}）**`);
    for (const s of direct.slice(0, 6)) lines.push(formatStockLine(s));
    if (direct.length > 6) lines.push(`- 另有 ${direct.length - 6} 只关联个股`);
  }
  if (leaders.length) {
    if (direct.length) lines.push('');
    lines.push(`**相关题材领涨股（供参考，${leaders.length}）**`);
    for (const s of leaders.slice(0, 4)) lines.push(formatStockLine(s));
    if (leaders.length > 4) lines.push(`- 另有 ${leaders.length - 4} 只题材领涨股`);
  }
  if (!direct.length && !leaders.length) {
    lines.push('**相关个股**');
    lines.push('- 快讯未直接标注个股，可结合相关题材观察。');
  }
  if (boards.length) {
    lines.push('');
    lines.push('**相关题材**');
    for (const b of boards.slice(0, 4)) {
      const pct = b.pct != null ? `（${b.pct > 0 ? '+' : ''}${b.pct}%）` : '';
      const leader = b.leaderName ? ` · 领涨 ${b.leaderName}` : '';
      lines.push(`- ${b.name}${pct}${leader}`);
    }
  }
  lines.push('');
  lines.push('---');
  lines.push('龙渊 · 盘中热点雷达 自动推送');
  return { title, desp: lines.join('\n') };
}

async function send(title, desp) {
  const k = key();
  if (!k) throw new Error('未配置 Server酱 SendKey');
  const body = new URLSearchParams({ title, desp }).toString();
  const res = await fetch(endpointFor(k), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' },
    body,
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  if (!res.ok) {
    throw new Error(`Server酱 HTTP ${res.status}${json?.message ? `：${json.message}` : ''}`);
  }
  if (!json) throw new Error(`Server酱返回异常：${text.slice(0, 120)}`);
  if (json.code !== 0 && json.code !== 200) {
    throw new Error(`Server酱：${json.message || json.msg || `code ${json.code}`}`);
  }
  return json;
}

async function poll() {
  if (polling || !key()) return;
  polling = true;
  try {
    const list = await hotRadar.fetchLatestNews();
    if (!Array.isArray(list) || !list.length) return;

    if (!seeded) {
      for (const item of list) if (item?.code) seen.add(String(item.code));
      seeded = true;
      saveState();
      return;
    }

    const fresh = list
      .filter((item) => item?.code && !seen.has(String(item.code)))
      .sort((a, b) => (String(a.time) < String(b.time) ? -1 : String(a.time) > String(b.time) ? 1 : 0));
    if (!fresh.length) return;

    for (const item of fresh) seen.add(String(item.code));
    saveState();

    for (const item of fresh) {
      try {
        const refs = await hotRadar.resolveNewsRefs(item);
        if (!shouldPush(item, refs)) continue;
        const msg = buildMessage(item, refs);
        await send(msg.title, msg.desp);
        status.sentCount += 1;
        status.lastPushAt = new Date().toISOString();
        status.lastTitle = msg.title;
        status.lastNewsAt = item.time || null;
        status.lastError = null;
        saveState();
        await new Promise((r) => setTimeout(r, 260));
      } catch (err) {
        status.lastError = err.message;
        if (/额度|限额|次数|权限|key|token|SendKey/i.test(err.message)) break;
        // 网络/接口瞬时失败：取消已读标记，下一次轮询重试
        seen.delete(String(item.code));
        saveState();
      }
    }
  } catch (err) {
    status.lastError = err.message;
  } finally {
    polling = false;
  }
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

function start() {
  stop();
  loadState();
  status.lastError = null;
  seeded = false;
  if (!key()) {
    status.startedAt = null;
    return;
  }
  status.startedAt = new Date().toISOString();
  console.log(`[push] Server酱 已启用（${MODE_LABEL[mode()]}，每 ${pollMs() / 1000}s 检查新快讯）`);
  poll().catch(() => {});
  timer = setInterval(() => {
    poll().catch(() => {});
  }, pollMs());
  if (timer.unref) timer.unref();
}

function reconfigure() {
  start();
}

function getStatus() {
  const k = key();
  let endpointHost = '';
  if (k) {
    try {
      endpointHost = new URL(endpointFor(k)).host;
    } catch {
      endpointHost = '';
    }
  }
  return {
    ok: true,
    configured: Boolean(k),
    enabled: Boolean(timer),
    seeded,
    mode: mode(),
    modeLabel: MODE_LABEL[mode()],
    pollMs: pollMs(),
    keyTail: k ? k.slice(-4) : '',
    endpointHost,
    sentCount: status.sentCount,
    lastPushAt: status.lastPushAt,
    lastNewsAt: status.lastNewsAt,
    lastTitle: status.lastTitle,
    lastError: status.lastError,
    lastTestAt: status.lastTestAt,
    startedAt: status.startedAt,
    seenCount: seen.size,
  };
}

function saveConfig(keyValue, modeValue) {
  let file = {};
  try {
    file = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch {
    file = {};
  }
  if (keyValue !== undefined) {
    const k = String(keyValue || '').trim();
    if (k) {
      file.serverChanKey = k;
      config.serverChanKey = k;
    }
  }
  if (modeValue && MODE_LABEL[modeValue]) {
    file.serverChanMode = modeValue;
    config.serverChanMode = modeValue;
  }
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(file, null, 2), 'utf8');
}

function setConfig({ key: keyValue, mode: modeValue, clear = false } = {}) {
  if (clear) {
    let file = {};
    try {
      file = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    } catch {
      file = {};
    }
    delete file.serverChanKey;
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(file, null, 2), 'utf8');
    config.serverChanKey = '';
  }
  saveConfig(clear ? undefined : keyValue, modeValue);
  status.lastTestAt = status.lastTestAt || null;
  start();
  return getStatus();
}

async function sendTest() {
  if (!key()) throw new Error('请先保存 Server酱 SendKey');
  const now = new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
  const res = await send(
    '[测试] 龙渊热点推送',
    [
      '## Server酱推送配置成功',
      '',
      `> 测试时间：${now}`,
      '',
      '新快讯出现后，服务端会自动推送，标题优先显示对应个股，正文包含相关个股与题材。',
      '',
      '- 默认推送范围：A股相关（个股/题材领涨）',
      '- 推送在服务端运行，浏览器关闭也会继续',
      '',
      '---',
      '龙渊 · 盘中热点雷达',
    ].join('\n'),
  );
  status.lastTestAt = new Date().toISOString();
  status.lastError = null;
  return { ok: true, result: res, status: getStatus() };
}

module.exports = {
  start,
  stop,
  reconfigure,
  getStatus,
  setConfig,
  sendTest,
  poll,
  _test: {
    endpointFor,
    buildMessage,
    shouldPush,
    send,
    markUnseen: (code) => seen.delete(String(code)),
  },
};
