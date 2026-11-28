'use strict';

const config = require('./config');

const API_URL = 'https://api.tushare.pro';
const MIN_INTERVAL = Number(config.requestIntervalMs) || 330;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let lastCallAt = 0;
let queue = Promise.resolve();

function toRows(data) {
  if (!data || !Array.isArray(data.fields) || !Array.isArray(data.items)) return [];
  const { fields, items } = data;
  return items.map((item) => {
    const row = {};
    for (let i = 0; i < fields.length; i += 1) row[fields[i]] = item[i];
    return row;
  });
}

async function rawCall(apiName, params, fields) {
  const body = JSON.stringify({
    api_name: apiName,
    token: config.token,
    params: params || {},
    fields: fields || '',
  });

  let lastError = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const wait = Math.max(0, MIN_INTERVAL - (Date.now() - lastCallAt));
    if (wait > 0) await sleep(wait);
    lastCallAt = Date.now();

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45000);
    try {
      const res = await fetch(API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (json.code === 0) {
        return { fields: json.data?.fields || [], items: json.data?.items || [] };
      }

      const message = json.msg || '未知错误';
      if (json.code === 40203 || /频率|超限/.test(message)) {
        lastError = new Error(message);
        const backoff = 12000 + attempt * 8000;
        await sleep(backoff);
        continue;
      }
      throw new Error(message);
    } catch (err) {
      if (err.name === 'AbortError') {
        lastError = new Error('请求超时');
      } else if (/频率|超限/.test(err.message)) {
        lastError = err;
        await sleep(12000 + attempt * 8000);
        continue;
      } else if (String(err.message).startsWith('抱歉')) {
        throw err;
      } else {
        lastError = err;
      }
      if (attempt < 4) await sleep(1500 * (attempt + 1));
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(`${apiName} 调用失败：${lastError ? lastError.message : '未知错误'}`);
}

/**
 * 串行调用 Tushare，避免并发触发频率限制。
 */
function call(apiName, params, fields) {
  const run = () => rawCall(apiName, params, fields);
  const result = queue.then(run, run);
  queue = result.then(
    () => undefined,
    () => undefined,
  );
  return result.then((data) => toRows(data));
}

module.exports = { call, toRows, config };
