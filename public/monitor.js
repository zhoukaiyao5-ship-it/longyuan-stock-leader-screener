(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const state = {
    data: null,
    selected: null,
    filter: 'all',
    auto: true,
    loading: false,
    timer: null,
    lastFetchAt: 0,
    error: null,
  };

  const STATUS_META = {
    强承接: { cls: 'strong' },
    承接中: { cls: 'absorbing' },
    抛压失控: { cls: 'danger' },
    强势封板: { cls: 'sealed' },
    观察: { cls: 'neutral' },
    数据不足: { cls: 'neutral' },
  };

  const FILTERS = [
    { key: 'all', label: '全部' },
    { key: 'strong', label: '强承接' },
    { key: 'absorbing', label: '承接中' },
    { key: 'danger', label: '抛压失控' },
    { key: 'sealed', label: '强势封板' },
    { key: 'neutral', label: '观察/数据不足' },
  ];

  document.addEventListener('DOMContentLoaded', init);

  function init() {
    bind();
    load(true);
  }

  function bind() {
    $('#refreshBtn').addEventListener('click', () => load(true));
    $('#autoToggle').addEventListener('change', (e) => {
      state.auto = e.target.checked;
      schedule();
      updateUpdateText();
    });
    $('#filterRow').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-filter]');
      if (!btn) return;
      state.filter = btn.dataset.filter;
      const visible = visibleItems();
      if (!visible.some((x) => x.code === state.selected)) {
        state.selected = visible[0]?.code || null;
      }
      renderFilters();
      renderList();
      renderDetail();
    });
    const selectCard = (card) => {
      if (!card) return;
      state.selected = card.dataset.code;
      renderList();
      renderDetail();
      if (window.innerWidth <= 1080) $('#detailPanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    $('#monitorList').addEventListener('click', (e) => {
      selectCard(e.target.closest('[data-code]'));
    });
    $('#monitorList').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const card = e.target.closest('[data-code]');
      if (!card) return;
      e.preventDefault();
      selectCard(card);
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && state.auto && state.data?.market?.isOpen) {
        const interval = intervalMs();
        if (Date.now() - state.lastFetchAt >= interval) load(false);
      }
    });
  }

  function intervalMs() {
    return state.data?.market?.isOpen ? 8000 : 60000;
  }

  function scheduleLunchWake(market) {
    const time = String(market.beijingTime || '').split(' ')[1] || '';
    const m = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(time);
    if (!m) return;
    const now = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    const target = 13 * 3600;
    const delay = Math.max(2000, (target - now) * 1000 + 1500);
    state.timer = setTimeout(() => load(false), Math.min(delay, 2 * 3600 * 1000));
  }

  async function load(manual) {
    if (state.loading) return;
    state.loading = true;
    const btn = $('#refreshBtn');
    btn.disabled = true;
    btn.classList.add('loading');
    try {
      const res = await fetch('/api/monitor/minute', { cache: 'no-store' });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json || json.ok === false) {
        throw new Error(json?.error || `实时接口异常 (${res.status})`);
      }
      state.data = json;
      state.error = null;
      state.lastFetchAt = Date.now();
      $('#errorBanner').hidden = true;
      if (!state.selected || !json.leaders.some((x) => x.code === state.selected)) {
        const visible = filterItems(json.leaders, state.filter);
        state.selected = visible[0]?.code || json.leaders[0]?.code || null;
      }
      renderAll();
    } catch (err) {
      state.error = err.message;
      $('#errorBanner').textContent = `行情获取失败：${err.message}${state.data ? '。页面保留上一次成功数据。' : ''}`;
      $('#errorBanner').hidden = false;
      if (!state.data) {
        $('#monitorList').innerHTML = `<div class="monitor-empty">暂时无法获取实时行情。<br/>${esc(err.message)}</div>`;
        $('#topStatusText').textContent = '行情异常';
        $('#topStatus').classList.add('error');
      }
    } finally {
      state.loading = false;
      btn.disabled = false;
      btn.classList.remove('loading');
      schedule();
    }
  }

  function schedule() {
    clearTimeout(state.timer);
    state.timer = null;
    if (!state.auto) {
      updateUpdateText();
      return;
    }
    const market = state.data?.market;
    if (!market?.isOpen) {
      // 午间休市只安排一次 13:00 的恢复；收盘后/周末不主动请求，保留回放。
      if (market?.session === 'lunch') scheduleLunchWake(market);
      updateUpdateText();
      return;
    }
    state.timer = setTimeout(() => load(false), intervalMs());
    updateUpdateText();
  }

  function renderAll() {
    const d = state.data;
    if (!d) return;
    const market = d.market || {};
    const live = d.mode === 'live';
    const delayed = d.mode === 'delayed';
    const autoEl = $('#autoToggle');
    autoEl.disabled = !market.isOpen;
    autoEl.closest('.auto-toggle').classList.toggle('paused', !market.isOpen);
    autoEl.closest('.auto-toggle').title = market.isOpen ? '交易时段自动刷新' : '休市期间已暂停自动刷新';
    $('#marketPill').textContent = live ? '交易中' : delayed ? '交易中 · 延迟' : market.session === 'preopen' ? '未开盘' : '休市回放';
    $('#marketPill').className = 'market-pill ' + (live ? 'open' : 'replay');
    $('#marketClock').textContent = (market.beijingTime || '').split(' ')[1] || '—';
    $('#marketLabel').textContent = live
      ? '盘中实时承接监控'
      : delayed
        ? '交易时段 · 最近逐笔行情延迟'
        : `${market.label} · 最近时段回放`;
    $('#marketSub').textContent = `数据窗口 ${d.leaders[0]?.windowStart || '—'}–${d.lastTickTime || '—'} · ${d.leaders.length} 只前日龙头`;
    const w = d.watchlist;
    $('#watchlistMeta').textContent = w
      ? `监控池：${fmtDate(w.date)} 情绪前 ${w.limitPerMode || 12} + 趋势前 ${w.limitPerMode || 12} · 去重 ${w.count} 只 · 会话 ${fmtDate(w.sessionDate || w.date)}`
      : '监控池：—';
    const top = $('#topStatus');
    top.classList.remove('error', 'warn');
    if (live) {
      $('#topStatusText').textContent = `实时 · ${d.lastTickTime || '更新中'}`;
    } else {
      top.classList.add('warn');
      $('#topStatusText').textContent = delayed ? `行情延迟 · ${d.lastTickTime || '—'}` : `${market.label} · 逐笔回放`;
    }
    renderSummary();
    renderFilters();
    renderList();
    renderDetail();
    updateUpdateText();
  }

  function renderSummary() {
    const d = state.data;
    const s = d.summary || {};
    const last = d.leaders[0] || {};
    const cards = [
      { label: '监控标的', value: s.count || 0, unit: '只', sub: `前日情绪前12 + 趋势前12 · 去重`, cls: '' },
      { label: '强承接', value: s.strong || 0, unit: '只', sub: '多波抛压被大额买盘接住', cls: 'strong' },
      { label: '承接中', value: s.absorbing || 0, unit: '只', sub: '出现有效承接', cls: 'absorbing' },
      { label: '抛压失控', value: s.uncontrolled || 0, unit: '只', sub: '大额卖压未被承接', cls: 'danger' },
      { label: '强势封板', value: s.sealed || 0, unit: '只', sub: '无明显大额抛压', cls: 'sealed' },
      {
        label: '大额抛压 / 承接',
        value: `${fmtWanValue(s.totalSellWan || 0)}`,
        unit: '',
        sub: `承接 ${fmtWanValue(s.totalBuyWan || 0)}`,
        cls: 'flow',
        raw: true,
      },
    ];
    $('#summaryGrid').innerHTML = cards
      .map(
        (c) => `<div class="m-summary-card ${c.cls}">
          <span>${c.label}</span>
          <b>${esc(c.value)}${c.unit ? `<small>${c.unit}</small>` : ''}</b>
          <em>${esc(c.sub)}</em>
        </div>`,
      )
      .join('');
  }

  function renderFilters() {
    const items = state.data?.leaders || [];
    const counts = { all: items.length, strong: 0, absorbing: 0, danger: 0, sealed: 0, neutral: 0 };
    for (const it of items) {
      const cls = STATUS_META[it.status]?.cls || 'neutral';
      counts[cls] = (counts[cls] || 0) + 1;
    }
    $('#filterRow').innerHTML = FILTERS.map(
      (f) => `<button class="m-filter ${state.filter === f.key ? 'active' : ''}" data-filter="${f.key}">
        ${f.label}<b>${counts[f.key] || 0}</b>
      </button>`,
    ).join('');
  }

  function filterItems(items, filter) {
    if (!filter || filter === 'all') return items;
    return items.filter((x) => (STATUS_META[x.status]?.cls || 'neutral') === filter);
  }

  function visibleItems() {
    return filterItems(state.data?.leaders || [], state.filter);
  }

  function renderList() {
    const items = visibleItems();
    const total = state.data?.leaders?.length || 0;
    $('#listCount').textContent = `${items.length} / ${total} 只`;
    if (!state.data) return;
    if (!items.length) {
      $('#monitorList').innerHTML = '<div class="monitor-empty">当前筛选条件下没有标的。<br/>可切换筛选条件或等待下一轮行情。</div>';
      return;
    }
    $('#monitorList').innerHTML = items.map((x) => cardHTML(x)).join('');
  }

  function cardHTML(x) {
    const meta = STATUS_META[x.status] || { cls: 'neutral' };
    const pctCls = pctClass(x.quote.pct);
    const selected = x.code === state.selected ? 'selected' : '';
    const pickText = (x.pick?.modes || []).map((m) => `${m.label}#${m.rank}`).join(' · ');
    const pickTitle = (x.pick?.modes || []).map((m) => `${m.label}第${m.rank}名 ${m.score}分`).join('；');
    return `<article class="m-card status-${meta.cls} ${selected}" data-code="${escAttr(x.code)}" tabindex="0" role="button"
      aria-label="${escAttr(`${x.name}，${x.status}，承接评分 ${x.score}`)}" title="${escAttr((x.reasons || []).join('；'))}">
      <div class="m-top">
        <span class="m-rank">${String(x.rank).padStart(2, '0')}</span>
        <div class="m-ident">
          <div class="m-name">${esc(x.name)}<span class="code">${esc(x.code)}</span></div>
          <div class="m-price-line"><span class="price">${fmtPrice(x.quote.price)}</span><span class="${pctCls}">${fmtPct(x.quote.pct)}</span></div>
          <div class="m-pick" title="${escAttr(pickTitle)}">${esc(pickText || '前日龙头')}</div>
        </div>
        <span class="m-status ${meta.cls}">${esc(x.status)}</span>
        <div class="m-score"><b>${x.score.toFixed(1)}</b><small>承接分</small></div>
      </div>
      <div class="m-flow">
        <div><span>大额抛压</span><b class="sell">${fmtWanValue(x.largeSellWan)}</b></div>
        <div><span>大额承接</span><b class="buy">${fmtWanValue(x.largeBuyWan)}</b></div>
        <div><span>净承接</span><b class="${pctClass(x.netLargeWan)}">${fmtSignedWan(x.netLargeWan)}</b></div>
        <div><span>波次 / 承接</span><b>${x.waveCount} / ${x.absorbedWaves}</b></div>
        <div><span>承接率</span><b>${x.absorptionRate}%</b></div>
      </div>
      <div class="m-bottom">
        <div class="m-reasons">${(x.reasons || []).slice(0, 2).map((r) => `<span>${esc(r)}</span>`).join('　')}</div>
        <div class="m-spark">${sparkline(x.spark, meta.cls)}</div>
      </div>
    </article>`;
  }

  function renderDetail() {
    const item = state.data?.leaders?.find((x) => x.code === state.selected);
    const panel = $('#detailPanel');
    if (!item) {
      panel.innerHTML = `<div class="detail-placeholder">
        <div class="placeholder-mark">承</div>
        <h3>选择左侧股票</h3>
        <p>查看分时走势、抛压波次与逐笔大单明细。</p>
      </div>`;
      return;
    }
    const meta = STATUS_META[item.status] || { cls: 'neutral' };
    const waves = (item.waves || []).slice().reverse();
    const waveRows = waves.length
      ? waves
          .slice(0, 12)
          .map(
            (w) => `<div class="wave-row">
              <span>${esc(w.startTime)}–${esc(w.endTime)}</span>
              <b>卖 ${fmtWanValue(w.sellWan)} · 承接 ${fmtWanValue(w.buyWan)}</b>
              <em class="${w.absorbed ? 'ok' : 'no'}">${w.absorbed ? '已承接' : '未承接'}</em>
            </div>`,
          )
          .join('')
      : '<div class="monitor-empty" style="padding:12px 0;font-size:9px">暂无满足阈值的大额抛压波次</div>';
    const tickRows = (item.recentLarge || [])
      .map(
        (t) => `<tr>
          <td>${esc(t.time)}</td>
          <td class="${t.direction === 'buy' ? 'buy' : t.direction === 'sell' ? 'sell' : ''}">${t.direction === 'buy' ? '主买' : t.direction === 'sell' ? '主卖' : '中性'}</td>
          <td>${fmtWanValue(t.amountWan)}</td>
          <td>${fmtPrice(t.price)}</td>
          <td>${t.orderCount}</td>
          <td>${fmtWanValue(t.perOrderWan)}</td>
        </tr>`,
      )
      .join('');
    const metrics = [
      ['大额抛压', fmtWanValue(item.largeSellWan), 'sell'],
      ['大额承接', fmtWanValue(item.largeBuyWan), 'buy'],
      ['净承接', fmtSignedWan(item.netLargeWan), pctClass(item.netLargeWan)],
      ['波次 / 承接', `${item.waveCount} / ${item.absorbedWaves}`, ''],
      ['承接率', `${item.absorptionRate}%`, item.absorptionRate >= 50 ? 'up' : ''],
      ['逐笔均价', fmtPrice(item.vwap), ''],
    ];
    panel.innerHTML = `
      <div class="d-head">
        <div>
          <h3>${esc(item.name)} <span>${esc(item.code)}</span></h3>
          <div class="d-sub">
            <span class="m-status ${meta.cls}">${esc(item.status)}</span>
            <span class="m-status neutral">承接分 ${item.score.toFixed(1)}</span>
          </div>
        </div>
        <div class="d-head-price">
          <b class="${pctClass(item.quote.pct)}">${fmtPrice(item.quote.price)}</b>
          <span class="${pctClass(item.quote.pct)}">${fmtPct(item.quote.pct)}</span>
        </div>
      </div>
      <div class="d-reasons">
        ${(item.pick?.modes || [])
          .map((m) => `<p>· 前日${m.label}龙头 #${m.rank} · ${m.score}分 · ${m.boardLabel}</p>`)
          .join('')}
        ${(item.reasons || []).map((r) => `<p>· ${esc(r)}</p>`).join('')}
        <p>· 成交额 ${item.quote.amountYi}亿 · 换手 ${item.quote.turnover}% · 逐笔 ${item.tickCount} 笔（${item.windowStart || '—'}–${item.windowEnd || '—'}）</p>
      </div>
      <div class="d-metrics">
        ${metrics.map(([label, value, cls]) => `<div class="d-metric"><span>${label}</span><b class="${cls}">${value}</b></div>`).join('')}
      </div>
      <div class="m-chart-wrap">${chartSVG(item)}</div>
      <div class="m-chart-legend">
        <span><i style="background:#f0c46a"></i>价格</span>
        <span><i style="background:#58c8ff"></i>逐笔均价</span>
        <span><i style="background:#ff4d63"></i>主动买量</span>
        <span><i style="background:#21c795"></i>主动卖量</span>
        <span><i style="background:#ff4d63;height:5px;width:5px;border-radius:50%;vertical-align:0"></i>抛压波次</span>
      </div>
      <div class="d-block">
        <h4><span>抛压波次（近 ${item.waveCount} 次）</span><span>卖出 → 承接</span></h4>
        <div class="wave-list">${waveRows}</div>
      </div>
      <div class="d-block">
        <h4><span>最近大额成交（3秒聚合）</span><span>金额 / 价格 / 笔数</span></h4>
        <table class="ticks-table">
          <thead><tr><th>时间</th><th>方向</th><th>金额</th><th>价格</th><th>笔数</th><th>单笔均额</th></tr></thead>
          <tbody>${tickRows || '<tr><td colspan="6" style="text-align:center;color:var(--muted-2)">暂无</td></tr>'}</tbody>
        </table>
      </div>
      <div class="d-note">
        大额阈值约 ${item.largeThresholdWan}万/3秒；承接为代理判定，不代表交易所真实逐笔委托。数据来源：东方财富公开接口。
      </div>`;
  }

  function chartSVG(item) {
    const points = item.spark || [];
    if (points.length < 2) return '<div class="monitor-empty" style="padding:20px 0">暂无分时数据</div>';
    const W = 760;
    const H = 230;
    const L = 8;
    const R = 42;
    const T = 12;
    const B = 16;
    const VH = 34;
    const GAP = 13;
    const priceH = H - T - B - VH - GAP;
    const closes = points.map((p) => p.price);
    const vwap = item.vwap || closes[closes.length - 1];
    let maxP = Math.max(...closes, vwap);
    let minP = Math.min(...closes, vwap);
    const pad = (maxP - minP) * 0.1 || 0.02;
    maxP += pad;
    minP -= pad;
    const n = points.length;
    const step = (W - L - R) / n;
    const x = (i) => L + step * (i + 0.5);
    const y = (p) => T + ((maxP - p) / (maxP - minP)) * priceH;
    const maxVol = Math.max(...points.map((p) => p.amountWan || 0), 1);
    const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.price).toFixed(1)}`).join(' ');
    const area = `${line} L${x(n - 1).toFixed(1)} ${(T + priceH).toFixed(1)} L${x(0).toFixed(1)} ${(T + priceH).toFixed(1)} Z`;
    const grid = [0, 1, 2, 3]
      .map((i) => {
        const price = maxP - ((maxP - minP) * i) / 3;
        const yy = y(price);
        return `<line x1="${L}" y1="${yy.toFixed(1)}" x2="${W - R}" y2="${yy.toFixed(1)}" stroke="rgba(38,50,70,.4)" stroke-dasharray="2 4"/>
          <text x="${W - R + 6}" y="${(yy + 3).toFixed(1)}" fill="#5e6b7f" font-size="8" font-family="Bahnschrift,Consolas,monospace">${price.toFixed(2)}</text>`;
      })
      .join('');
    const volTop = T + priceH + GAP;
    const vols = points
      .map((p, i) => {
        const h = Math.max(1, ((p.amountWan || 0) / maxVol) * VH);
        const color = p.direction === 'buy' ? '#ff4d63' : p.direction === 'sell' ? '#21c795' : '#5e6b7f';
        return `<rect x="${(x(i) - Math.max(1, step * 0.3)).toFixed(1)}" y="${(volTop + VH - h).toFixed(1)}" width="${Math.max(
          1,
          step * 0.6,
        ).toFixed(1)}" height="${h.toFixed(1)}" fill="${color}" opacity=".32"/>`;
      })
      .join('');
    const labelsEvery = Math.max(1, Math.ceil(n / 6));
    const labels = points
      .map((p, i) => {
        if (i % labelsEvery !== 0 && i !== n - 1) return '';
        return `<text x="${x(i).toFixed(1)}" y="${H - 2}" fill="#5e6b7f" font-size="7.5" text-anchor="middle" font-family="Bahnschrift,Consolas,monospace">${esc(
          String(p.time).slice(0, 5),
        )}</text>`;
      })
      .join('');
    const indexByTime = new Map(points.map((p, i) => [p.time, i]));
    const markers = (item.waves || [])
      .map((w) => {
        const idx = indexByTime.get(w.startTime);
        if (idx == null) return '';
        const xx = x(idx);
        return `<line x1="${xx.toFixed(1)}" y1="${T}" x2="${xx.toFixed(1)}" y2="${(volTop + VH).toFixed(
          1,
        )}" stroke="rgba(255,77,99,.35)" stroke-dasharray="2 3"/>
          <circle cx="${xx.toFixed(1)}" cy="${T + 4}" r="2" fill="${w.absorbed ? '#f0c46a' : '#ff4d63'}"/>`;
      })
      .join('');
    return `<svg class="m-chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">
      ${grid}
      <path d="${area}" fill="url(#chartFill)" opacity=".28"/>
      <defs><linearGradient id="chartFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f0c46a"/><stop offset="1" stop-color="#f0c46a" stop-opacity="0"/></linearGradient></defs>
      <path d="${line}" fill="none" stroke="#f0c46a" stroke-width="1.4"/>
      <line x1="${L}" y1="${y(vwap).toFixed(1)}" x2="${W - R}" y2="${y(vwap).toFixed(1)}" stroke="#58c8ff" stroke-width=".9" stroke-dasharray="4 3" opacity=".8"/>
      ${vols}
      ${markers}
      ${labels}
      <text x="${W - R + 6}" y="${volTop + 8}" fill="#5e6b7f" font-size="7.5" font-family="Bahnschrift,Consolas,monospace">VOL</text>
    </svg>`;
  }

  function sparkline(points, cls) {
    if (!points || points.length < 2) return '';
    const W = 138;
    const H = 30;
    const vals = points.map((p) => p.price);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const span = max - min || 0.01;
    const step = W / points.length;
    const path = points
      .map((p, i) => `${i ? 'L' : 'M'}${(i * step + step / 2).toFixed(1)} ${(H - 2 - ((p.price - min) / span) * (H - 6)).toFixed(1)}`)
      .join(' ');
    const color = cls === 'strong' ? '#f0c46a' : cls === 'absorbing' ? '#58c8ff' : cls === 'danger' ? '#ff4d63' : cls === 'sealed' ? '#ffb38b' : '#8b98ac';
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><path d="${path}" fill="none" stroke="${color}" stroke-width="1.2" opacity=".85"/></svg>`;
  }

  function updateUpdateText() {
    if (!state.data) return;
    const d = state.data;
    const time = new Date(d.generatedAt).toLocaleTimeString('zh-CN', {
      timeZone: 'Asia/Shanghai',
      hour12: false,
    });
    const market = d.market || {};
    let next;
    if (!state.auto) next = ' · 自动刷新已关闭';
    else if (!market.isOpen) {
      next = market.session === 'lunch' ? ' · 13:00 自动恢复' : ' · 休市自动刷新已暂停';
    } else {
      next = ` · 自动 ${intervalMs() / 1000}s`;
    }
    const label = d.mode === 'live' ? '实时' : d.mode === 'delayed' ? '延迟' : '回放';
    $('#lastUpdate').textContent = `${label} ${time}${next}`;
  }

  function fmtDate(d) {
    if (!d) return '—';
    return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
  }
  function fmtPrice(v) {
    if (v == null || !Number.isFinite(Number(v))) return '—';
    return Number(v).toFixed(2);
  }
  function fmtPct(v) {
    if (v == null || !Number.isFinite(Number(v))) return '—';
    const n = Number(v);
    return `${n > 0 ? '+' : ''}${n.toFixed(2)}%`;
  }
  function pctClass(v) {
    if (v == null || !Number.isFinite(Number(v))) return 'flat';
    const n = Number(v);
    return n > 0.0001 ? 'up' : n < -0.0001 ? 'down' : 'flat';
  }
  function fmtWanValue(v) {
    if (v == null || !Number.isFinite(Number(v))) return '—';
    const n = Math.abs(Number(v));
    if (n >= 10000) return `${(n / 10000).toFixed(2)}亿`;
    return `${Math.round(n)}万`;
  }
  function fmtSignedWan(v) {
    if (v == null || !Number.isFinite(Number(v))) return '—';
    const n = Number(v);
    return `${n > 0 ? '+' : ''}${n >= 10000 || n <= -10000 ? `${(n / 10000).toFixed(2)}亿` : `${Math.round(n)}万`}`;
  }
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
})();
