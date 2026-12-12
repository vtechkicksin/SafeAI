'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { clean } = require('../src/clean');
const m = require('../src/metrics');

const data = clean(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'service-usage.json'), 'utf8')));
const row = (o) => ({ region: 'x', flags: [], p95_ms: 100, cost_usd: 1, ...o });

test('error rate is weighted by requests, not an average of daily rates', () => {
  const t = m.totals([row({ date: '2026-10-01', requests: 1000, errors: 10 }), row({ date: '2026-10-02', requests: 10, errors: 5 })]);
  assert.equal(t.errorRate, 15 / 1010); // ~1.5%; averaging the daily rates would say 25.5%
});

test('missing p95 is skipped, not counted as 0', () => {
  const t = m.totals([row({ date: '2026-10-01', requests: 10, errors: 0, p95_ms: 200 }), row({ date: '2026-10-02', requests: 10, errors: 0, p95_ms: null })]);
  assert.equal(t.p95, 200);
  assert.equal(m.totals([row({ date: '2026-10-01', requests: 1, errors: 0, p95_ms: null })]).p95, null);
});

test('windows are two back-to-back 7-day blocks', () => {
  assert.deepEqual(m.windows('2026-10-30'), {
    current: { from: '2026-10-24', to: '2026-10-30' },
    previous: { from: '2026-10-17', to: '2026-10-23' },
  });
});

test('filters: service, date range and search', () => {
  assert.equal(m.filterRows(data.rows, { service: 'search' }).length, 30);
  assert.equal(m.filterRows(data.rows, { from: '2026-10-10', to: '2026-10-12' }).length, 24);
  assert.equal(m.filterRows(data.rows, { q: 'EU-WEST' }).length, 30); // reports' region, case-insensitive
  assert.equal(m.filterRows(data.rows, { q: 'reassigned' }).length, 1); // flags are searchable too
});

test('search matches the labels shown on the page, and "fixed" finds every touched row', () => {
  assert.equal(m.filterRows(data.rows, { q: 'service corrected' })[0].service, 'web-gateway');
  const fixed = m.filterRows(data.rows, { q: 'fixed' });
  assert.equal(fixed.length, 4); // moved row, sign fix, two missing p95
  assert.ok(fixed.every((r) => r.flags.length > 0));
});

test('real data: search is red, everything else is green', () => {
  const s = m.summary(data);
  const byName = Object.fromEntries(s.services.map((x) => [x.service, x.status]));
  assert.equal(byName.search, 'red');
  for (const [name, st] of Object.entries(byName)) if (name !== 'search') assert.equal(st, 'green', name);
  assert.equal(s.services[0].service, 'search'); // worst first
  assert.equal(s.brief[0].service, 'search');
  assert.match(s.brief[1].text, /other 7 services are steady/);
});

test('real data: search numbers match a hand count', () => {
  const s = m.summary(data, { service: 'search' });
  // 24-30 Oct: errors 2104+2725+5558+7811+5561+8486+9911 / requests 153958+...+276439
  assert.equal(s.kpis.errorRate.current, 42156 / 1564182);
  // 17-23 Oct
  assert.equal(s.kpis.errorRate.previous, 13495 / 1605568);
  assert.equal(s.kpis.worstP95.service, 'search');
});

test('a weekend dip alone does not raise an alert', () => {
  // Two identical weeks, Mon 12 Oct to Sun 25 Oct, weekends at half traffic.
  const rows = [];
  for (let i = 0; i < 14; i++) {
    const date = m.addDays('2026-10-12', i);
    const weekend = [5, 6].includes(i % 7);
    rows.push(row({ date, service: 'a', requests: weekend ? 500 : 1000, errors: weekend ? 5 : 10 }));
  }
  const s = m.summary({ rows, services: ['a'], from: rows[0].date, to: rows[13].date });
  assert.equal(s.services[0].status, 'green');
});

test('status rules: red, amber, green and grey', () => {
  const t = (errorRate, p95, requests = 1000) => ({ requests, errorRate, p95 });
  assert.equal(m.status({ previous: t(0.005, 100), current: t(0.012, 100) }), 'red'); // errors x2.4 and above 1%
  assert.equal(m.status({ previous: t(0.001, 100), current: t(0.003, 100) }), 'amber'); // x3 but tiny: not red
  assert.equal(m.status({ previous: t(0.01, 100), current: t(0.01, 160) }), 'red'); // p95 +60%
  assert.equal(m.status({ previous: t(0.01, 100), current: t(0.01, 135) }), 'amber'); // p95 +35%
  assert.equal(m.status({ previous: t(0.01, 100), current: t(0.011, 110) }), 'green');
  assert.equal(m.status({ previous: t(null, null, 0), current: t(0.01, 100) }), 'grey'); // no history
});

test('a short date range gives grey, not a false alarm', () => {
  const s = m.summary(data, { from: '2026-10-25', to: '2026-10-30' });
  assert.ok(s.services.every((x) => x.status === 'grey'));
});

test('timeseries keeps missing p95 as a gap', () => {
  const ts = m.timeseries(data, { service: 'media-resize' });
  assert.equal(ts.series.length, 1);
  assert.equal(ts.series[0].points.length, 30);
  assert.equal(ts.series[0].points.find((p) => p.date === '2026-10-05').p95, null);
});
