'use strict';
// The dashboard page. Plain JS, no build step: fetch from the API, render HTML/SVG.
(() => {
  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const fmt = {
    pct: (x) => (x == null ? '–' : `${(x * 100).toFixed(x < 0.01 ? 2 : 1)}%`),
    ms: (x) => (x == null ? '–' : `${Math.round(x).toLocaleString('en-US')} ms`),
    money: (x) => (x == null ? '–' : `$${x.toLocaleString('en-US', { minimumFractionDigits: x >= 100 ? 0 : 2, maximumFractionDigits: x >= 100 ? 0 : 2 })}`),
    num: (x) => (x == null ? '–' : x.toLocaleString('en-US')),
    compact: (x) => (x == null ? '–' : new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(x)),
    day: (d) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }),
  };
  const STATUS_WORD = { red: 'worse', amber: 'watch', green: 'steady', grey: 'n/a' };
  const NOTE_WORD = { duplicate: 'Duplicate', 'out-of-order': 'Order', reassigned: 'Service corrected', renamed: 'Renamed', 'negative-cost': 'Cost sign', 'missing-p95': 'Missing p95', observation: 'Observation', dropped: 'Dropped' };
  const mark = (status) => `<span class="mark ${esc(status)}">${STATUS_WORD[status] || esc(status)}</span>`;

  const FILTER_KEYS = ['service', 'from', 'to', 'q'];
  const ROW_LIMIT = 40;
  const state = { service: '', from: '', to: '', q: '', allRows: false };
  let meta = null;

  // ---------- API and URL ----------
  async function api(path, params = {}) {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v)).toString();
    const res = await fetch(path + (qs ? `?${qs}` : ''));
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `Request failed (${res.status}).`);
    return body;
  }
  const filters = () => ({ service: state.service, from: state.from, to: state.to });

  function readUrl() {
    const p = new URLSearchParams(location.search);
    for (const k of FILTER_KEYS) state[k] = p.get(k) || '';
  }
  function writeUrl() {
    const p = new URLSearchParams();
    for (const k of FILTER_KEYS) if (state[k]) p.set(k, state[k]);
    const qs = p.toString();
    history.replaceState(null, '', qs ? `?${qs}` : location.pathname);
  }
  function showError(msg) {
    const el = $('#error');
    el.hidden = !msg;
    el.textContent = msg ? `${msg} Use Reset to go back to all data.` : '';
  }

  // ---------- Small helpers ----------
  // "up 80%", "up 3.3×", "down 12%" or "flat", with a tone. For these numbers, up is worse.
  function change(now, before) {
    if (now == null || before == null || before === 0) return { comparable: false };
    const r = now / before;
    if (Math.abs(r - 1) < 0.05) return { comparable: true, text: 'flat', tone: 'muted' };
    if (r < 1) return { comparable: true, text: `down ${Math.round((1 - r) * 100)}%`, tone: 'good' };
    return { comparable: true, text: r >= 2 ? `up ${r.toFixed(1)}×` : `up ${Math.round((r - 1) * 100)}%`, tone: r >= 1.5 ? 'red' : r >= 1.3 ? 'amber' : 'muted' };
  }
  // A round gridline step so the axis reads 0, 1%, 2%, 3%, 4% rather than 0, 1.3%, 2.5%…
  function niceStep(max, ticks) {
    const raw = (max > 0 ? max * 1.05 : 1) / ticks;
    const p = 10 ** Math.floor(Math.log10(raw));
    return [1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= raw);
  }

  // ---------- 1. Brief ----------
  function renderBrief(s) {
    const w = s.windows;
    $('#window-label').textContent = `${fmt.day(w.current.from)}–${fmt.day(w.current.to)} vs ${fmt.day(w.previous.from)}–${fmt.day(w.previous.to)}`;
    const red = s.brief.filter((b) => b.status === 'red').length;
    const amber = s.brief.filter((b) => b.status === 'amber').length;
    const grey = s.brief.some((b) => b.status === 'grey');
    const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
    // "today" only when looking at the latest data; otherwise say which day.
    const when = !meta || w.current.to === meta.to ? 'today' : `as of ${fmt.day(w.current.to)}`;
    $('#headline').textContent =
      red ? `${plural(red, 'service needs', 'services need')} you ${when}.` :
      amber ? `${plural(amber, 'service is', 'services are')} worth a look ${when}.` :
      grey ? 'Pick at least 14 days to compare weeks.' : `Nothing needs you ${when}.`;
    $('#brief').innerHTML = s.brief
      .map((b) => `<li>${mark(b.status)}<span>${b.service ? `<strong>${esc(b.service)}</strong> ` : ''}${esc(b.text)}</span></li>`)
      .join('');
    $('#rule-text').textContent = s.rule.text;
  }

  // ---------- 2. KPIs ----------
  function renderKpis(s) {
    const k = s.kpis;
    const card = (q, label, value, now, before, extra = '') => {
      const c = change(now, before);
      const delta = c.comparable
        ? `<span class="tone-${c.tone}">${esc(c.text)}</span> on the week before${extra}`
        : 'No earlier week in this range to compare with.';
      return `<article class="kpi">
        <p class="label">${esc(label)}</p>
        <p class="q">${esc(q)}</p>
        <div class="value">${value}</div>
        <p class="delta">${delta}</p>
      </article>`;
    };
    const scope = state.service ? state.service : 'all services';
    const p95 = k.worstP95;
    const p95Extra = !state.service && p95.previousWorstService && p95.previousWorstService !== p95.service
      ? `. Last week the slowest was ${esc(p95.previousWorstService)}.` : '';
    $('#kpis').innerHTML = [
      card('Is anything broken?', `Error rate · ${scope}`, fmt.pct(k.errorRate.current),
        k.errorRate.current, k.errorRate.previous, ` (was ${fmt.pct(k.errorRate.previous)})`),
      card('Where is it slow?', state.service ? `p95 latency · ${scope}` : 'Slowest service · p95',
        `${fmt.ms(p95.current)}${p95.service && !state.service ? `<small>${esc(p95.service)}</small>` : ''}`,
        p95.current, p95.previous, ` (was ${fmt.ms(p95.previous)})${p95Extra}`),
      card('Is spend drifting?', `Cost per 1M requests · ${scope}`, fmt.money(k.costPerMillion.current),
        k.costPerMillion.current, k.costPerMillion.previous, `. ${fmt.money(k.cost.current)} spent this week.`),
    ].join('');
  }

  // ---------- 3. Service table ----------
  function sparkline(points, status) {
    const vals = points.map((p) => p.errorRate);
    const max = Math.max(...vals.filter((v) => v != null), 0.0001);
    const W = 120, H = 26;
    const step = points.length > 1 ? W / (points.length - 1) : 0;
    const d = vals.map((v, i) => (v == null ? '' : `${i === 0 ? 'M' : 'L'}${(i * step).toFixed(1)},${(H - 2 - (v / max) * (H - 4)).toFixed(1)}`)).join('');
    const color = status === 'red' || status === 'amber' ? `var(--${status})` : 'var(--grey)';
    return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Daily error rate, peak ${fmt.pct(max)}"><path d="${d}" fill="none" stroke="${color}" stroke-width="1.5"/></svg>`;
  }
  function renderServices(s) {
    $('#services tbody').innerHTML = s.services.map((x) => `
      <tr class="${x.service === state.service ? 'selected' : ''}">
        <td>${mark(x.status)}</td>
        <td><button class="svc-btn" data-service="${esc(x.service)}" title="Focus on ${esc(x.service)}">${esc(x.service)}</button><span class="region">${esc(x.region)}</span></td>
        <td class="num">${fmt.compact(x.current.requests)}</td>
        <td class="num">${fmt.pct(x.current.errorRate)}<span class="was">was ${fmt.pct(x.previous.errorRate)}</span></td>
        <td class="num">${fmt.ms(x.current.p95)}<span class="was">was ${fmt.ms(x.previous.p95)}</span></td>
        <td class="num">${fmt.money(x.current.costPerMillion)}</td>
        <td>${sparkline(x.spark, x.status)}</td>
      </tr>`).join('');
  }

  // ---------- 4. Charts ----------
  // Lines needing attention are coloured, the rest grey. Weekends are shaded.
  // Missing values break the line (a gap), never drop to 0.
  function lineChart(el, series, key, format) {
    const W = 640, H = 230, P = { l: 58, r: 104, t: 12, b: 28 };
    const points = series.flatMap((s) => s.points);
    const dates = [...new Set(points.map((p) => p.date))].sort();
    if (!dates.length) { el.innerHTML = '<p class="empty">No data in this range.</p>'; return; }
    const weekend = new Set(points.filter((p) => p.weekend).map((p) => p.date));
    const idx = Object.fromEntries(dates.map((d, i) => [d, i]));
    const plotW = W - P.l - P.r, plotH = H - P.t - P.b;
    const step = dates.length > 1 ? plotW / (dates.length - 1) : 0;
    const x = (d) => P.l + (dates.length > 1 ? idx[d] * step : plotW / 2);
    const TICKS = 4;
    const tickStep = niceStep(Math.max(0, ...points.map((p) => p[key]).filter((v) => v != null)), TICKS);
    const max = tickStep * TICKS;
    const y = (v) => P.t + plotH * (1 - v / max);

    const colour = (s) =>
      state.service ? 'var(--lime)' : s.status === 'red' ? 'var(--red)' : s.status === 'amber' ? 'var(--amber)' : null;

    let svg = '';
    const band = Math.max(step, 6);
    for (const d of dates) if (weekend.has(d)) svg += `<rect class="wknd" x="${(x(d) - band / 2).toFixed(1)}" y="${P.t}" width="${band.toFixed(1)}" height="${plotH}"/>`;
    for (let i = 0; i <= TICKS; i++) {
      const v = tickStep * i;
      svg += `<line class="grid" x1="${P.l}" x2="${W - P.r}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}"/>`;
      svg += `<text class="tick" x="${P.l - 8}" y="${(y(v) + 3.5).toFixed(1)}" text-anchor="end">${format(v)}</text>`;
    }
    const last = dates.length - 1;
    dates.forEach((d, i) => {
      if (i % 7 === 0 || (i === last && last % 7 >= 3)) svg += `<text class="tick" x="${x(d).toFixed(1)}" y="${H - 8}" text-anchor="middle">${fmt.day(d)}</text>`;
    });

    const ordered = [...series].sort((a, b) => (colour(a) ? 1 : 0) - (colour(b) ? 1 : 0));
    const labels = [];
    for (const s of ordered) {
      const c = colour(s);
      let d = '', pen = false;
      for (const p of s.points) {
        const v = p[key];
        if (v == null) { pen = false; continue; }
        d += `${pen ? 'L' : 'M'}${x(p.date).toFixed(1)},${y(v).toFixed(1)}`;
        pen = true;
      }
      svg += `<path class="line ${c ? 'hi' : 'lo'}" d="${d}"${c ? ` style="stroke:${c}"` : ''}><title>${esc(s.service)}</title></path>`;
      if (c) {
        for (const p of s.points) {
          if (p[key] == null) continue;
          svg += `<circle cx="${x(p.date).toFixed(1)}" cy="${y(p[key]).toFixed(1)}" r="2.6" fill="${c}"><title>${esc(s.service)} · ${fmt.day(p.date)}: ${format(p[key])}</title></circle>`;
        }
        const lastPoint = [...s.points].reverse().find((p) => p[key] != null);
        if (lastPoint) labels.push({ y: y(lastPoint[key]), text: s.service, c });
      }
    }
    // End labels, nudged apart so they don't overlap.
    labels.sort((a, b) => a.y - b.y);
    for (let i = 1; i < labels.length; i++) labels[i].y = Math.max(labels[i].y, labels[i - 1].y + 13);
    for (const l of labels) svg += `<text class="end" x="${W - P.r + 8}" y="${(l.y + 4).toFixed(1)}" style="fill:${l.c}">${esc(l.text)}</text>`;

    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(key)} per day">${svg}</svg>`;
  }
  function renderCharts(ts) {
    lineChart($('#chart-errors'), ts.series, 'errorRate', (v) => `${+(v * 100).toFixed(2)}%`);
    lineChart($('#chart-p95'), ts.series, 'p95', (v) => `${Math.round(v).toLocaleString('en-US')}`);
    const flagged = ts.series.filter((s) => s.status === 'red' || s.status === 'amber').length;
    $('#chart-legend').textContent = state.service
      ? `Showing ${state.service} only. Shaded bands are weekends. A gap means no value was reported that day. p95 in ms.`
      : `${flagged ? 'Coloured lines need attention; grey lines are steady.' : 'All services are steady (grey).'} Shaded bands are weekends. A gap means no value was reported that day. p95 in ms.`;
  }

  // ---------- 5. Rows ----------
  function renderRows(r) {
    const rows = [...r.rows].reverse(); // newest first
    const shown = state.allRows ? rows : rows.slice(0, ROW_LIMIT);
    $('#rows-count').textContent = r.total
      ? `${fmt.num(r.total)} ${r.total === 1 ? 'row' : 'rows'}${state.q ? ` matching "${state.q}"` : ''}, newest first.`
      : `No rows match "${state.q}". Try a service name, a region, a date like 2026-10-21, or "fixed".`;
    $('#rows tbody').innerHTML = shown.map((x) => `
      <tr>
        <td class="num">${esc(x.date)}</td>
        <td>${esc(x.service)}</td>
        <td class="dim">${esc(x.region)}</td>
        <td class="num">${fmt.num(x.requests)}</td>
        <td class="num">${fmt.num(x.errors)}</td>
        <td class="num">${fmt.pct(x.requests ? x.errors / x.requests : null)}</td>
        <td class="num">${x.p95_ms == null ? '<span class="dim">none</span>' : fmt.ms(x.p95_ms)}</td>
        <td class="num">$${x.cost_usd.toFixed(2)}</td>
        <td>${x.flags.map((f) => `<span class="badge">${esc(meta.flagLabels[f] || f)}</span>`).join('')}</td>
      </tr>`).join('');
    const more = $('#rows-more');
    more.hidden = rows.length <= ROW_LIMIT;
    more.textContent = state.allRows ? 'Show fewer' : `Show all ${rows.length}`;
  }

  // ---------- 6. Notes ----------
  function renderNotes(m) {
    $('#notes').innerHTML = m.notes.map((n) => `
      <li><span class="badge">${esc(NOTE_WORD[n.kind] || n.kind)}</span>
        <span>${esc(n.detail)}${n.date || n.service ? `<span class="where">${esc([n.date, n.service].filter(Boolean).join(' · '))}</span>` : ''}</span></li>`).join('');
  }

  // ---------- Wiring ----------
  async function loadRows() {
    try {
      renderRows(await api('/api/rows', { ...filters(), q: state.q }));
    } catch (e) { showError(e.message); }
  }
  async function loadAll() {
    writeUrl();
    $('#f-service').value = state.service;
    $('#f-from').value = state.from;
    $('#f-to').value = state.to;
    $('#f-q').value = state.q;
    try {
      const [s, ts] = await Promise.all([api('/api/summary', filters()), api('/api/timeseries', filters())]);
      showError('');
      renderBrief(s);
      renderKpis(s);
      renderServices(s);
      renderCharts(ts);
      await loadRows();
    } catch (e) {
      showError(e.message);
    }
  }

  function bind() {
    $('#f-service').addEventListener('change', (e) => { state.service = e.target.value; loadAll(); });
    $('#f-from').addEventListener('change', (e) => { state.from = e.target.value; loadAll(); });
    $('#f-to').addEventListener('change', (e) => { state.to = e.target.value; loadAll(); });
    $('#f-reset').addEventListener('click', () => { Object.assign(state, { service: '', from: '', to: '', q: '', allRows: false }); loadAll(); });
    $('#filters').addEventListener('submit', (e) => e.preventDefault());
    $('#services').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-service]');
      if (!btn) return;
      state.service = state.service === btn.dataset.service ? '' : btn.dataset.service;
      loadAll();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    let timer;
    $('#f-q').addEventListener('input', (e) => {
      clearTimeout(timer);
      timer = setTimeout(() => { state.q = e.target.value.trim(); state.allRows = false; writeUrl(); loadRows(); }, 200);
    });
    $('#rows-more').addEventListener('click', () => { state.allRows = !state.allRows; loadRows(); });
  }

  async function start() {
    readUrl();
    bind();
    try {
      meta = await api('/api/meta');
    } catch (e) {
      showError(`Could not load the data: ${e.message}`);
      return;
    }
    $('#data-meta').textContent = `Data ${fmt.day(meta.from)}–${fmt.day(meta.to)} 2026 · ${meta.services.length} services · ${meta.rowCount} rows`;
    $('#f-service').insertAdjacentHTML('beforeend', meta.services.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join(''));
    for (const id of ['#f-from', '#f-to']) { $(id).min = meta.from; $(id).max = meta.to; }
    renderNotes(meta);
    loadAll();
  }

  start();
})();
