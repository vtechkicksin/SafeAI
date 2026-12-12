'use strict';
// Turns clean rows into the numbers the page shows. Pure: no I/O.
//
// Every comparison is "last 7 days vs the 7 days before", so each side holds
// exactly one weekend and normal weekend dips cancel out.

const { isWeekend } = require('./clean');

const DAY_MS = 86400000;

// The alert rule. It is also sent to the page, so the page can explain itself.
const RULE = {
  windowDays: 7,
  red: { errorRateRatio: 2, errorRateFloor: 0.01, p95Ratio: 1.5 },
  amber: { ratio: 1.3 },
  text:
    'Each service compares its last 7 days with the 7 days before. ' +
    'Red: error rate at least doubled and is 1% or more, or p95 latency up 50% or more. ' +
    'Amber: error rate or p95 up 30% or more. Green: otherwise. Grey: not enough history.',
};

const STATUS_ORDER = { red: 0, amber: 1, green: 2, grey: 3 };

function addDays(date, n) {
  return new Date(new Date(date + 'T00:00:00Z').getTime() + n * DAY_MS).toISOString().slice(0, 10);
}

// How each cleaning flag is shown on the page. Search matches these words too,
// so what you can see is what you can search for.
const FLAG_LABELS = {
  reassigned: 'service corrected',
  renamed: 'name fixed',
  'cost-sign-fixed': 'cost sign fixed',
  'p95-missing': 'no p95',
};

function searchText(r) {
  const parts = [r.date, r.service, r.region, ...r.flags, ...r.flags.map((f) => FLAG_LABELS[f] || f)];
  if (r.flags.length) parts.push('fixed on load'); // "fixed" finds every row the cleaning touched
  return parts.join(' ').toLowerCase();
}

function filterRows(rows, { service, from, to, q } = {}) {
  const needle = (q || '').trim().toLowerCase();
  return rows.filter(
    (r) =>
      (!service || r.service === service) &&
      (!from || r.date >= from) &&
      (!to || r.date <= to) &&
      (!needle || searchText(r).includes(needle))
  );
}

// Sums for a set of rows. Rates are weighted by requests (total errors / total
// requests), not an average of daily rates, so a quiet day can't skew them.
// p95 is the request-weighted average of the daily p95s that exist; days with
// no p95 are skipped, never counted as 0.
function totals(rows) {
  let requests = 0, errors = 0, cost = 0, p95Sum = 0, p95Weight = 0;
  for (const r of rows) {
    requests += r.requests;
    errors += r.errors;
    cost += r.cost_usd;
    if (r.p95_ms !== null) { p95Sum += r.p95_ms * r.requests; p95Weight += r.requests; }
  }
  return {
    days: new Set(rows.map((r) => r.date)).size,
    requests,
    errors,
    errorRate: requests ? errors / requests : null,
    p95: p95Weight ? Math.round(p95Sum / p95Weight) : null,
    cost: Math.round(cost * 100) / 100,
    costPerMillion: requests ? Math.round((cost / requests) * 1e6 * 100) / 100 : null,
  };
}

function ratio(now, before) {
  if (now === null || before === null || before === 0) return null;
  return now / before;
}

// The two 7-day windows ending on `end`.
function windows(end) {
  const n = RULE.windowDays;
  return {
    current: { from: addDays(end, -(n - 1)), to: end },
    previous: { from: addDays(end, -(2 * n - 1)), to: addDays(end, -n) },
  };
}

function compare(rows, end) {
  const w = windows(end);
  return { current: totals(filterRows(rows, w.current)), previous: totals(filterRows(rows, w.previous)) };
}

function status({ current, previous }) {
  if (!current.requests || !previous.requests) return 'grey';
  const e = ratio(current.errorRate, previous.errorRate);
  const p = ratio(current.p95, previous.p95);
  const errorsAppeared = previous.errorRate === 0 && current.errorRate >= RULE.red.errorRateFloor;
  if (errorsAppeared ||
      (e !== null && e >= RULE.red.errorRateRatio && current.errorRate >= RULE.red.errorRateFloor) ||
      (p !== null && p >= RULE.red.p95Ratio)) return 'red';
  if ((e !== null && e >= RULE.amber.ratio) || (p !== null && p >= RULE.amber.ratio)) return 'amber';
  return 'green';
}

const pct = (x) => (x === null ? 'n/a' : `${(x * 100).toFixed(x < 0.01 ? 2 : 1)}%`);
const ms = (x) => (x === null ? 'n/a' : `${x.toLocaleString('en-US')} ms`);

// Plain sentences for the top of the page, worst first.
function brief(services) {
  const flagged = services.filter((s) => s.status === 'red' || s.status === 'amber');
  const lines = flagged.map((s) => ({
    status: s.status,
    service: s.service,
    text:
      `${s.status === 'red' ? 'is getting worse' : 'is worth a look'}: ` +
      `error rate ${pct(s.current.errorRate)} (was ${pct(s.previous.errorRate)} the week before), ` +
      `p95 ${ms(s.current.p95)} (was ${ms(s.previous.p95)}).`,
  }));
  const steady = services.filter((s) => s.status === 'green').length;
  if (steady) {
    lines.push({
      status: 'green',
      service: null,
      text: flagged.length
        ? `The other ${steady} ${steady === 1 ? 'service is' : 'services are'} steady.`
        : `All ${steady} ${steady === 1 ? 'service is' : 'services are'} steady week on week.`,
    });
  }
  const grey = services.filter((s) => s.status === 'grey').length;
  if (grey) lines.push({ status: 'grey', service: null, text: `${grey} can't be judged: the range needs at least 14 days.` });
  return lines;
}

// One row of the service table, with a daily error-rate sparkline.
function serviceSummary(rows, service, end) {
  const own = rows.filter((r) => r.service === service);
  const cmp = compare(own, end);
  return {
    service,
    region: own.length ? own[0].region : null,
    status: status(cmp),
    current: cmp.current,
    previous: cmp.previous,
    spark: own.map((r) => ({ date: r.date, errorRate: r.requests ? r.errors / r.requests : null })),
  };
}

// Everything the top of the page needs, for the chosen service and date range.
function summary(data, { service, from, to } = {}) {
  const range = { from: from || data.from, to: to || data.to };
  const inRange = filterRows(data.rows, range);
  const end = inRange.length ? inRange[inRange.length - 1].date : range.to;

  const services = data.services
    .map((s) => serviceSummary(inRange, s, end))
    .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || (b.current.errorRate || 0) - (a.current.errorRate || 0));

  const scoped = service ? services.filter((s) => s.service === service) : services;
  const scopedRows = service ? inRange.filter((r) => r.service === service) : inRange;
  const cmp = compare(scopedRows, end);
  const worstBy = (side) =>
    scoped.filter((s) => s[side].p95 !== null).reduce((w, s) => (!w || s[side].p95 > w[side].p95 ? s : w), null);
  const worstNow = worstBy('current');
  const worstBefore = worstBy('previous');

  return {
    range,
    windows: windows(end),
    rule: RULE,
    brief: brief(scoped),
    kpis: {
      errorRate: { current: cmp.current.errorRate, previous: cmp.previous.errorRate },
      worstP95: {
        service: worstNow ? worstNow.service : null,
        current: worstNow ? worstNow.current.p95 : null,
        previous: worstNow ? worstNow.previous.p95 : null,
        previousWorstService: worstBefore ? worstBefore.service : null,
      },
      costPerMillion: { current: cmp.current.costPerMillion, previous: cmp.previous.costPerMillion },
      requests: { current: cmp.current.requests, previous: cmp.previous.requests },
      cost: { current: cmp.current.cost, previous: cmp.previous.cost },
    },
    services,
  };
}

// Daily points per service, for the charts. Missing p95 stays null (a gap).
function timeseries(data, { service, from, to } = {}) {
  const rows = filterRows(data.rows, { service, from, to });
  const statusOf = Object.fromEntries(summary(data, { from, to }).services.map((s) => [s.service, s.status]));
  const names = service ? [service] : data.services;
  return {
    series: names.map((name) => ({
      service: name,
      status: statusOf[name] || 'grey',
      points: rows
        .filter((r) => r.service === name)
        .map((r) => ({
          date: r.date,
          weekend: isWeekend(r.date),
          requests: r.requests,
          errors: r.errors,
          errorRate: r.requests ? r.errors / r.requests : null,
          p95: r.p95_ms,
          cost: r.cost_usd,
        })),
    })),
  };
}

module.exports = { RULE, FLAG_LABELS, addDays, filterRows, totals, windows, status, brief, summary, timeseries };
