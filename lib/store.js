'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const CACHE_DIR = path.join(ROOT, 'data', 'cache');

const state = {
  ready: false,
  basic: [],
  basicMap: new Map(),
  days: new Map(),
  meta: null,
  indices: [],
  job: {
    running: false,
    phase: '',
    message: '',
    done: 0,
    total: 0,
    error: null,
    startedAt: null,
    finishedAt: null,
  },
};

function ensureDir() {
  if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });
}

function readJsonGz(file, fallback = null) {
  try {
    if (!fs.existsSync(file)) return fallback;
    const raw = zlib.gunzipSync(fs.readFileSync(file));
    return JSON.parse(raw.toString('utf8'));
  } catch (err) {
    console.error('[store] 读取缓存失败', file, err.message);
    return fallback;
  }
}

function writeJsonGz(file, value) {
  ensureDir();
  const tmp = `${file}.tmp`;
  const buf = zlib.gzipSync(Buffer.from(JSON.stringify(value), 'utf8'), { level: 6 });
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, file);
}

function readJson(file, fallback = null) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    console.error('[store] 读取文件失败', file, err.message);
    return fallback;
  }
}

function writeJson(file, value) {
  ensureDir();
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function dayFile(date) {
  return path.join(CACHE_DIR, `day-${date}.json.gz`);
}

function saveDay(day) {
  writeJsonGz(dayFile(day.d), day);
  state.days.set(day.d, day);
}

function saveBasic(basic) {
  writeJsonGz(path.join(CACHE_DIR, 'basic.json.gz'), basic);
  state.basic = basic;
  state.basicMap = new Map(basic.map((s) => [s.code, s]));
}

function saveIndices(indices) {
  writeJsonGz(path.join(CACHE_DIR, 'indices.json.gz'), indices);
  state.indices = indices;
}

function saveMeta(meta) {
  writeJson(path.join(CACHE_DIR, 'meta.json'), meta);
  state.meta = meta;
}

function loadFromDisk() {
  state.meta = readJson(path.join(CACHE_DIR, 'meta.json'), null);
  state.basic = readJsonGz(path.join(CACHE_DIR, 'basic.json.gz'), []) || [];
  state.basicMap = new Map(state.basic.map((s) => [s.code, s]));
  state.indices = readJsonGz(path.join(CACHE_DIR, 'indices.json.gz'), []) || [];
  state.days.clear();
  const dates = state.meta?.dates || [];
  for (const d of dates) {
    const day = readJsonGz(dayFile(d), null);
    if (day) state.days.set(d, day);
  }
  // 兼容 meta 不存在但日缓存存在的场景
  if (!dates.length) {
    try {
      for (const name of fs.readdirSync(CACHE_DIR)) {
        const m = /^day-(\d{8})\.json\.gz$/.exec(name);
        if (!m) continue;
        const day = readJsonGz(path.join(CACHE_DIR, name), null);
        if (day) state.days.set(day.d, day);
      }
    } catch {
      /* ignore */
    }
  }
  state.ready = Boolean(state.meta?.latestDate && state.days.size > 0 && state.basic.length > 0);
  return state.ready;
}

function setJob(patch) {
  Object.assign(state.job, patch);
}

function resetJob() {
  state.job = {
    running: false,
    phase: '',
    message: '',
    done: 0,
    total: 0,
    error: null,
    startedAt: null,
    finishedAt: null,
  };
}

function sortedDates() {
  return [...state.days.keys()].sort();
}

function getDay(date) {
  if (date) return state.days.get(date) || null;
  const dates = sortedDates();
  return dates.length ? state.days.get(dates[dates.length - 1]) : null;
}

module.exports = {
  ROOT,
  CACHE_DIR,
  state,
  loadFromDisk,
  saveDay,
  saveBasic,
  saveIndices,
  saveMeta,
  setJob,
  resetJob,
  sortedDates,
  getDay,
  readJson,
  writeJson,
};
