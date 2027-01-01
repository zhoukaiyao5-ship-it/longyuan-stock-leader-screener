(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  const state = {
    status: null,
    dashboard: null,
    date: null,
    mode: 'emotion',
    defaults: null,
    weights: { emotion: null, trend: null, yin: null, w2s: null, pattern: null, pullback: null },
    detailCache: new Map(),
    reqId: 0,
    pollTimer: null,
    datesSig: '',
    sectorsSig: '',
    refreshWasLatest: false,
    chart: null,
    review: { data: null, loading: false, error: null, code: '' },
  };

  const WEIGHT_META = {
    emotion: [
      ['height', '连板高度'],
      ['sector', '板块地位'],
      ['seal', '封板质量'],
      ['fund', '资金动能'],
      ['liq', '流动·换手'],
      ['trend', '趋势形态'],
      ['cap', '市值弹性'],
    ],
    trend: [
      ['gain20', '20日涨幅'],
      ['gain5', '5日涨幅'],
      ['high', '新高强度'],
      ['ma', '均线结构'],
      ['fund', '资金动能'],
      ['liq', '流动·换手'],
      ['sector', '板块强度'],
      ['cap', '市值弹性'],
    ],
    yin: [
      ['flow', '区间净流入'],
      ['main', '主力流入'],
      ['streak', '连阴天数'],
      ['liq', '流动·换手'],
      ['pullback', '回撤位置'],
      ['cap', '市值弹性'],
    ],
    w2s: [
      ['reversal', '弱转强强度'],
      ['divergence', '分歧质量'],
      ['fund', '资金动能'],
      ['sector', '板块强度'],
      ['trend', '趋势形态'],
      ['recency', '时效'],
    ],
    pattern: [
      ['turn', '换手活跃'],
      ['range', '日内弹性'],
      ['low', '低位超跌'],
      ['vol', '量能变化'],
      ['ma', '均线结构'],
      ['fund', '资金特征'],
    ],
    pullback: [
      ['trend', '上升趋势'],
      ['touch', '回踩20日线'],
      ['pop', '人气活跃'],
      ['theme', '热门题材'],
      ['fund', '资金承接'],
    ],
  };

  const ICONS = {
    flame: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M12 3c1.5 4-3 5.2-3 9a3 3 0 0 0 6 0c0-1.3-.7-2.3-.7-2.3S17 11.4 17 15a5 5 0 0 1-10 0c0-5 5-6.2 5-12Z"/></svg>',
    layers: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="m12 3 8 4.5-8 4.5-8-4.5L12 3Z"/><path d="m4 12 8 4.5 8-4.5"/><path d="m4 16.5 8 4.5 8-4.5"/></svg>',
    crack: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M13 2 4 14h6l-1 8 9-12h-6l1-8Z"/></svg>',
    flag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M6 21V4"/><path d="M6 5h11l-2.5 4L17 13H6"/></svg>',
    scale: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M12 3v18M5 7h14"/><path d="m5 7-2 5a3 3 0 0 0 6 0L7 7"/><path d="m17 7-2 5a3 3 0 0 0 6 0l-2-5"/><path d="M8 21h8"/></svg>',
    coin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="8.5"/><path d="M8 9h8M8 15h8M12 7v10"/></svg>',
  };

  const SENTIMENT_DESC = {
    高潮: '情绪高潮，龙头加速；一致之后警惕分歧与兑现。',
    升温: '赚钱效应回暖，聚焦主线核心与率先晋级的品种。',
    分歧: '多空分歧加大，只做高辨识度核心，回避跟风。',
    退潮: '亏钱效应扩散，控制仓位，等待情绪冰点后的修复。',
    冰点: '情绪冰点，耐心等待新周期与率先回暖的方向。',
  };

  const FALLBACK_FILTERS = {
    minBoard: 1,
    includeBroken: false,
    excludeST: true,
    excludeNew: true,
    includeBJ: false,
    minAmount: 1,
    minTurnover: 5,
    listStage: 'all',
    minMv: 0,
    maxMv: 0,
    industry: '',
    keyword: '',
    minGain: 5,
    yinDays: 2,
    flowType: 'total',
    hotTheme: true,
    minScore: 0,
    limit: 80,
  };

  document.addEventListener('DOMContentLoaded', init);

  async function init() {
    bindEvents();
    try {
      const status = await api('/api/status');
      state.status = status;
      updateStatusChip(status);
      if (status.ready) {
        $('#boot').hidden = true;
        $('#app').hidden = false;
        await loadInitial();
        const rp = new URLSearchParams(location.search).get('review');
        if (rp) {
          openReviewModal();
          $('#reviewInput').value = rp;
          loadReview(rp);
        }
        if (status.job.running) {
          state.refreshWasLatest = true;
          showBanner(status.job);
          pollJob();
        } else if (status.job.error) {
          setTimeout(() => toast(`数据更新失败：${status.job.error}`, true), 500);
        }
      } else {
        $('#boot').hidden = false;
        if (status.job.running) pollBoot();
        else if (status.job.error) showBootError(status.job.error);
        else showBootError('本地数据不完整，请点击下方按钮重新构建。');
        renderBoot(status);
      }
    } catch (err) {
      $('#boot').hidden = false;
      showBootError(`无法连接本地服务：${err.message}`);
    }
  }

  /* ---------------- API ---------------- */

  async function api(path, options = {}) {
    const res = await fetch(path, {
      headers: { 'Content-Type': 'application/json' },
      ...options,
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error('服务返回数据异常');
    }
    if (!res.ok || json.ok === false) {
      const err = new Error(json.error || `请求失败 (${res.status})`);
      err.job = json.job;
      throw err;
    }
    return json;
  }

  /* ---------------- Initial load ---------------- */

  async function loadInitial() {
    const data = await api(`/api/dashboard?mode=${state.mode}`);
    state.defaults = data.defaults;
    state.weights.emotion = { ...data.defaults.weights.emotion };
    state.weights.trend = { ...data.defaults.weights.trend };
    state.weights.yin = { ...data.defaults.weights.yin };
    state.weights.w2s = { ...data.defaults.weights.w2s };
    state.weights.pattern = { ...data.defaults.weights.pattern };
    state.weights.pullback = { ...data.defaults.weights.pullback };
    state.date = data.date;
    populateDates(data.availableDates || []);
    populateIndustries(data.allSectors || []);
    applyDefaultControls();
    renderAll(data);
  }

  function applyDefaultControls() {
    state.mode = 'emotion';
    $$('.mode-tab').forEach((b) => {
      const on = b.dataset.mode === state.mode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    });
    $('#boardFilter').value = '1';
    $('#amountFilter').value = '1';
    $('#turnoverFilter').value = '5';
    $('#listStageFilter').value = 'all';
    $('#mvFilter').value = '';
    $('#gainFilter').value = '5';
    $('#yinDaysFilter').value = '2';
    $('#flowTypeFilter').value = 'total';
    $('#industryFilter').value = '';
    $('#keywordInput').value = '';
    setToggle('toggleST', true);
    setToggle('toggleBroken', false);
    setToggle('toggleBJ', false);
    syncModeUI(false);
  }

  /* ---------------- Status / jobs ---------------- */

  function updateStatusChip(status) {
    const chip = $('#statusChip');
    const text = $('#statusText');
    if (!status) return;
    const job = status.job || {};
    chip.classList.remove('warn', 'error');
    if (job.running) {
      chip.classList.add('warn');
      text.textContent = '数据更新中…';
    } else if (job.error && !status.hasData) {
      chip.classList.add('error');
      text.textContent = '数据异常';
    } else if (status.hasData) {
      text.textContent = `数据就绪 · ${status.latestDate ? fmtDate(status.latestDate) : '本地缓存'}`;
      if (status.builtAt) {
        chip.title = `构建完成：${fmtDateTime(status.builtAt)}`;
      }
    } else {
      text.textContent = '暂无数据';
    }
  }

  function renderBoot(status) {
    const job = status?.job || {};
    const pct = job.total ? Math.min(100, Math.round((job.done / job.total) * 100)) : job.running ? 4 : 0;
    $('#bootBar').style.width = `${Math.max(pct, 3)}%`;
    if (job.error) {
      $('#bootMsg').textContent = '';
      showBootError(job.error);
    } else if (job.running) {
      $('#bootMsg').textContent = `${job.phase || '构建'} · ${job.message || '正在拉取行情…'}${
        job.total ? `（${job.done}/${job.total}）` : ''
      }`;
    } else if (status?.hasData) {
      $('#bootMsg').textContent = '数据就绪';
    }
  }

  function showBootError(msg) {
    $('#bootErrorMsg').textContent = msg;
    $('#bootError').hidden = false;
  }

  async function pollBoot() {
    clearInterval(state.pollTimer);
    const tick = async () => {
      try {
        const status = await api('/api/status');
        state.status = status;
        updateStatusChip(status);
        renderBoot(status);
        if (!status.job.running) {
          clearInterval(state.pollTimer);
          state.pollTimer = null;
          if (status.ready) {
            $('#boot').hidden = true;
            $('#app').hidden = false;
            await loadInitial();
            if (status.job.error) {
              showBanner(status.job);
              setTimeout(() => toast(`数据更新失败：${status.job.error}`, true), 600);
            }
          } else {
            showBootError(status.job.error || '数据构建未完成，请检查 Token 与网络。');
          }
        }
      } catch (err) {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
        showBootError(`读取构建状态失败：${err.message}`);
      }
    };
    state.pollTimer = setInterval(tick, 1400);
    tick();
  }

  function showBanner(job) {
    $('#updateBanner').hidden = false;
    renderJob(job);
  }

  function renderJob(job) {
    const pct = job?.total ? Math.min(100, Math.round((job.done / job.total) * 100)) : job?.running ? 3 : 100;
    $('#updateBar').style.width = `${job?.running ? Math.max(3, pct) : 100}%`;
    if (!job) return;
    if (job.error) $('#updateText').textContent = `更新失败：${job.error}`;
    else if (job.running) {
      $('#updateText').textContent = `${job.phase || '更新'} · ${job.message || ''}${job.total ? `（${job.done}/${job.total}）` : ''}`;
    } else $('#updateText').textContent = '数据已更新';
  }

  function pollJob() {
    clearInterval(state.pollTimer);
    const tick = async () => {
      try {
        const status = await api('/api/status');
        state.status = status;
        updateStatusChip(status);
        if (status.job.running) {
          renderJob(status.job);
          return;
        }
        clearInterval(state.pollTimer);
        state.pollTimer = null;
        $('#updateBanner').hidden = true;
        if (status.job.error) {
          toast(`数据更新失败：${status.job.error}`, true);
          return;
        }
        toast('行情数据已更新');
        state.detailCache.clear();
        if (state.refreshWasLatest) state.date = null;
        await applyScreen();
        if (state.date === status.latestDate) state.refreshWasLatest = true;
      } catch (err) {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
        $('#updateBanner').hidden = true;
        toast(`更新状态读取失败：${err.message}`, true);
      }
    };
    state.pollTimer = setInterval(tick, 1300);
  }

  async function handleRefresh() {
    if (state.status?.job?.running) {
      showBanner(state.status.job);
      pollJob();
      toast('数据更新正在进行中');
      return;
    }
    state.refreshWasLatest = !state.date || state.date === state.status?.latestDate;
    try {
      const r = await api('/api/refresh', { method: 'POST', body: '{}' });
      if (!r.started) {
        toast('更新已在进行中');
      } else {
        toast('已开始拉取最新行情');
      }
      showBanner(r.job || { running: true, phase: '准备', message: '正在连接数据源…', done: 0, total: 0 });
      if (state.status) {
        state.status.job = { ...(r.job || {}), running: true };
        updateStatusChip(state.status);
      }
      pollJob();
    } catch (err) {
      toast(`刷新失败：${err.message}`, true);
    }
  }

  /* ---------------- Screening ---------------- */

  function readFilters() {
    const f = { ...FALLBACK_FILTERS };
    f.minBoard = Number($('#boardFilter').value || 1);
    f.minAmount = Number($('#amountFilter').value || 1);
    f.minTurnover = Number($('#turnoverFilter').value || 0);
    f.listStage = $('#listStageFilter').value || 'all';
    f.minGain = Number($('#gainFilter').value || 5);
    f.yinDays = Number($('#yinDaysFilter').value || 2);
    f.flowType = $('#flowTypeFilter').value || 'total';
    f.hotTheme = $('#hotThemeFilter').value !== '0';
    f.industry = $('#industryFilter').value || '';
    f.keyword = $('#keywordInput').value.trim();
    f.includeBroken = $('#toggleBroken').classList.contains('active');
    f.excludeST = $('#toggleST').classList.contains('active');
    f.includeBJ = $('#toggleBJ').classList.contains('active');
    const mv = $('#mvFilter').value;
    if (mv) {
      const [minMv, maxMv] = mv.split('-').map(Number);
      f.minMv = minMv;
      f.maxMv = maxMv;
    } else {
      f.minMv = 0;
      f.maxMv = 0;
    }
    return f;
  }

  async function applyScreen() {
    const rid = ++state.reqId;
    setListLoading(true);
    try {
      const body = {
        date: state.date || undefined,
        mode: state.mode,
        filters: readFilters(),
        weights: state.weights[state.mode] || undefined,
        limit: 80,
      };
      const data = await api('/api/screen', { method: 'POST', body: JSON.stringify(body) });
      if (rid !== state.reqId) return;
      renderAll(data);
    } catch (err) {
      if (rid === state.reqId) toast(err.message, true);
    } finally {
      if (rid === state.reqId) setListLoading(false);
    }
  }

  function setListLoading(on) {
    $('#listLoading').hidden = !on;
    $('#stockList').style.opacity = on ? '0.45' : '1';
  }

  /* ---------------- Render all ---------------- */

  function renderAll(data) {
    if (!data) return;
    state.dashboard = data;
    state.date = data.date;
    if (data.defaults) state.defaults = data.defaults;
    if (!state.weights.emotion && data.defaults) state.weights.emotion = { ...data.defaults.weights.emotion };
    if (!state.weights.trend && data.defaults) state.weights.trend = { ...data.defaults.weights.trend };
    if (!state.weights.pattern && data.defaults?.weights?.pattern) {
      state.weights.pattern = { ...data.defaults.weights.pattern };
    }
    if (!state.weights.pullback && data.defaults?.weights?.pullback) {
      state.weights.pullback = { ...data.defaults.weights.pullback };
    }

    populateDates(data.availableDates || []);
    populateIndustries(data.allSectors || []);
    $('#dateSelect').value = data.date;

    renderHeader(data);
    renderGauge(data.market);
    renderStats(data.market);
    renderSectors(data.sectors || []);
    renderLadder(data.market);
    renderTableHead();
    renderRows(data.stocks || []);
    renderResultMeta(data);
    renderLeaderRolePanel(data);
    renderPatternPanel(data);
    renderPullbackPanel(data);
    renderWeightPanel();

    if (state.status && !state.status.job?.running) {
      state.status.latestDate = data.latestDate || data.date;
      state.status.builtAt = data.builtAt;
      updateStatusChip(state.status);
    }
  }

  function renderHeader(data) {
    const date = data.date;
    $('#marketDate').textContent = date ? `${formatCnDate(date)} · ${weekday(date)} · 收盘` : '—';
    if (data.builtAt) {
      $('#statusText').textContent = state.status?.job?.running
        ? '数据更新中…'
        : `数据就绪 · ${data.latestDate ? fmtDate(data.latestDate) : fmtDate(date)}`;
      $('#statusChip').title = `最近构建：${fmtDateTime(data.builtAt)}`;
    }
    $('#footerMeta').textContent = data.builtAt ? `DATA BY TUSHARE PRO · 更新于 ${fmtDateTime(data.builtAt)}` : 'DATA BY TUSHARE PRO';
  }

  function renderGauge(market) {
    if (!market) return;
    const score = Number(market.sentiment) || 0;
    const label = market.label || '—';
    const labelEl = $('#sentimentLabel');
    labelEl.textContent = label;
    labelEl.className = 'sentiment-label' + (label === '高潮' ? ' hot' : label === '冰点' || label === '退潮' ? ' cold' : '');
    $('#sentimentDesc').textContent = SENTIMENT_DESC[label] || '—';

    const cx = 132;
    const cy = 120;
    const r = 84;
    const start = 150;
    const end = 390;
    const polar = (angle) => {
      const rad = (angle * Math.PI) / 180;
      return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
    };
    const p0 = polar(start);
    const p1 = polar(end);
    const fullPath = `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} A ${r} ${r} 0 1 1 ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
    const ticks = [start, start + (end - start) / 4, start + (end - start) / 2, start + ((end - start) * 3) / 4, end]
      .map((a) => {
        const p = polar(a);
        const q = {
          x: cx + (r - 12) * Math.cos((a * Math.PI) / 180),
          y: cy + (r - 12) * Math.sin((a * Math.PI) / 180),
        };
        return `<line x1="${q.x.toFixed(1)}" y1="${q.y.toFixed(1)}" x2="${p.x.toFixed(1)}" y2="${p.y.toFixed(
          1,
        )}" stroke="rgba(139,152,172,.22)" stroke-width="1"/>`;
      })
      .join('');

    $('#gaugeWrap').innerHTML = `
      <svg viewBox="0 0 264 176" aria-label="市场情绪 ${score} 分">
        <defs>
          <linearGradient id="sentGrad" x1="0" y1="1" x2="1" y2="0">
            <stop offset="0%" stop-color="#58c8ff"/>
            <stop offset="52%" stop-color="#f0c46a"/>
            <stop offset="100%" stop-color="#ff4d63"/>
          </linearGradient>
        </defs>
        ${ticks}
        <path d="${fullPath}" fill="none" stroke="#182232" stroke-width="11" stroke-linecap="round"/>
        <path d="${fullPath}" fill="none" stroke="url(#sentGrad)" stroke-width="11" stroke-linecap="round"
          pathLength="100" stroke-dasharray="${Math.max(score, 1)} 100" style="filter: drop-shadow(0 0 8px rgba(240,196,106,.22))"/>
        <text x="${cx}" y="64" text-anchor="middle" fill="#5e6b7f" font-size="8" letter-spacing="3">SENTIMENT</text>
        <text x="${cx}" y="108" text-anchor="middle" fill="#f4ead3" font-size="42" font-family="Bahnschrift, Consolas, monospace">${score}</text>
        <text x="${cx}" y="133" text-anchor="middle" fill="#f0c46a" font-size="10.5" letter-spacing="4">${label}</text>
      </svg>`;

    const indices = market.indices || [];
    $('#indexRow').innerHTML = indices
      .map(
        (i) => `<div class="index-item">
          <span>${esc(i.name)}</span>
          <b class="${pctClass(i.pct)}">${i.value != null ? Number(i.value).toFixed(2) : '—'} <em style="font-style:normal;font-size:9.5px">${fmtPct(
          i.pct,
        )}</em></b>
        </div>`,
      )
      .join('');
  }

  function renderStats(market) {
    if (!market) return;
    const board2 = Math.max(0, market.limitUp - (market.boardCounts?.['1'] || 0));
    const brokenRate = market.limitUp + market.broken > 0 ? (market.broken / (market.limitUp + market.broken)) * 100 : 0;
    const upRatio = market.up + market.down > 0 ? (market.up / (market.up + market.down)) * 100 : 0;
    const bigAmount = market.totalAmountYi >= 10000;
    const amountText = bigAmount
      ? `${(market.totalAmountYi / 10000).toFixed(2)}<small>万亿</small>`
      : `${Math.round(market.totalAmountYi).toLocaleString('zh-CN')}<small>亿</small>`;

    const cards = [
      {
        icon: ICONS.flame,
        label: '涨停家数',
        value: `${market.limitUp}<small>家</small>`,
        sub: `封板率 <b>${market.sealRate}%</b>`,
        cls: 'red-glow',
        color: 'up',
      },
      {
        icon: ICONS.layers,
        label: '连板家数',
        value: `${board2}<small>家</small>`,
        sub: `2板及以上 · 最高 <b>${market.maxBoard}板</b>`,
        cls: 'gold-glow',
        color: 'accent',
      },
      {
        icon: ICONS.crack,
        label: '炸板家数',
        value: `${market.broken}<small>家</small>`,
        sub: `炸板率 <b>${brokenRate.toFixed(1)}%</b>`,
        cls: '',
        color: 'muted',
      },
      {
        icon: ICONS.flag,
        label: '市场高度',
        value: `${market.maxBoard}<small>板</small>`,
        sub: `连板梯队 <b>${market.ladder?.length || 0} 层</b>`,
        cls: '',
        color: 'accent',
      },
      {
        icon: ICONS.scale,
        label: '涨跌家数',
        value: `${market.up}<small>/ ${market.down}</small>`,
        sub: `上涨占比 <b>${upRatio.toFixed(1)}%</b>`,
        cls: '',
        color: market.up >= market.down ? 'up' : 'down',
      },
      {
        icon: ICONS.coin,
        label: '两市成交',
        value: amountText,
        sub: `全市场成交额 · 沪深京`,
        cls: '',
        color: 'cyan',
      },
    ];

    $('#statsGrid').innerHTML = cards
      .map(
        (c) => `<article class="stat-card ${c.cls}">
          <div class="stat-top">
            <span class="stat-label">${c.label}</span>
            <span class="stat-icon">${c.icon}</span>
          </div>
          <div class="stat-value ${c.color}">${c.value}</div>
          <div class="stat-sub">${c.sub}</div>
        </article>`,
      )
      .join('');
  }

  function renderSectors(sectors) {
    const list = sectors.slice(0, 8);
    const active = $('#industryFilter')?.value || '';
    if (!list.length) {
      $('#sectorList').innerHTML = '<div class="empty-mini">暂无板块数据</div>';
      return;
    }
    $('#sectorList').innerHTML = list
      .map(
        (s, i) => `<div class="sector-row" data-industry="${escAttr(s.name)}" title="${escAttr(
          `${s.name} · ${s.limitUpCount}家涨停 · 上涨占比${s.upRatio}%`,
        )}" style="${active === s.name ? 'background:rgba(240,196,106,.05)' : ''}">
          <span class="s-rank">${String(i + 1).padStart(2, '0')}</span>
          <div class="s-main">
            <div class="s-name"><b>${esc(s.name)}</b><em>${s.limitUpCount} 涨停</em></div>
            <div class="heat-bar"><i style="width:${clamp(s.heat, 5, 100)}%"></i></div>
          </div>
          <div class="s-meta">
            <div class="s-leader">${s.leader ? esc(s.leader.name) : '—'}</div>
            <div class="s-pct ${pctClass(s.leader ? s.leader.pct : s.avgPct)}">${fmtPct(s.leader ? s.leader.pct : s.avgPct)}</div>
          </div>
        </div>`,
      )
      .join('');
  }

  function renderLadder(market) {
    if (!market) return;
    const levels = market.ladder || [];
    $('#ladderCount').textContent = `${market.limitUp} 只封板`;
    if (!levels.length) {
      $('#ladderList').innerHTML = '<div class="empty-mini">今日暂无连板梯队</div>';
      return;
    }
    $('#ladderList').innerHTML = levels
      .map((lv) => {
        const shown = lv.stocks.slice(0, 8);
        const rest = lv.count - shown.length;
        return `<div class="ladder-level">
          <span class="level-badge">${lv.board}板</span>
          <div class="level-stocks">
            ${shown
              .map(
                (s) => `<button class="l-stock" data-code="${escAttr(s.code)}">${esc(s.name)}<em class="${pctClass(
                  s.pct,
                )}">${fmtPct(s.pct)}</em></button>`,
              )
              .join('')}
            ${rest > 0 ? `<span class="l-stock" style="cursor:default;color:var(--muted-2)">+${rest}</span>` : ''}
          </div>
        </div>`;
      })
      .join('');
  }

  function renderTableHead() {
    const isTrend = state.mode === 'trend';
    const isYin = state.mode === 'yin';
    const isW2S = state.mode === 'w2s';
    const isPattern = state.mode === 'pattern';
    const isPullback = state.mode === 'pullback';
    const cols = isPullback
      ? ['排名', '股票', '回踩评分', '回踩特征', '现价 / 涨幅', '成交额 / 换手', '主力净额', '所属板块', '龙头信号']
      : isPattern
      ? ['排名', '股票', '形态评分', '形态特征', '现价 / 涨幅', '成交额 / 换手', '主力净额', '所属板块', '龙头信号']
      : isW2S
      ? ['排名', '股票', '转强评分', '分歧→转强', '现价 / 涨幅', '成交额 / 换手', '主力净额', '题材 / 板块', '龙头信号']
      : isYin
        ? ['排名', '股票', '吸筹评分', '连阴', '现价 / 涨幅', '成交额 / 换手', '区间净流入', '所属板块', '龙头信号']
        : isTrend
          ? ['排名', '股票', '龙头评分', '20日涨幅', '现价 / 涨幅', '成交额 / 换手', '5日主力', '所属板块', '龙头信号']
          : ['排名', '股票', '龙头评分', '连板', '现价 / 涨幅', '成交额 / 换手', '主力净额', '所属板块', '龙头信号'];
    $('#tableHead').innerHTML = cols
      .map((c, i) => {
        const cls = [
          i === 0 ? 'th-center' : '',
          i === 2 ? 'th-score' : '',
          i === 3 ? 'th-center' : '',
          [4, 5, 6, 7].includes(i) ? 'th-right' : '',
          i === 7 ? 'th-sector' : '',
        ].filter(Boolean).join(' ');
        return `<span class="${cls}">${c}</span>`;
      })
      .join('');
  }

  function renderRows(stocks) {
    const listEl = $('#stockList');
    if (!stocks.length) {
      listEl.innerHTML = '';
      const emptyText = $('#emptyState p');
      if (state.mode === 'pullback') {
        emptyText.textContent =
          '当前最热门行业中，没有同时满足“上升趋势、刚好回踩20日线、人气活跃”的股票；可换日期、把换手率下限降到 3% 以下（或不限），或放宽成交额过滤。';
      } else if (state.mode === 'pattern') {
        emptyText.textContent = '当前没有满足“首板前 10 日形态接近龙头启动前形态”的股票；可换日期、放宽换手/成交额过滤，或下调最低成交额。';
      } else if (state.mode === 'w2s') {
        const hot = $('#hotThemeFilter').value !== '0';
        emptyText.textContent = hot
          ? '当前没有满足“分歧后弱转强、距转强 0–3 日、且属于热门题材”的股票；可切换「不限题材」或放宽成交额/换手过滤。'
          : '当前没有满足“分歧后弱转强、且距转强 0–3 日”的股票，可换日期或放宽成交额/换手过滤。';
      } else if (state.mode === 'yin') {
        emptyText.textContent = '当前没有同时满足连续阴线与资金净流入的股票，可减少连阴天数或切换资金口径。';
      } else if (state.mode === 'emotion' && $('#listStageFilter')?.value === 'subnew') {
        emptyText.textContent = '今日涨停股中没有符合条件次新股；可切换到「趋势龙头」查看次新强势股，或放宽筛选条件。';
      } else {
        emptyText.textContent = '当前筛选条件下没有符合的标的';
      }
      $('#emptyState').hidden = false;
      return;
    }
    $('#emptyState').hidden = true;
    listEl.innerHTML = stocks.map((s, i) => rowHTML(s, i)).join('');
  }

  function rowHTML(s, index) {
    const rankCls = index === 0 ? 'top1' : index === 1 ? 'top2' : index === 2 ? 'top3' : '';
    const pct = pctClass(s.pct);
    const boardCls = badgeClass(s);
    const marketCls = marketPillClass(s.market);
    const isTrend = state.mode === 'trend';
    const isYin = state.mode === 'yin';
    const isW2S = state.mode === 'w2s';
    const isPattern = state.mode === 'pattern';
    const isPullback = state.mode === 'pullback';
    const yinFlow = isYin ? $('#flowTypeFilter')?.value || 'total' : 'total';
    const flags = (s.flags || []).length
      ? s.flags
          .map(
            (f) => `<span class="flag flag-${f.type}"${
              f.type === 'hotmoney'
                ? ' title="基于龙虎榜买方席位识别，非官方认定，仅供参考"'
                : f.type === 'hotmoney-exit'
                  ? ' title="基于龙虎榜卖方席位识别，非官方认定，仅供参考"'
                  : ''
            }>${esc(f.text)}</span>`,
          )
          .join('')
      : `<span class="flag">${esc(
          s.sectorRank === 1 ? '板块首位' : s.sealed ? '封板' : s.highDist != null && s.highDist >= -1 ? '强势新高' : '—',
        )}</span>`;
    const fundToday = s.mainNetYi != null ? fmtSignedNum(s.mainNetYi, '亿') : '—';
    const fund5 = s.mainNet5Yi != null ? fmtSignedNum(s.mainNet5Yi, '亿') : '—';
    const yinMain = s.yin?.mainNetYi;
    const yinTotal = s.yin?.netMFYi;
    const yinPrimary = yinFlow === 'main' ? yinMain : yinTotal;
    const yinSecondary = yinFlow === 'main' ? yinTotal : yinMain;
    const fundCls = pctClass(isYin ? yinPrimary : isTrend ? s.mainNet5Yi : s.mainNetYi);
    const fundValue = isYin
      ? yinPrimary != null
        ? fmtSignedYi(yinPrimary)
        : '—'
      : isTrend
        ? fund5
        : fundToday;
    const fundSub = isYin
      ? `${yinFlow === 'main' ? '总' : '主'} ${yinSecondary != null ? fmtSignedYi(yinSecondary) : '—'}`
      : isTrend
        ? `今日 ${fundToday}`
        : `5日 ${fund5}`;
    const amountValue = fmtYi(s.amountYi);
    const amountSub = `换手 <span class="${s.turnover != null && s.turnover >= 15 ? 'accent' : ''}">${
      s.turnover != null ? s.turnover.toFixed(1) : '—'
    }</span>%`;
    const col4 = isPullback
      ? `<span class="board-badge pullback">回踩20日线</span>
         <div class="sub-num">距MA20 ${s.pullback?.distMa20 != null ? `${s.pullback.distMa20 >= 0 ? '+' : ''}${s.pullback.distMa20}%` : '—'} · 20日 ${
           s.gain20 != null ? fmtPct(s.gain20) : '—'
         }</div>`
      : isPattern
      ? `<span class="board-badge pattern">启动形态</span>
         <div class="sub-num">今换 ${s.turnover ?? '—'}% · 今振 ${s.pattern?.todayRange ?? '—'}%</div>`
      : isW2S
      ? `<span class="board-badge w2s">弱转强</span>
         <div class="sub-num">${s.w2s?.daysSince === 0 ? '今日转强' : `D-${s.w2s?.daysSince ?? '—'} · +${s.w2s?.reversalPct ?? '—'}%`}</div>`
      : isYin
        ? `<span class="board-badge yin">${s.yin?.days ?? 0}连阴</span>
           <div class="sub-num ${pctClass(s.yin?.cumPct)}">${fmtPct(s.yin?.cumPct)}</div>`
        : isTrend
          ? `<div class="big-num ${pctClass(s.gain20)}">${fmtPct(s.gain20)}</div>
             <div class="sub-num">20日涨幅</div>`
          : `<span class="board-badge ${boardCls}">${esc(s.boardLabel)}</span>`;

    return `<article class="stock-row" data-code="${escAttr(s.code)}" tabindex="0" role="button"
      aria-label="${escAttr(`${s.name}，${isPullback ? '回踩评分' : isPattern ? '形态评分' : isW2S ? '转强评分' : isYin ? '吸筹评分' : '龙头评分'} ${s.score}`)}" style="animation-delay:${Math.min(
      index * 18,
      260,
    )}ms" title="${escAttr((s.reasons || []).join('；'))}">
      <div class="c-rank"><span class="rank-num ${rankCls}">${index + 1}</span></div>
      <div class="c-stock">
        <div class="c-name">${esc(s.name)}</div>
        <div class="c-code">${esc(s.code)}<span class="pill ${marketCls}">${esc(s.market)}</span><span>${esc(
      s.industry,
    )}</span>${
      s.role
        ? `<span class="pill role-pill role-${escAttr(s.role)}" title="${escAttr(s.roleReason || '')}">${esc(s.roleLabel)}${
            s.roleRank > 1 ? ` #${s.roleRank}` : ''
          }</span>`
        : ''
    }${
      isW2S && s.themeHot
        ? `<span class="pill theme" title="板块涨停≥2家或板块热度≥70">热门题材</span>`
        : ''
    }</div>
      </div>
      <div class="c-score">
        <div class="score-line"><span class="score-num">${s.score.toFixed(1)}</span><span class="grade grade-${
      s.grade
    }">${s.grade}</span></div>
        <div class="score-bar"><i style="width:${clamp(s.score, 0, 100)}%"></i></div>
      </div>
      <div class="c-metrics">
        <div class="c-board">${col4}</div>
        <div class="c-price">
          <div class="big-num">${s.close != null ? Number(s.close).toFixed(2) : '—'}</div>
          <div class="pct ${pct}">${fmtPct(s.pct)}</div>
        </div>
        <div class="c-amt">
          <div class="big-num">${amountValue}</div>
          <div class="sub-num">${amountSub}</div>
        </div>
        <div class="c-fund">
          <div class="big-num ${fundCls}">${fundValue}</div>
          <div class="sub-num">${fundSub}</div>
        </div>
      </div>
      <div class="c-sector">
        ${
          isW2S
            ? `<div class="sector-name ${s.themeHot ? 'theme-name' : ''}">${
                s.themeHot ? '热门 · ' : ''
              }${esc(s.industry)}</div>
               <div class="sector-rank ${s.themeHot ? '' : 'dim'}">${
                 s.themeHot
                   ? `热度 ${s.themeHeat ?? '—'} · ${s.themeLimitUp || 0}家涨停`
                   : `非热门 · 热度 ${s.themeHeat ?? '—'}`
               }</div>`
            : `<div class="sector-name">${esc(s.industry)}</div>
               <div class="sector-rank ${s.sectorRank ? '' : 'dim'}">${
                 s.sectorRank ? `板块 #${s.sectorRank} · ${s.sectorLimitUp || 0}家涨停` : `${s.sectorLimitUp || 0}家涨停`
               }</div>`
        }
      </div>
      <div class="c-flags">${flags}</div>
    </article>`;
  }

  function renderResultMeta(data) {
    const c = data.counts || {};
    const modeName =
      state.mode === 'trend'
        ? '趋势候选'
        : state.mode === 'yin'
          ? '阴线吸筹候选'
          : state.mode === 'w2s'
            ? '弱转强候选'
            : state.mode === 'pattern'
              ? '启动形态候选'
              : state.mode === 'pullback'
                ? '人气回踩候选'
                : '情绪候选';
    let text =
      state.mode === 'pattern'
        ? `启动形态 · 扫描 <b class="accent">${c.candidates || 0}</b> 只 · 命中 <b class="accent">${c.matched || 0}</b> 只`
        : `${modeName} <b class="accent">${c.candidates || 0}</b> 只 · 命中 <b class="accent">${c.matched || 0}</b> 只`;
    if (c.matched > (c.returned || 0)) text += ` · 展示前 ${c.returned}`;
    const industry = $('#industryFilter').value;
    const turnoverMin = Number($('#turnoverFilter').value || 0);
    const listStage = $('#listStageFilter').value;
    if (industry) text += `<span class="filter-chip" data-clear="industry">${esc(industry)} ×</span>`;
    if (turnoverMin > 0) {
      text += `<span class="filter-chip" data-clear="turnover">换手 ≥ ${turnoverMin}% ×</span>`;
    }
    if (listStage === 'subnew') text += `<span class="filter-chip" data-clear="listStage">次新股 60–365天 ×</span>`;
    if (listStage === 'old') text += `<span class="filter-chip" data-clear="listStage">老股 &gt;1年 ×</span>`;
    if (state.mode === 'emotion' && $('#toggleBroken').classList.contains('active')) {
      text += `<span class="filter-chip" data-clear="broken">含炸板 ×</span>`;
    }
    if ($('#toggleBJ').classList.contains('active')) text += `<span class="filter-chip" data-clear="bj">含北交所 ×</span>`;
    const hotOn = state.mode === 'w2s' && $('#hotThemeFilter').value !== '0';
    if (hotOn) {
      if (c.themeApplied) {
        const cut = Number(c.themeExcluded) > 0 ? ` 剔除${c.themeExcluded}` : '';
        text += `<span class="filter-chip" data-clear="hotTheme" title="板块涨停≥2家，或板块热度≥70">热门题材${cut} ×</span>`;
      } else {
        text += `<span class="filter-chip" title="题材数据暂不可用，本次未按题材过滤">题材数据不可用</span>`;
      }
    }
    $('#resultMeta').innerHTML = text;
    const seatNote = data.seatsAvailable === false ? ' · 席位明细待发布' : '';
    const tm = data.themeMeta;
    let themeNote = '';
    if (hotOn) {
      if (tm?.available) themeNote = ' · 题材口径：行业热度（涨停≥2或热度≥70）';
      else if (tm && !tm.available) themeNote = ' · 题材数据不可用，未过滤';
    }
    $('#dataMeta').textContent = data.builtAt
      ? `${fmtDate(data.date)} 收盘 · ${fmtDateTime(data.builtAt)} 更新 · 缓存 ${(data.availableDates || []).length} 个交易日${seatNote}${themeNote}`
      : `${fmtDate(data.date)} 收盘${seatNote}${themeNote}`;
  }

  function renderLeaderRolePanel(data) {
    const panel = $('#leaderRolePanel');
    const roles = data?.leaderRoles;
    const show = state.mode === 'emotion' && Boolean(roles);
    panel.hidden = !show;
    if (!show) return;
    const list = (x) => (x ? [x] : []);
    const cards = [
      { key: 'first', title: '第一龙头', items: list(roles.first) },
      { key: 'second', title: '第二龙头', items: list(roles.second) },
      { key: 'core', title: '中军', items: roles.core || [] },
      { key: 'follow', title: '跟涨', items: roles.follow || [] },
    ];
    $('#roleMeta').textContent = `样本 ${roles.total || 0} 只涨停/炸板 · 第一/第二龙头各 1 只 · 中军 ${(roles.core || []).length} 只`;
    $('#roleGrid').innerHTML = cards
      .map(
        (c) => `<div class="role-card ${c.key}">
          <div class="role-card-head"><b>${c.title}</b><span>${c.items.length ? `${c.items.length} 只` : '暂无'}</span></div>
          <div class="role-items">${
            c.items.length
              ? c.items
                  .map(
                    (x) => `<button class="role-item" data-code="${escAttr(x.code)}" title="${escAttr(x.roleReason || '')}">
                      <span class="ri-name">${esc(x.name)}</span>
                      <em>${esc(x.boardLabel)}</em>
                      <strong>${Number(x.score).toFixed(1)}</strong>
                      ${x.roleRank > 1 ? `<small>#${x.roleRank}</small>` : ''}
                    </button>`,
                  )
                  .join('')
              : '<span class="role-empty">—</span>'
          }</div>
        </div>`,
      )
      .join('');
  }

  function renderPatternPanel(data) {
    const panel = $('#patternPanel');
    const meta = data?.patternMeta;
    const show = state.mode === 'pattern' && Boolean(meta);
    panel.hidden = !show;
    if (!show) return;
    const st = meta.stats || {};
    const med = (key, mul = 1, suffix = '', digits = 1) => {
      const s = st[key];
      if (!s || s.median == null) return '—';
      return `${(Number(s.median) * mul).toFixed(digits)}${suffix}`;
    };
    const cards = [
      ['平均振幅', med('amp10', 1, '%'), '10日 (高-低)/昨收'],
      ['日波动', med('retStd', 1, '%'), '10日涨跌幅标准差'],
      ['后5/前5量能', med('volRatio', 1, '', 2), '1 = 持平，<1 缩量'],
      ['均线粘合', med('maDisp', 1, '%'), 'MA5/10/20 离散度'],
      ['距60日高', med('highDist', 1, '%'), '启动前位置'],
      ['区间位置', med('rangePos', 100, '%'), '60日高低区间'],
      ['5日主力占比', med('main5Ratio', 100, '%', 2), '净额 / 成交额'],
      ['小实体占比', med('smallBodyRatio', 100, '%', 0), '实体≤2% 且涨跌≤3.5%'],
    ];
    $('#patternProfileMeta').textContent = `${
      meta.fallback ? '样本不足，使用默认阈值' : `样本 ${meta.sampleCount} 次`
    } · ${meta.stockCount} 只龙头 · ${fmtDate(meta.dateStart)}–${fmtDate(meta.dateEnd)} · 模型 ${
      meta.model?.version || 'v2'
    }`;
    $('#patternStats').innerHTML = cards
      .map(
        ([label, value, sub]) => `<div class="pattern-stat"><span>${label}</span><b>${esc(value)}</b><em>${esc(
          sub,
        )}</em></div>`,
      )
      .join('');
    const v = meta.model?.validation;
    const note = $('#patternNote');
    if (note) {
      note.textContent = `样本中位仅用于描述龙头启动前特征；v2 评分改为横截面百分位，权重按「未来 10 日走出 3 连板」的区分度校准。${
        v
          ? `2026-12-25 缓存校验：${v.rows} 个股票日 / ${v.positives} 次 3 连板，AUC ${v.aucAll}（样本外 ${v.aucTest}）；评分 ≥75 组 3 连板率约为基准的 ${v.score75Lift} 倍。`
          : ''
      }样本仅 60 个交易日，仍需更长周期验证。`;
    }
  }

  function renderPullbackPanel(data) {
    const panel = $('#pullbackPanel');
    const meta = data?.pullbackMeta;
    const show = state.mode === 'pullback' && Boolean(meta);
    panel.hidden = !show;
    if (!show) return;
    const themes = meta.hotThemes || [];
    $('#pullbackMeta').textContent = `热度前 ${meta.topN} · ${themes.length} 个行业 · ${fmtDate(data.date)}`;
    $('#pullbackHot').innerHTML = themes
      .map(
        (t) => `<span class="hot-theme-chip ${t.rank <= 3 ? 'top' : ''}">
          <b>${t.rank}</b>${esc(t.name)}
          <em>${t.limitUp}涨停 · 热度 ${t.heat} · 上涨${t.upRatio}%</em>
        </span>`,
      )
      .join('');
  }

  /* ---------------- Weight panel ---------------- */

  function toggleWeightPanel(force) {
    const panel = $('#weightPanel');
    const show = typeof force === 'boolean' ? force : panel.hidden;
    panel.hidden = !show;
    $('#weightsBtn').classList.toggle('btn-ghost', true);
    if (show) renderWeightPanel();
  }

  function renderWeightPanel() {
    const panel = $('#weightPanel');
    if (!panel || panel.hidden) return;
    const meta = WEIGHT_META[state.mode];
    const values = state.weights[state.mode] || (state.defaults ? state.defaults.weights[state.mode] : {});
    $('#weightGrid').innerHTML = meta
      .map(([key, label]) => {
        const v = Number(values[key] ?? 0);
        return `<div class="weight-item">
          <span class="weight-label">${label}</span>
          <input class="weight-slider" type="range" min="0" max="40" step="1" value="${v}" data-key="${key}" aria-label="${label}权重"/>
          <span class="weight-val">${v}</span>
        </div>`;
      })
      .join('');
  }

  /* ---------------- Mode ---------------- */

  function syncModeUI(apply = true) {
    $$('.mode-tab').forEach((b) => {
      const on = b.dataset.mode === state.mode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    });
    const isTrend = state.mode === 'trend';
    const isYin = state.mode === 'yin';
    const isW2S = state.mode === 'w2s';
    const isPattern = state.mode === 'pattern';
    const isPullback = state.mode === 'pullback';
    const isEmotion = state.mode === 'emotion';
    $('#boardFilterLabel').parentElement.hidden = !isEmotion;
    $('#toggleBroken').hidden = !isEmotion;
    $('.gain-field').hidden = !isTrend;
    $$('.yin-field').forEach((el) => {
      el.hidden = !isYin;
    });
    $$('.hot-field').forEach((el) => {
      el.hidden = !isW2S;
    });
    $('#patternPanel').hidden = !isPattern || !state.dashboard?.patternMeta;
    $('#pullbackPanel').hidden = !isPullback || !state.dashboard?.pullbackMeta;
    $('#leaderRolePanel').hidden = !isEmotion || !state.dashboard?.leaderRoles;
    $('#boardTitle').textContent = isPullback
      ? '人气回踩榜'
      : isPattern
      ? '启动形态榜'
      : isW2S
        ? '弱转强榜'
        : isYin
          ? '阴线吸筹榜'
          : isTrend
            ? '趋势龙头榜'
            : '情绪龙头榜';
    $('#boardSub').textContent = isPullback
      ? '当下最热门题材 · 上升趋势 · 刚好回踩20日线 · 人气活跃'
      : isPattern
      ? '低位超跌 · 换手/日内弹性活跃 · 按未来3连板校准的启动分排序'
      : isW2S
      ? '分歧洗盘 → 弱转强确认 · 热门题材（行业热度） · 按转强评分排序'
      : isYin
        ? '连续阴线 · 资金逆势净流入 · 按吸筹评分排序'
        : isTrend
          ? '强势新高 · 资金抱团 · 按龙头评分排序'
          : '涨停 · 连板 · 板块共振 · 按龙头评分排序';
    renderTableHead();
    if (!$('#weightPanel').hidden) renderWeightPanel();
    if (apply) applyScreen();
  }

  /* ---------------- 股票审视 ---------------- */

  function openReviewModal() {
    const modal = $('#reviewModal');
    modal.hidden = false;
    document.body.classList.add('review-open');
    if (state.review.data) renderReview(state.review.data);
    setTimeout(() => {
      const input = $('#reviewInput');
      if (input) {
        input.focus();
        if (!state.review.data) input.select();
      }
    }, 60);
  }

  function closeReviewModal() {
    $('#reviewModal').hidden = true;
    document.body.classList.remove('review-open');
  }

  function renderReviewError(message) {
    $('#reviewBody').innerHTML = `<div class="review-error">
      <b>无法完成审视：</b>${esc(message)}<br/>
      请确认股票代码为 6 位 A 股代码（如 002657、600519、920505），且当前所选交易日有行情数据。
    </div>`;
  }

  async function loadReview(rawCode) {
    const code = String(rawCode || '').trim();
    if (!code) {
      renderReviewError('请输入股票代码');
      $('#reviewInput').focus();
      return;
    }
    state.review.code = code;
    state.review.loading = true;
    state.review.error = null;
    const btn = $('#reviewForm button[type="submit"]');
    if (btn) btn.disabled = true;
    $('#reviewBody').innerHTML = `<div class="review-loading"><span></span>正在计算六模型评分与走势倾向…</div>`;
    try {
      const date = state.date || '';
      const res = await fetch(
        `/api/review?code=${encodeURIComponent(code)}${date ? `&date=${encodeURIComponent(date)}` : ''}`,
        { cache: 'no-store' },
      );
      const json = await res.json().catch(() => null);
      if (!res.ok || !json || json.ok === false) throw new Error(json?.error || `审视失败 (${res.status})`);
      state.review.data = json;
      renderReview(json);
    } catch (err) {
      state.review.error = err.message;
      renderReviewError(err.message);
    } finally {
      state.review.loading = false;
      if (btn) btn.disabled = false;
    }
  }

  function renderReview(d) {
    const f = d.forecast || {};
    const pctCls = pctClass(d.pct);
    const num = (v, digits = 2) => (v == null || !Number.isFinite(Number(v)) ? '—' : Number(v).toFixed(digits));
    const flags = (d.flags || [])
      .map((fl) => `<span class="flag flag-${escAttr(fl.type)}">${esc(fl.text)}</span>`)
      .join('');
    const scores = d.scores || [];
    const modelCards = scores
      .map((m) => {
        const isBest = m.key === d.bestModel?.key;
        const score = Number(m.score) || 0;
        return `<div class="model-score ${isBest ? 'best' : ''}">
          ${isBest ? '<span class="ms-best">最佳模型</span>' : ''}
          <div class="ms-top">
            <span class="ms-label">${esc(m.label)}</span>
            <span class="ms-score">${score.toFixed(1)}<small class="grade grade-${escAttr(m.grade || 'D')}">${esc(m.grade || 'D')}</small></span>
          </div>
          <div class="ms-bar"><i style="width:${clamp(score, 0, 100)}%"></i></div>
        </div>`;
      })
      .join('');

    const levels = (list) =>
      (list || []).length
        ? list.map((x) => `<b>${num(x.price)}</b> <small style="color:var(--muted-2);font-weight:400">${esc(x.label)}</small>`).join('<br/>')
        : '<b>—</b>';
    const ind = f.indicators || {};
    const indItems = [
      ['MA5', num(ind.ma5)],
      ['MA10', num(ind.ma10)],
      ['MA20', num(ind.ma20)],
      ['MA60', num(ind.ma60)],
      ['MA20斜率', ind.slope20 != null ? fmtPct(ind.slope20) : '—'],
      ['20日涨幅', ind.gain20 != null ? fmtPct(ind.gain20) : '—'],
      ['RSI14', num(ind.rsi14, 1)],
      ['ATR%', ind.atrPct != null ? `${num(ind.atrPct, 1)}%` : '—'],
      ['量比(今/5日)', num(ind.volRatio)],
      ['5日主力', ind.main5Yi != null ? fmtSignedNum(ind.main5Yi, '亿') : '—'],
      ['换手率', ind.turnover != null ? `${num(ind.turnover, 1)}%` : '—'],
      ['板块热度', num(ind.sectorHeat, 1)],
    ];
    const pos = (f.positives || []).map((x) => `<span class="pos">+ ${esc(x)}</span>`).join('');
    const risk = (f.risks || []).map((x) => `<span class="risk">! ${esc(x)}</span>`).join('');
    const persona = f.personality || {};
    const reg = f.regulatory || {};
    const themePill = d.theme?.hot
      ? `<span class="pill theme" title="板块涨停≥2家或板块热度≥70">热门题材 · 热度 ${esc(d.theme.heat ?? '—')}</span>`
      : '';

    $('#reviewBody').innerHTML = `
      <div class="review-stock-head">
        <div>
          <h3>${esc(d.name)}<span>${esc(d.code)}</span></h3>
          <div class="review-tags">
            <span class="pill">${esc(d.industry || '—')}</span>
            <span class="pill ${marketPillClass(d.market)}">${esc(d.market || '—')}</span>
            ${themePill}
            ${flags}
          </div>
          <div class="forecast-meta" style="margin-top:6px">
            数据日期 ${fmtDate(d.date)} · 流通市值 ${d.circMvYi != null ? `${esc(d.circMvYi)}亿` : '—'} · 成交额 ${d.amountYi != null ? `${esc(d.amountYi)}亿` : '—'} · 换手 ${d.turnover != null ? `${esc(d.turnover)}%` : '—'}
          </div>
        </div>
        <div class="review-price ${pctCls}">
          <b>${d.close != null ? Number(d.close).toFixed(2) : '—'}</b>
          <span>${fmtPct(d.pct)}</span>
          <em>${fmtDate(d.date)} 收盘</em>
        </div>
      </div>

      ${
        d.kline && d.kline.length > 1
          ? `<section class="review-panel review-chart-panel">
              <h4>60日 K 线 + 未来20日（约1个月）模型推演 <small>虚线为基准情景推演，非真实行情</small></h4>
              <div class="review-kline-wrap">${klineSVG(d.kline, f, { id: 'reviewKlineSvg', crossId: 'reviewKxCross' })}</div>
              <div class="kline-legend">
                <span><i style="background:#f0c46a"></i>MA5</span>
                <span><i style="background:#58c8ff"></i>MA10</span>
                <span><i style="background:#a78bfa"></i>MA20</span>
                <span><i style="background:#f0c46a;height:5px;width:5px;border-radius:50%;vertical-align:0"></i>涨停日</span>
                <span><i style="background:#58c8ff;height:5px;width:5px;border-radius:50%;vertical-align:0"></i>未来20日模型推演（虚线）</span>
                <span><i style="background:rgba(88,200,255,.2);height:8px;width:10px;vertical-align:0"></i>推演区间</span>
                <span><i style="background:#f0c46a;height:5px;width:5px;border-radius:50%;vertical-align:0"></i>绕异动日</span>
              </div>
            </section>`
          : ''
      }

      <div class="review-grid">
        <section class="review-panel">
          <h4>六模型打分 <small>最佳：${esc(d.bestModel?.label || '—')} ${num(d.bestModel?.score, 1)} ${esc(d.bestModel?.grade || '')}</small></h4>
          <div class="model-scores">${modelCards}</div>
          <div class="review-actions">
            <button class="btn-ghost" data-review-open="${escAttr(d.code)}">查看完整档案</button>
            <button class="btn-ghost" data-review-again>换一只股票</button>
          </div>
        </section>

        <section class="review-panel">
          <h4>20日（约1个月）走势倾向 <small>规则化判断，非统计保证</small></h4>
          <div class="forecast-head">
            <span class="bias ${escAttr(f.biasKey || 'neutral')}">${esc(f.bias || '震荡')}</span>
            ${
              persona.label
                ? `<span class="persona persona-${escAttr(persona.key || 'ordinary')}">股性：${esc(persona.label)}</span>`
                : ''
            }
            ${
              reg.label
                ? `<span class="reg-badge reg-${escAttr(reg.level || 'low')}" title="${escAttr(reg.note || '')}">异动监管：${esc(reg.label)}</span>`
                : ''
            }
            <div class="forecast-meta">
              倾向评分 <b>${num(f.score, 1)}</b> / 100 · 置信度 <b>${esc(f.confidence || '低')}</b>（${num(f.confidenceScore, 0)}）
            </div>
          </div>
          ${persona.desc ? `<p class="persona-desc">${esc(persona.desc)}</p>` : ''}
          ${
            reg.label
              ? `<p class="reg-desc">异动监管：10日 ${reg.ret10 != null ? `${esc(reg.ret10)}%` : '—'} / 3日 ${
                  reg.ret3 != null ? `${esc(reg.ret3)}%` : '—'
                } · ${esc(reg.action || '')}${reg.note ? `（${esc(reg.note)}）` : ''}</p>`
              : ''
          }
          <div class="prob-bar">
            <i class="up" style="width:${Number(f.upProb) || 0}%"></i>
            <i class="side" style="width:${Number(f.sideProb) || 0}%"></i>
            <i class="down" style="width:${Number(f.downProb) || 0}%"></i>
          </div>
          <div class="prob-legend">
            <span>上行 <b>${Number(f.upProb) || 0}%</b></span>
            <span>震荡 <b>${Number(f.sideProb) || 0}%</b></span>
            <span>下行 <b>${Number(f.downProb) || 0}%</b></span>
          </div>
          <div class="forecast-levels">
            <div class="level-box"><span>20日推演区间（ATR）</span><b>${num(f.expectedLow)} – ${num(f.expectedHigh)}</b></div>
            <div class="level-box"><span>区间幅度</span><b>约 ±${num((Number(f.expectedRangePct) || 0) / 2, 1)}%</b></div>
            <div class="level-box"><span>支撑</span>${levels(f.support)}</div>
            <div class="level-box"><span>压力</span>${levels(f.resistance)}</div>
          </div>
          <p class="forecast-summary">${esc(f.summary || '暂无走势判断')}</p>
          <div class="signal-list">${pos}${risk}</div>
        </section>
      </div>

      <div class="review-indicators">
        ${indItems
          .map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`)
          .join('')}
      </div>
      <div class="review-disclaimer">
        <b>说明：</b>${esc(f.disclaimer || '规则化倾向判断，不构成投资建议。')}
        模型评分来自情绪/趋势/阴线/弱转强/启动形态/人气回踩；走势倾向综合均线结构、动量、资金、量能、题材与模型最佳分。预测不保证准确，请独立判断并控制风险。
      </div>`;
  }

  /* ---------------- Detail drawer ---------------- */

  async function openStock(code) {
    openDrawer();
    const body = $('#drawerBody');
    body.innerHTML = `<div class="d-loading"><div><span></span>正在加载 ${esc(code)} 数据…</div></div>`;
    $('#drawer').scrollTop = 0;
    const flowType = state.mode === 'yin' ? $('#flowTypeFilter').value : 'total';
    const key = `${code}|${state.date}|${state.mode}|${flowType}|${JSON.stringify(state.weights)}`;
    try {
      let d = state.detailCache.get(key);
      if (!d) {
        const w = encodeURIComponent(
          JSON.stringify({
            emotion: state.weights.emotion,
            trend: state.weights.trend,
            yin: state.weights.yin,
            w2s: state.weights.w2s,
            pattern: state.weights.pattern,
            pullback: state.weights.pullback,
          }),
        );
        d = await api(
          `/api/stock/${encodeURIComponent(code)}?date=${state.date}&mode=${state.mode}&flowType=${flowType}&weights=${w}`,
        );
        state.detailCache.set(key, d);
        if (state.detailCache.size > 24) state.detailCache.delete(state.detailCache.keys().next().value);
      }
      renderDetail(d);
    } catch (err) {
      body.innerHTML = `<div class="d-loading"><div>加载失败<br/><span style="font-size:11px;color:var(--muted-2)">${esc(
        err.message,
      )}</span></div></div>`;
    }
  }

  function openDrawer() {
    $('#drawerOverlay').classList.add('open');
    $('#drawer').classList.add('open');
    $('#drawer').setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
  }

  function closeDrawer() {
    $('#drawerOverlay').classList.remove('open');
    $('#drawer').classList.remove('open');
    $('#drawer').setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
    state.chart = null;
  }

  function renderDetail(d) {
    const flags = (d.flags || [])
      .map((f) => `<span class="flag flag-${f.type}">${esc(f.text)}</span>`)
      .join('');
    const marketCls = marketPillClass(d.market);
    const emoActive = d.mode === 'emotion' ? 'active' : '';
    const trendActive = d.mode === 'trend' ? 'active' : '';
    const yinActive = d.mode === 'yin' ? 'active' : '';
    const w2sActive = d.mode === 'w2s' ? 'active' : '';
    const patternActive = d.mode === 'pattern' ? 'active' : '';
    const pullbackActive = d.mode === 'pullback' ? 'active' : '';
    const yinData = d.yin || null;
    const w2sData = d.w2s || null;
    const patternData = d.pattern || null;
    const patternMeta = d.patternMeta || null;
    const isPatternMode = d.mode === 'pattern';
    const pullbackData = d.pullback || null;
    const pullbackMeta = d.pullbackMeta || null;
    const isPullbackMode = d.mode === 'pullback';
    const forecastData = d.forecast || null;

    const metrics = [
      ['流通市值', d.stats?.circMvYi != null ? `${d.stats.circMvYi}亿` : '—', ''],
      ['成交额', d.stats?.amountYi != null ? `${d.stats.amountYi}亿` : '—', ''],
      ['换手率', d.stats?.turnover != null ? `${d.stats.turnover}%` : '—', d.stats?.turnover >= 15 ? 'accent' : ''],
      ['5日涨幅', fmtPct(d.gain5), pctClass(d.gain5)],
      ['今日主力', d.mainNetYi != null ? fmtSignedNum(d.mainNetYi, '亿') : '—', pctClass(d.mainNetYi)],
      ['距60日高', fmtPct(d.highDist), pctClass(d.highDist)],
    ];

    const limits = (d.limits || [])
      .map(
        (l) => `<tr>
          <td>${fmtDateShort(l.date)}</td>
          <td><span class="board-badge ${l.board >= 4 ? 'b4' : l.board >= 2 ? 'b2' : 'b1'}">${l.board}板</span></td>
          <td class="${pctClass(l.pct)}">${fmtPct(l.pct)}</td>
          <td>${Number(l.close).toFixed(2)}</td>
          <td>${l.oneWord ? '<span class="accent">一字</span>' : '—'}</td>
        </tr>`,
      )
      .join('');

    const lhb = (d.lhbHistory || [])
      .map(
        (l) => `<div class="lhb-item">
          <div class="lhb-top">
            <b class="${pctClass(l.netWan)}">${l.netWan != null ? fmtSignedWan(l.netWan) : '—'}</b>
            <span>${fmtDateShort(l.date)}</span>
          </div>
          <div class="lhb-reason">${esc(l.reason || '—')}</div>
        </div>`,
      )
      .join('');

    const peers = (d.peers || [])
      .map(
        (p) => `<button class="peer-chip" data-code="${escAttr(p.code)}">${esc(p.name)}
          <b>${p.board}板</b><em class="${pctClass(p.pct)}">${fmtPct(p.pct)}</em></button>`,
      )
      .join('');

    const pMed = (key, mul = 1, suffix = '', digits = 1) => {
      const s = patternMeta?.stats?.[key];
      if (!s || s.median == null) return '—';
      return `${(Number(s.median) * mul).toFixed(digits)}${suffix}`;
    };

    $('#drawerBody').innerHTML = `
      <div class="d-head">
        <div class="d-title">
          <div class="d-name">${esc(d.name)}<span class="st">${esc(d.code)}</span></div>
          <div class="d-tags">
            ${
              d.boardLabel && d.boardLabel !== '—'
                ? `<span class="board-badge ${badgeClass(d)}">${esc(d.boardLabel)}</span>`
                : ''
            }
            <span class="pill ${marketCls}">${esc(d.market)}</span>
            <span class="pill">${esc(d.industry)}</span>
            ${
              d.leaderRole
                ? `<span class="pill role-pill role-${escAttr(d.leaderRole.role)}" title="${escAttr(d.leaderRole.reason || '')}">${esc(
                    d.leaderRole.label,
                  )}${d.leaderRole.rank > 1 ? ` #${d.leaderRole.rank}` : ''}</span>`
                : ''
            }
            ${
              d.themeHot
                ? `<span class="pill theme" title="板块涨停≥2家或板块热度≥70">热门题材 · 热度 ${d.themeHeat ?? '—'}</span>`
                : ''
            }
            ${flags}
          </div>
        </div>
        <div class="d-price">
          <div class="p ${pctClass(d.pct)}">${d.close != null ? Number(d.close).toFixed(2) : '—'}</div>
          <div class="pct ${pctClass(d.pct)}">${fmtPct(d.pct)}</div>
        </div>
        <div class="d-score-pair">
          <div class="d-score ${emoActive}"><span>情绪龙头</span><b>${d.emotionScore.toFixed(1)}</b><i class="grade grade-${
      d.emotionGrade
    }">${d.emotionGrade}</i></div>
          <div class="d-score ${trendActive}"><span>趋势龙头</span><b>${d.trendScore.toFixed(1)}</b><i class="grade grade-${
      d.trendGrade
    }">${d.trendGrade}</i></div>
          ${
            yinData && yinData.days > 0
              ? `<div class="d-score ${yinActive}"><span>阴线吸筹</span><b>${(d.yinScore ?? 0).toFixed(1)}</b><i class="grade grade-${
                  d.yinGrade || 'D'
                }">${d.yinGrade || 'D'}</i></div>`
              : ''
          }
          ${
            w2sData
              ? `<div class="d-score ${w2sActive}"><span>弱转强</span><b>${(d.w2sScore ?? 0).toFixed(1)}</b><i class="grade grade-${
                  d.w2sGrade || 'D'
                }">${d.w2sGrade || 'D'}</i></div>`
              : ''
          }
          ${
            patternData && isPatternMode
              ? `<div class="d-score ${patternActive}"><span>启动形态</span><b>${(d.patternScore ?? 0).toFixed(1)}</b><i class="grade grade-${
                  d.patternGrade || 'D'
                }">${d.patternGrade || 'D'}</i></div>`
              : ''
          }
          ${
            pullbackData && isPullbackMode
              ? `<div class="d-score ${pullbackActive}"><span>人气回踩</span><b>${(d.pullbackScore ?? 0).toFixed(1)}</b><i class="grade grade-${
                  d.pullbackGrade || 'D'
                }">${d.pullbackGrade || 'D'}</i></div>`
              : ''
          }
        </div>
      </div>

      <div class="d-metrics">
        ${metrics
          .map(
            ([label, value, cls]) => `<div class="d-metric"><span>${label}</span><b class="${cls}">${value}</b></div>`,
          )
          .join('')}
      </div>

      ${
        w2sData
          ? `<div class="w2s-strip">
              <div class="w2s-node">
                <span>分歧日</span>
                <b>${fmtDateShort(w2sData.divergenceDate)}</b>
                <small>换手 ${w2sData.divergenceTurnover != null ? w2sData.divergenceTurnover.toFixed(1) : '—'}% · 振幅 ${w2sData.divergenceAmplitude}%${
                  w2sData.failedLimit ? ' · 炸板' : w2sData.longUpper ? ' · 长上影' : ' · 阴线'
                }</small>
              </div>
              <div class="w2s-arrow">→</div>
              <div class="w2s-node">
                <span>弱转强日</span>
                <b>${fmtDateShort(w2sData.reversalDate)}</b>
                <small>${fmtPct(w2sData.reversalPct)} · ${w2sData.reversalLimitUp ? '涨停' : '收阳'}${
                  w2sData.weakOpen ? ' · 低开转强' : ''
                }</small>
              </div>
              <div class="w2s-ago">
                <span>距今</span>
                <b>${w2sData.daysSince}</b>
                <small>个交易日</small>
              </div>
            </div>`
          : ''
      }

      ${
        yinData && yinData.days > 0
          ? `<div class="yin-strip">
              ${
                yinData.days > 0
                  ? `<span>连续阴线 <b>${yinData.days}</b> 天</span>
                     <span>区间总净流入 <b class="${pctClass(yinData.netMFYi)}">${fmtSignedYi(yinData.netMFYi)}</b></span>
                     <span>主力净流入 <b class="${pctClass(yinData.mainNetYi)}">${fmtSignedYi(yinData.mainNetYi)}</b></span>
                     <span>区间涨跌 <b class="${pctClass(yinData.cumPct)}">${fmtPct(yinData.cumPct)}</b></span>
                     <span>区间成交额 <b>${fmtYi(yinData.amountYi)}</b></span>
                     <span>日均换手 <b>${yinData.avgTurnover != null ? yinData.avgTurnover.toFixed(1) : '—'}%</b></span>
                     <span>口径 <b>${
                       yinData.flowType === 'main' ? '主力净流入' : yinData.flowType === 'both' ? '两者均流入' : '总净流入'
                     }</b></span>`
                  : '<span class="muted">当前无连续阴线</span>'
              }
            </div>`
          : ''
      }

      ${
        patternData && isPatternMode
          ? `<div class="pattern-strip">
              <div class="pattern-node">
                <span>龙头样本</span>
                <b>${patternMeta ? `${patternMeta.sampleCount} 次 · ${patternMeta.stockCount} 股` : '—'}</b>
                <small>${patternMeta ? `${patternMeta.minRun}连板+ · 首板前${patternMeta.window}日` : '—'}</small>
              </div>
              <div class="pattern-arrow">≈</div>
              <div class="pattern-node">
                <span>样本中位</span>
                <b>振幅 ${pMed('amp10', 1, '%')} · 量比 ${pMed('volRatio', 1, '', 2)}</b>
                <small>均线粘合 ${pMed('maDisp', 1, '%')} · 距高 ${pMed('highDist', 1, '%')}</small>
              </div>
              <div class="pattern-arrow">→</div>
              <div class="pattern-node active">
                <span>当前形态</span>
                <b>振幅 ${patternData.amp10}% · 量比 ${patternData.volRatio ?? '—'}</b>
                <small>均线粘合 ${patternData.maDisp ?? '—'}% · 距高 ${patternData.highDist ?? '—'}%</small>
              </div>
            </div>`
          : ''
      }

      ${
        pullbackData && isPullbackMode
          ? `<div class="pattern-strip">
              <div class="pattern-node">
                <span>上升趋势</span>
                <b>MA20 ${pullbackData.ma20} · 较5日前 +${pullbackData.ma20Slope5}%</b>
                <small>MA20高于MA60 ${pullbackData.maPremium}% · 20日 ${fmtPct(d.gain20)}</small>
              </div>
              <div class="pattern-arrow">→</div>
              <div class="pattern-node active">
                <span>回踩20日线</span>
                <b>距MA20 ${pullbackData.distMa20 >= 0 ? '+' : ''}${pullbackData.distMa20}% · 最低 ${pullbackData.lowTouchPct >= 0 ? '+' : ''}${pullbackData.lowTouchPct}%</b>
                <small>昨日高于MA20 ${pullbackData.prevDev}% · 较10日高 ${pullbackData.pullbackFromHigh}%</small>
              </div>
              <div class="pattern-arrow">+</div>
              <div class="pattern-node">
                <span>人气 · 热门题材</span>
                <b>换手 ${d.turnover ?? '—'}% · 成交额 ${d.stats?.amountYi ?? '—'}亿</b>
                <small>${esc(d.industry)} #${pullbackData.hotRank} · 热度 ${pullbackData.sectorHeat} · 近10日涨停 ${d.limit10}次</small>
              </div>
            </div>`
          : ''
      }

      ${
        forecastData
          ? (() => {
              const fd = forecastData;
              const sup = (fd.support || []).map((x) => `${x.price}(${x.label})`).join(' / ') || '—';
              const res = (fd.resistance || []).map((x) => `${x.price}(${x.label})`).join(' / ') || '—';
              const pos = (fd.positives || []).map((x) => `<span class="pos">+ ${esc(x)}</span>`).join('');
              const risk = (fd.risks || []).map((x) => `<span class="risk">! ${esc(x)}</span>`).join('');
              const pers = fd.personality || {};
              const reg = fd.regulatory || {};
              return `<div class="d-forecast ${escAttr(fd.biasKey || 'neutral')}">
                <div class="d-fc-head">
                  <div class="d-fc-title">
                    <span>未来${fd.horizon || 10}日走势预测</span>
                    <span class="bias ${escAttr(fd.biasKey || 'neutral')}">${esc(fd.bias || '震荡')}</span>
                    ${
                      pers.label
                        ? `<span class="persona persona-${escAttr(pers.key || 'ordinary')}" title="${escAttr(pers.desc || '')}">股性：${esc(pers.label)}</span>`
                        : ''
                    }
                    ${
                      reg.label
                        ? `<span class="reg-badge reg-${escAttr(reg.level || 'low')}" title="${escAttr(reg.note || '')}">异动监管：${esc(reg.label)}</span>`
                        : ''
                    }
                  </div>
                  <div class="d-fc-meta">
                    倾向评分 <b>${Number(fd.score) || 0}</b>/100 · 置信度 <b>${esc(fd.confidence || '低')}</b> · 上行/震荡/下行
                    <b>${Number(fd.upProb) || 0}% / ${Number(fd.sideProb) || 0}% / ${Number(fd.downProb) || 0}%</b>
                  </div>
                </div>
                <p class="d-fc-summary">${esc(fd.summary || '')}</p>
                <div class="d-fc-levels">
                  <span>${fd.horizon || 20}日区间 <b>${fd.expectedLow ?? '—'} – ${fd.expectedHigh ?? '—'}</b></span>
                  <span>支撑 <b>${esc(sup)}</b></span>
                  <span>压力 <b>${esc(res)}</b></span>
                </div>
                ${
                  reg.label
                    ? `<div class="d-fc-reg">异动监管：${esc(reg.label)}风险 · 10日 ${
                        reg.ret10 != null ? `${reg.ret10}%` : '—'
                      } / 3日 ${reg.ret3 != null ? `${reg.ret3}%` : '—'} · ${esc(reg.action || '')}</div>`
                    : ''
                }
                <div class="signal-list">${pos}${risk}</div>
              </div>`;
            })()
          : ''
      }

      <section class="d-panel">
        <div class="d-panel-head">
          <h3>60日 K 线 + 未来20日（约1个月）模型推演</h3>
          <span>涨停 ${d.limit30} 次 / 30日 · 当前 ${
            d.yin?.days > 0 ? `${d.yin.days}连阴` : esc(d.boardLabel)
          }</span>
        </div>
        <div class="kline-wrap" id="klineWrap">
          ${klineSVG(d.kline, forecastData)}
          <div class="kline-tip" id="klineTip"></div>
        </div>
        <div class="kline-legend">
          <span><i style="background:#f0c46a"></i>MA5</span>
          <span><i style="background:#58c8ff"></i>MA10</span>
          <span><i style="background:#a78bfa"></i>MA20</span>
          <span><i style="background:#f0c46a;height:5px;width:5px;border-radius:50%;vertical-align:0"></i>涨停日</span>
          <span><i style="background:#58c8ff;height:5px;width:5px;border-radius:50%;vertical-align:0"></i>未来20日模型推演（虚线）</span>
          <span><i style="background:rgba(88,200,255,.2);height:8px;width:10px;vertical-align:0"></i>推演区间</span>
          <span><i style="background:#f0c46a;height:5px;width:5px;border-radius:50%;vertical-align:0"></i>绕异动日</span>
        </div>
      </section>

      <div class="d-factors ${(() => {
        const all = ['emotion', 'trend'];
        if (yinData?.days > 0) all.push('yin');
        if (w2sData) all.push('w2s');
        if (patternData && isPatternMode) all.push('pattern');
        if (pullbackData && isPullbackMode) all.push('pullback');
        return all.length >= 4 ? 'four' : all.length === 2 ? 'two' : '';
      })()}">
        ${(() => {
          const all = ['emotion', 'trend'];
          if (yinData?.days > 0) all.push('yin');
          if (w2sData) all.push('w2s');
          if (patternData && isPatternMode) all.push('pattern');
          if (pullbackData && isPullbackMode) all.push('pullback');
          const order = [d.mode, ...all.filter((m) => m !== d.mode)];
          return [...new Set(order)].map((m) => factorColumn(m, d)).join('');
        })()}
      </div>

      <div class="d-grid2">
        <section class="d-panel">
          <div class="d-panel-head"><h3>涨停轨迹</h3><span>近 30 个交易日</span></div>
          ${
            limits
              ? `<div style="max-height:270px;overflow:auto"><table class="limit-table">
                  <thead><tr><th>日期</th><th>高度</th><th>涨幅</th><th>收盘</th><th>封板</th></tr></thead>
                  <tbody>${limits}</tbody></table></div>`
              : '<div class="empty-mini">近 30 日无涨停记录</div>'
          }
        </section>
        <section class="d-panel">
          <div class="d-panel-head"><h3>资金流向</h3><span>主力净额 · 亿元</span></div>
          ${mfChart(d.moneyflow)}
        </section>
      </div>

      ${seatPanelHTML(d)}

      <div class="d-grid2">
        <section class="d-panel">
          <div class="d-panel-head"><h3>龙虎榜</h3><span>近 10 个交易日</span></div>
          ${
            lhb
              ? `<div class="lhb-list">${lhb}</div>${
                  !d.topList ? '<div class="d-note">当日榜单通常 18:00 后发布，以上为近 10 日记录。</div>' : ''
                }`
              : '<div class="empty-mini">近 10 个交易日无龙虎榜记录。<br/>当日榜单通常在收盘后 18:00 左右发布。</div>'
          }
        </section>
        <section class="d-panel">
          <div class="d-panel-head"><h3>同板块涨停梯队</h3><span>${esc(d.industry)}</span></div>
          ${peers ? `<div class="peers">${peers}</div>` : '<div class="empty-mini">板块内暂无其他涨停股</div>'}
          <div class="d-note">板块热度 ${d.sector ? d.sector.heat : '—'} · 板块内身位 ${
      d.sector?.rank ? `#${d.sector.rank}` : '—'
    } · 板块涨停 ${d.sector?.limitUpCount ?? 0} 家</div>
        </section>
      </div>

      <div class="d-note">
        数据来源 Tushare Pro。涨停与炸板以日线收盘价、最高价及交易所涨跌停价判定；当前接口权限不含封单金额与首封时间。
        评分仅用于复盘研究，不构成投资建议。
      </div>`;

    attachKlineHover(d.kline, forecastData?.futureKline);
  }

  function seatPanelHTML(d) {
    const info = d.seats;
    let body = '';
    if (!info || !info.available) {
      body = '<div class="empty-mini">当日龙虎榜席位明细尚未发布，通常在收盘后 18:00 左右更新。</div>';
    } else {
      const seatRows = (list, side) =>
        list
          .slice(0, 6)
          .map((s) => {
            const isBuy = side === 'buy';
            const alias = s.alias || '未收录席位';
            const isKnown = Boolean(s.alias);
            const typeText = isKnown ? s.type || '席位' : '营业部';
            const conf =
              s.isHot && s.confidence
                ? `<span class="conf conf-${s.confidence}">${
                    s.confidence === 'high' ? '常见对应' : s.confidence === 'medium' ? '市场称谓' : '待确认'
                  }</span>`
                : '';
            const amount = isBuy ? s.recent?.buyWan : s.recent?.sellWan;
            const recent =
              s.recent && s.recent.entries > 0
                ? `近10日上榜 ${s.recent.entries} 次 · 累计${isBuy ? '买入' : '卖出'} ${fmtWanAbs(amount)}`
                : '近10日无该席位记录';
            const rate = isBuy ? s.buyRate : s.sellRate;
            return `<div class="seat-row ${isBuy ? '' : 'sell'}">
              <div class="seat-main">
                <div class="seat-alias-line">
                  <span class="seat-alias ${isKnown ? '' : 'unknown'}">${esc(alias)}</span>
                  <span class="seat-type">${esc(typeText)}</span>
                  ${conf}
                </div>
                <div class="seat-full">${esc(s.exalter)}</div>
                <div class="seat-recent">${recent}</div>
              </div>
              <div class="seat-money">
                <b class="${pctClass(s.netWan)}">${fmtSignedWan(s.netWan)}</b>
                <span>买 ${fmtWanAbs(s.buyWan)} / 卖 ${fmtWanAbs(s.sellWan)}</span>
              </div>
              <div class="seat-rate">占${isBuy ? '买' : '卖'} ${rate != null ? Number(rate).toFixed(1) : '—'}%</div>
            </div>`;
          })
          .join('');

      const buyHot = (info.hot || [])
        .map(
          (h) => `<span class="hot-chip entry">
            <i class="hot-dir">进场</i><b>${esc(h.alias)}</b><small>${esc(h.type)}</small>
            ${h.confidence === 'low' ? '<span class="conf conf-low">待确认</span>' : ''}
            <em class="${pctClass(h.netWan)}">净买 ${fmtSignedWan(h.netWan)}</em>
          </span>`,
        )
        .join('');
      const sellHot = (info.hotSell || [])
        .map(
          (h) => `<span class="hot-chip exit">
            <i class="hot-dir">离场</i><b>${esc(h.alias)}</b><small>${esc(h.type)}</small>
            ${h.confidence === 'low' ? '<span class="conf conf-low">待确认</span>' : ''}
            <em class="${pctClass(h.netWan)}">净卖 ${fmtWanAbs(h.netWan)}</em>
          </span>`,
        )
        .join('');
      const buyRows = seatRows(info.buy || [], 'buy');
      const sellRows = seatRows(info.sell || [], 'sell');
      const summary = buyHot || sellHot ? `<div class="seat-summary">${buyHot}${sellHot}</div>` : '';
      const buySection = info.hasStockSeats
        ? `<div class="seat-list">${buyRows}</div>`
        : '<div class="empty-mini">该股当日未进入龙虎榜买方席位明细。</div>';
      const sellSection = info.hasStockSellSeats
        ? `<div class="seat-list">${sellRows}</div>`
        : '<div class="empty-mini">该股当日未进入龙虎榜卖方席位明细。</div>';
      body = `
        ${summary || '<div class="seat-tip">未识别到高置信度游资进出，以下为买卖席位明细。</div>'}
        <div class="seat-section-head buy"><span>买方席位 · 买入前列</span><em>买入前 6</em></div>
        ${buySection}
        <div class="seat-section-head sell"><span>卖方席位 · 卖出前列</span><em>卖出前 6</em></div>
        ${sellSection}`;
    }
    return `<section class="d-panel seat-panel">
      <div class="d-panel-head">
        <h3>龙虎榜席位 · 游资进出</h3>
        <span>${info?.date ? `${fmtDateShort(info.date)} · 买卖前 6 席位` : '席位明细'}</span>
      </div>
      ${body}
      <div class="d-note seat-note">席位—游资对应来自公开资料与市场惯称，非交易所官方认定；同一席位可能被多人共用或轮换，仅供参考。买方/卖方席位可重叠。可在项目根目录 hotmoney-seats.json 中维护映射。</div>
    </section>`;
  }

  function factorColumn(mode, d) {
    const scores = {
      emotion: d.emotionFactors,
      trend: d.trendFactors,
      yin: d.yinFactors,
      w2s: d.w2sFactors,
      pattern: d.patternFactors,
      pullback: d.pullbackFactors,
    }[mode];
    const weights = {
      emotion: d.emotionWeights,
      trend: d.trendWeights,
      yin: d.yinWeights,
      w2s: d.w2sWeights,
      pattern: d.patternWeights,
      pullback: d.pullbackWeights,
    }[mode];
    const total =
      {
        emotion: d.emotionScore,
        trend: d.trendScore,
        yin: d.yinScore,
        w2s: d.w2sScore,
        pattern: d.patternScore,
        pullback: d.pullbackScore,
      }[mode] ?? 0;
    const grade =
      {
        emotion: d.emotionGrade,
        trend: d.trendGrade,
        yin: d.yinGrade,
        w2s: d.w2sGrade,
        pattern: d.patternGrade,
        pullback: d.pullbackGrade,
      }[mode] || 'D';
    const active = d.mode === mode ? 'active' : '';
    const label = {
      emotion: '情绪龙头模型',
      trend: '趋势龙头模型',
      yin: '阴线吸筹模型',
      w2s: '弱转强模型',
      pattern: '启动形态模型',
      pullback: '人气回踩模型',
    }[mode];
    const rows = WEIGHT_META[mode]
      .map(([key, name]) => {
        const val = Number(scores?.[key] ?? 0);
        const weight = Math.round((Number(weights?.[key] ?? 0) * 100));
        return `<div class="factor-row">
          <span class="f-label">${name}<em>权重 ${weight}%</em></span>
          <div class="f-bar"><i style="width:${clamp(val, 0, 100)}%"></i></div>
          <span class="f-val">${val.toFixed(0)}</span>
        </div>`;
      })
      .join('');
    return `<section class="factor-col ${active}">
      <div class="factor-col-head">
        <div><b>${label}</b>${active ? '<span style="font-size:9px;color:var(--muted-2);display:block">当前模式</span>' : ''}</div>
        <div style="text-align:right"><span>${total.toFixed(1)}</span><span class="grade grade-${grade}" style="margin-left:6px">${grade}</span></div>
      </div>
      ${rows}
    </section>`;
  }

  /* ---------------- Charts ---------------- */

  function klineSVG(kline, forecast, opts = {}) {
    if (!kline || kline.length < 2) return '<div class="empty-mini">暂无 K 线数据</div>';
    const future = (forecast?.futureKline || []).slice(0, 20).filter((b) => Number.isFinite(Number(b.close)));
    const all = [...kline, ...future];
    const histN = kline.length;
    const n = all.length;
    const W = 880;
    const H = 350;
    const L = 6;
    const R = 56;
    const T = 16;
    const B = 20;
    const VH = 42;
    const GAP = 16;
    const priceH = H - T - B - VH - GAP;
    const innerW = W - L - R;
    const step = innerW / n;
    const bodyW = Math.max(1.2, Math.min(9, step * 0.56));
    const closes = kline.map((k) => Number(k.close));
    const ma = (p) => {
      const out = [];
      for (let i = 0; i < histN; i += 1) {
        if (i < p - 1) {
          out.push(null);
          continue;
        }
        let sum = 0;
        for (let j = i - p + 1; j <= i; j += 1) sum += closes[j];
        out.push(sum / p);
      }
      return out;
    };
    const ma5 = ma(5);
    const ma10 = ma(10);
    const ma20 = ma(20);
    const highs = all.map((k) => Number(k.high)).filter((v) => Number.isFinite(v));
    const lows = all.map((k) => Number(k.low)).filter((v) => Number.isFinite(v));
    if (forecast?.expectedHigh != null) highs.push(Number(forecast.expectedHigh));
    if (forecast?.expectedLow != null) lows.push(Number(forecast.expectedLow));
    const maVals = [...ma5, ...ma10, ...ma20].filter((v) => v != null);
    let maxP = Math.max(...highs, ...maVals);
    let minP = Math.min(...lows, ...maVals);
    const pad = (maxP - minP) * 0.07 || 0.1;
    maxP += pad;
    minP -= pad;
    const y = (p) => T + ((maxP - p) / (maxP - minP)) * priceH;
    const x = (i) => L + step * (i + 0.5);
    const volTop = T + priceH + GAP;
    const maxVol = Math.max(...kline.map((k) => k.amountYi || 0), 1) || 1;
    const boundaryX = L + step * histN;

    const grid = [0, 1, 2, 3, 4]
      .map((i) => {
        const p = maxP - ((maxP - minP) * i) / 4;
        const yy = y(p);
        return `<line x1="${L}" y1="${yy.toFixed(1)}" x2="${W - R}" y2="${yy.toFixed(
          1,
        )}" stroke="rgba(38,50,70,.45)" stroke-dasharray="2 4"/>
        <text x="${W - R + 8}" y="${(yy + 3).toFixed(1)}" fill="#5e6b7f" font-size="9" font-family="Bahnschrift,Consolas,monospace">${p.toFixed(
          2,
        )}</text>`;
      })
      .join('');

    const dateLabelEvery = Math.ceil(histN / 7);
    const dateLabels = all
      .map((k, i) => {
        if (i >= histN) {
          if (i !== histN && i !== n - 1 && i !== histN + 9) return '';
          return `<text x="${x(i).toFixed(1)}" y="${H - 4}" fill="#58c8ff" font-size="8.5" text-anchor="middle" font-family="Bahnschrift,Consolas,monospace">${esc(
            k.date,
          )}</text>`;
        }
        if (i % dateLabelEvery !== 0 && i !== histN - 1) return '';
        return `<text x="${x(i).toFixed(1)}" y="${H - 4}" fill="#5e6b7f" font-size="8.5" text-anchor="middle" font-family="Bahnschrift,Consolas,monospace">${fmtDateShort(
          k.date,
        )}</text>`;
      })
      .join('');

    const candles = all
      .map((k, i) => {
        const up = k.close >= k.open;
        const color = up ? '#ff4d63' : '#21c795';
        const cx = x(i);
        const top = y(Math.max(k.open, k.close));
        const bottom = y(Math.min(k.open, k.close));
        const bodyH = Math.max(1, bottom - top);
        if (i >= histN) {
          return `<g opacity=".8">
            <line x1="${cx}" y1="${y(k.high).toFixed(1)}" x2="${cx}" y2="${y(k.low).toFixed(
              1,
            )}" stroke="${color}" stroke-width="1" stroke-dasharray="2 2" opacity=".9"/>
            <rect x="${(cx - bodyW / 2).toFixed(1)}" y="${top.toFixed(1)}" width="${bodyW.toFixed(1)}" height="${bodyH.toFixed(
              1,
            )}" fill="${color}" fill-opacity=".26" stroke="${color}" stroke-width=".8" stroke-dasharray="2 2" rx="0.6"/>
            ${k.tag ? `<circle cx="${cx}" cy="${(y(k.high) - 5).toFixed(1)}" r="2.4" fill="#f0c46a"/>` : ''}
          </g>`;
        }
        const volH = Math.max(1, ((k.amountYi || 0) / maxVol) * VH);
        const marker = k.sealed
          ? `<circle cx="${cx}" cy="${(y(k.high) - 6).toFixed(1)}" r="2.2" fill="#f0c46a"/>`
          : '';
        return `<g>
          <line x1="${cx}" y1="${y(k.high).toFixed(1)}" x2="${cx}" y2="${y(k.low).toFixed(
          1,
        )}" stroke="${color}" stroke-width="1" opacity=".9"/>
          <rect x="${(cx - bodyW / 2).toFixed(1)}" y="${top.toFixed(1)}" width="${bodyW.toFixed(1)}" height="${bodyH.toFixed(
          1,
        )}" fill="${up ? color : 'rgba(33,199,149,.9)'}" rx="0.6"/>
          <rect x="${(cx - bodyW / 2).toFixed(1)}" y="${(volTop + VH - volH).toFixed(1)}" width="${bodyW.toFixed(
          1,
        )}" height="${volH.toFixed(1)}" fill="${color}" opacity="${up ? '.3' : '.26'}"/>
          ${marker}
        </g>`;
      })
      .join('');

    const path = (values, color) => {
      let d = '';
      let pen = false;
      values.forEach((v, i) => {
        if (v == null) {
          pen = false;
          return;
        }
        d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)} `;
        pen = true;
      });
      return `<path d="${d}" fill="none" stroke="${color}" stroke-width="1.2" opacity=".92"/>`;
    };

    const band =
      future.length && forecast?.expectedHigh != null && forecast?.expectedLow != null
        ? `<rect x="${boundaryX.toFixed(1)}" y="${y(Number(forecast.expectedHigh)).toFixed(1)}" width="${(
            step * future.length
          ).toFixed(1)}" height="${Math.abs(
            y(Number(forecast.expectedLow)) - y(Number(forecast.expectedHigh)),
          ).toFixed(1)}" fill="rgba(88,200,255,.055)" stroke="rgba(88,200,255,.22)" stroke-width=".8" stroke-dasharray="3 3"/>`
        : '';
    const divider = future.length
      ? `<line x1="${boundaryX.toFixed(1)}" y1="${T}" x2="${boundaryX.toFixed(1)}" y2="${(volTop + VH).toFixed(
          1,
        )}" stroke="rgba(240,196,106,.45)" stroke-dasharray="3 3"/>
         <text x="${(boundaryX + 4).toFixed(1)}" y="${(T + 10).toFixed(1)}" fill="#58c8ff" font-size="8" font-family="Bahnschrift,Consolas,monospace">模型推演</text>`
      : '';

    return `<svg id="${escAttr(opts.id || 'klineSvg')}" class="kline-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">
      ${grid}
      ${band}
      ${divider}
      <line x1="${L}" y1="${volTop}" x2="${W - R}" y2="${volTop}" stroke="rgba(38,50,70,.35)"/>
      <text x="${W - R + 8}" y="${volTop + 10}" fill="#5e6b7f" font-size="8" font-family="Bahnschrift,Consolas,monospace">VOL</text>
      ${candles}
      ${path(ma5, '#f0c46a')}
      ${path(ma10, '#58c8ff')}
      ${path(ma20, '#a78bfa')}
      ${dateLabels}
      <line id="${escAttr(opts.crossId || 'kxCross')}" x1="0" y1="${T}" x2="0" y2="${volTop + VH}" stroke="rgba(240,196,106,.45)" stroke-dasharray="3 3" opacity="0"/>
    </svg>`;
  }

  function attachKlineHover(chartData, futureData) {
    const svg = $('#klineSvg');
    const tip = $('#klineTip');
    const wrap = $('#klineWrap');
    const data = [...(chartData || []), ...(futureData || [])];
    if (!svg || !tip || !wrap || data.length < 2) return;
    const W = 880;
    const L = 6;
    const R = 56;
    const n = data.length;
    const step = (W - L - R) / n;
    const cross = $('#kxCross');
    const showAt = (e) => {
      const rect = svg.getBoundingClientRect();
      const sx = ((e.clientX - rect.left) / rect.width) * W;
      let i = Math.floor((sx - L) / step);
      i = Math.max(0, Math.min(n - 1, i));
      const cx = L + step * (i + 0.5);
      if (cross) {
        cross.setAttribute('x1', cx.toFixed(1));
        cross.setAttribute('x2', cx.toFixed(1));
        cross.setAttribute('opacity', '1');
      }
      const k = data[i];
      tip.innerHTML = `<div class="tip-title">${k.forecast ? `模型推演 ${esc(k.date)}` : fmtDate(k.date)}${
        k.forecast ? ' <span style="color:#58c8ff">预测</span>' : ''
      }</div>
        <div>开 <b>${Number(k.open).toFixed(2)}</b>　收 <b class="${pctClass(k.pct)}">${Number(k.close).toFixed(2)}</b></div>
        <div>高 <b>${Number(k.high).toFixed(2)}</b>　低 <b>${Number(k.low).toFixed(2)}</b></div>
        <div>涨幅 <b class="${pctClass(k.pct)}">${fmtPct(k.pct)}</b>　${k.forecast ? '基准情景推演' : `额 <b>${k.amountYi != null ? k.amountYi : '—'}亿</b>`}</div>
        ${k.sealed ? `<div style="color:var(--gold)">${k.board}连板涨停</div>` : ''}${k.tag ? `<div style="color:#f0c46a">${esc(k.tag)}</div>` : ''}`;
      const wrapRect = wrap.getBoundingClientRect();
      const px = e.clientX - wrapRect.left;
      const py = e.clientY - wrapRect.top;
      tip.style.opacity = '1';
      tip.style.left = `${Math.max(4, Math.min(wrapRect.width - 150, px > wrapRect.width * 0.62 ? px - 150 : px + 14))}px`;
      tip.style.top = `${Math.max(4, py - 80)}px`;
    };
    svg.addEventListener('mousemove', showAt);
    svg.addEventListener('pointerdown', showAt);
    svg.addEventListener('mouseleave', () => {
      tip.style.opacity = '0';
      if (cross) cross.setAttribute('opacity', '0');
    });
  }

  function mfChart(mf) {
    const rows = mf || [];
    const valid = rows.filter((r) => r.mainNet != null);
    if (!valid.length) return '<div class="empty-mini">暂无资金流数据</div>';
    const maxAbs = Math.max(...valid.map((r) => Math.abs(r.mainNet)), 1);
    const cols = rows
      .map((r) => {
        if (r.mainNet == null) {
          return `<div class="mf-col"><div class="mf-bars"></div><span class="mf-date">${fmtDateShort(r.date)}</span></div>`;
        }
        const v = r.mainNet / 1e4;
        const h = Math.max(2, (Math.abs(r.mainNet) / maxAbs) * 46);
        return `<div class="mf-col" title="${fmtDateShort(r.date)} ${fmtSignedYi(v)}">
          <div class="mf-bars"><i class="mf-bar ${r.mainNet >= 0 ? 'pos' : 'neg'}" style="height:${h}%"></i></div>
          <span class="mf-date">${fmtDateShort(r.date)}</span>
        </div>`;
      })
      .join('');
    return `<div class="mf-chart"><div class="mf-plot"><i class="mf-baseline"></i>${cols}</div></div>
      <div class="mf-legend"><span>红：主力净流入</span><span>绿：主力净流出</span></div>`;
  }

  /* ---------------- UI helpers ---------------- */

  function bindEvents() {
    $$('.mode-tab').forEach((b) =>
      b.addEventListener('click', () => {
        if (state.mode === b.dataset.mode) return;
        state.mode = b.dataset.mode;
        syncModeUI(true);
      }),
    );
    $('#dateSelect').addEventListener('change', (e) => {
      state.date = e.target.value;
      state.detailCache.clear();
      applyScreen();
    });
    $('#refreshBtn').addEventListener('click', handleRefresh);
    $('#reviewBtn').addEventListener('click', openReviewModal);
    $('#reviewClose').addEventListener('click', closeReviewModal);
    $('#reviewModal').addEventListener('click', (e) => {
      if (e.target === $('#reviewModal')) {
        closeReviewModal();
        return;
      }
      const open = e.target.closest('[data-review-open]');
      if (open) {
        const code = open.dataset.reviewOpen;
        closeReviewModal();
        openStock(code);
        return;
      }
      if (e.target.closest('[data-review-again]')) {
        $('#reviewInput').focus();
        $('#reviewInput').select();
      }
    });
    $('#reviewForm').addEventListener('submit', (e) => {
      e.preventDefault();
      loadReview($('#reviewInput').value);
    });
    $('#weightsBtn').addEventListener('click', () => toggleWeightPanel());
    $('#weightApply').addEventListener('click', () => {
      applyScreen();
      toast('因子权重已应用');
    });
    $('#weightReset').addEventListener('click', () => {
      if (state.defaults) {
        state.weights[state.mode] = { ...state.defaults.weights[state.mode] };
        renderWeightPanel();
        applyScreen();
        toast('已恢复默认权重');
      }
    });
    $('#weightGrid').addEventListener('input', (e) => {
      const input = e.target.closest('input[data-key]');
      if (!input) return;
      const key = input.dataset.key;
      if (!state.weights[state.mode]) state.weights[state.mode] = {};
      state.weights[state.mode][key] = Number(input.value);
      input.closest('.weight-item').querySelector('.weight-val').textContent = input.value;
    });
    [
      '#boardFilter',
      '#amountFilter',
      '#turnoverFilter',
      '#listStageFilter',
      '#mvFilter',
      '#industryFilter',
      '#gainFilter',
      '#yinDaysFilter',
      '#flowTypeFilter',
      '#hotThemeFilter',
    ].forEach((sel) => $(sel).addEventListener('change', () => applyScreen()));
    ['toggleST', 'toggleBroken', 'toggleBJ'].forEach((id) =>
      $(`#${id}`).addEventListener('click', () => {
        $(`#${id}`).classList.toggle('active');
        applyScreen();
      }),
    );
    let kwTimer = null;
    $('#keywordInput').addEventListener('input', () => {
      clearTimeout(kwTimer);
      kwTimer = setTimeout(applyScreen, 360);
    });
    $('#resetBtn').addEventListener('click', resetFilters);
    $('#emptyReset').addEventListener('click', resetFilters);
    $('#retryBtn').addEventListener('click', retryBuild);
    $('#drawerClose').addEventListener('click', closeDrawer);
    $('#drawerOverlay').addEventListener('click', closeDrawer);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!$('#reviewModal').hidden) closeReviewModal();
        else if ($('#drawer').classList.contains('open')) closeDrawer();
      }
    });
    $('#stockList').addEventListener('click', (e) => {
      const row = e.target.closest('.stock-row');
      if (row) openStock(row.dataset.code);
    });
    $('#stockList').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const row = e.target.closest('.stock-row');
      if (row) {
        e.preventDefault();
        openStock(row.dataset.code);
      }
    });
    $('#roleGrid').addEventListener('click', (e) => {
      const item = e.target.closest('.role-item[data-code]');
      if (item) openStock(item.dataset.code);
    });
    $('#sectorList').addEventListener('click', (e) => {
      const row = e.target.closest('.sector-row');
      if (!row) return;
      $('#industryFilter').value = row.dataset.industry;
      applyScreen();
    });
    $('#ladderList').addEventListener('click', (e) => {
      const chip = e.target.closest('.l-stock[data-code]');
      if (chip) openStock(chip.dataset.code);
    });
    $('#resultMeta').addEventListener('click', (e) => {
      const chip = e.target.closest('.filter-chip');
      if (!chip) return;
      if (chip.dataset.clear === 'industry') $('#industryFilter').value = '';
      if (chip.dataset.clear === 'turnover') $('#turnoverFilter').value = '0';
      if (chip.dataset.clear === 'listStage') $('#listStageFilter').value = 'all';
      if (chip.dataset.clear === 'hotTheme') $('#hotThemeFilter').value = '0';
      if (chip.dataset.clear === 'broken') $('#toggleBroken').classList.remove('active');
      if (chip.dataset.clear === 'bj') $('#toggleBJ').classList.remove('active');
      applyScreen();
    });
    $('.model-note [data-scroll]').addEventListener('click', () => {
      $('#method').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    $('#drawerBody').addEventListener('click', (e) => {
      const peer = e.target.closest('.peer-chip');
      if (peer) openStock(peer.dataset.code);
    });
  }

  function resetFilters() {
    $('#boardFilter').value = '1';
    $('#amountFilter').value = '1';
    $('#turnoverFilter').value = '5';
    $('#listStageFilter').value = 'all';
    $('#mvFilter').value = '';
    $('#industryFilter').value = '';
    $('#gainFilter').value = '5';
    $('#yinDaysFilter').value = '2';
    $('#flowTypeFilter').value = 'total';
    $('#hotThemeFilter').value = '1';
    $('#keywordInput').value = '';
    setToggle('toggleST', true);
    setToggle('toggleBroken', false);
    setToggle('toggleBJ', false);
    state.detailCache.clear();
    applyScreen();
  }

  function setToggle(id, on) {
    $(`#${id}`).classList.toggle('active', Boolean(on));
  }

  function populateDates(dates) {
    const list = dates.filter((d) => d.full);
    if (!list.length) return;
    const sig = list.map((d) => d.date).join(',');
    if (sig !== state.datesSig) {
      state.datesSig = sig;
      $('#dateSelect').innerHTML = list
        .map((d) => `<option value="${d.date}">${fmtDateShort(d.date)} ${weekday(d.date)}</option>`)
        .join('');
    }
    if (state.date) $('#dateSelect').value = state.date;
  }

  function populateIndustries(sectors) {
    if (!sectors || !sectors.length) return;
    const sorted = [...new Set(sectors)].sort((a, b) => a.localeCompare(b, 'zh-CN'));
    const sig = sorted.join('|');
    if (sig === state.sectorsSig) return;
    state.sectorsSig = sig;
    const current = $('#industryFilter').value;
    $('#industryFilter').innerHTML =
      '<option value="">全部板块</option>' +
      sorted.map((s) => `<option value="${escAttr(s)}">${esc(s)}</option>`).join('');
    if (current && sorted.includes(current)) $('#industryFilter').value = current;
  }

  async function retryBuild() {
    try {
      $('#bootError').hidden = true;
      $('#bootMsg').textContent = '正在启动数据构建…';
      $('#bootBar').style.width = '4%';
      await api('/api/refresh', { method: 'POST', body: '{}' });
      pollBoot();
    } catch (err) {
      showBootError(`启动失败：${err.message}`);
    }
  }

  let toastTimer = null;
  function toast(msg, isError = false) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.toggle('error', isError);
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
  }

  /* ---------------- Formatting ---------------- */

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
  function escAttr(v) {
    return esc(v);
  }
  function clamp(v, min, max) {
    const n = Number(v);
    if (!Number.isFinite(n)) return min;
    return Math.min(max, Math.max(min, n));
  }
  function pctClass(v) {
    if (v == null || !Number.isFinite(Number(v))) return 'flat';
    const n = Number(v);
    return n > 0.0001 ? 'up' : n < -0.0001 ? 'down' : 'flat';
  }
  function fmtPct(v) {
    if (v == null || !Number.isFinite(Number(v))) return '—';
    const n = Number(v);
    return `${n > 0 ? '+' : ''}${n.toFixed(2)}%`;
  }
  function fmtYi(v) {
    if (v == null || !Number.isFinite(Number(v))) return '—';
    return `${Number(v).toFixed(2)}亿`;
  }
  function fmtSignedNum(v, unit = '') {
    if (v == null || !Number.isFinite(Number(v))) return '—';
    const n = Number(v);
    return `${n > 0 ? '+' : ''}${n.toFixed(2)}${unit}`;
  }
  function fmtSignedYi(v) {
    if (v == null || !Number.isFinite(Number(v))) return '—';
    return `${v > 0 ? '+' : ''}${Number(v).toFixed(2)}亿`;
  }
  function fmtSignedWan(v) {
    if (v == null || !Number.isFinite(Number(v))) return '—';
    const n = Number(v);
    if (Math.abs(n) >= 10000) return `${n > 0 ? '+' : ''}${(n / 10000).toFixed(2)}亿`;
    return `${n > 0 ? '+' : ''}${Math.round(n)}万`;
  }
  function fmtWanAbs(v) {
    if (v == null || !Number.isFinite(Number(v))) return '—';
    const n = Math.abs(Number(v));
    if (n >= 10000) return `${(n / 10000).toFixed(2)}亿`;
    return `${Math.round(n)}万`;
  }
  function fmtDate(d) {
    if (!d) return '—';
    return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
  }
  function fmtDateShort(d) {
    if (!d) return '—';
    return `${d.slice(4, 6)}-${d.slice(6, 8)}`;
  }
  function formatCnDate(d) {
    if (!d) return '—';
    return `${d.slice(0, 4)}年${Number(d.slice(4, 6))}月${Number(d.slice(6, 8))}日`;
  }
  function weekday(d) {
    if (!d) return '';
    const dt = new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(4, 6)) - 1, Number(d.slice(6, 8))));
    return ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][dt.getUTCDay()];
  }
  function fmtDateTime(iso) {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleString('zh-CN', {
        timeZone: 'Asia/Shanghai',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
    } catch {
      return iso;
    }
  }
  function badgeClass(s) {
    if (s.boardType === 'broken' || s.broken) return 'broken';
    if (s.board >= 5) return 'b5';
    if (s.board >= 4) return 'b4';
    if (s.board >= 3) return 'b3';
    if (s.board >= 2) return 'b2';
    if (s.board >= 1 || s.boardType === 'nday' || s.boardType === 'first') return 'b1';
    return 'none';
  }
  function marketPillClass(market) {
    if (market === '创业板') return 'cyb';
    if (market === '科创板') return 'kcb';
    if (market === '北交所') return 'bj';
    return '';
  }
})();
