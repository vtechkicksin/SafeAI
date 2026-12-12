'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { clean } = require('../src/clean');

const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'service-usage.json'), 'utf8'));
const data = clean(raw);
const find = (date, service) => data.rows.filter((r) => r.date === date && r.service === service);
const kinds = (k) => data.notes.filter((n) => n.kind === k);

test('real file: 30 days x 8 services, one row each', () => {
  assert.equal(raw.length, 241);
  assert.equal(data.rows.length, 240);
  assert.deepEqual(data.services, ['auth-api', 'ledger', 'media-resize', 'notifications',
    'payments-api', 'reports', 'search', 'web-gateway']);
  assert.equal(data.from, '2026-10-01');
  assert.equal(data.to, '2026-10-30');
  const slots = new Set(data.rows.map((r) => `${r.date}|${r.service}`));
  assert.equal(slots.size, 240);
});

test('exact duplicate is removed', () => {
  assert.equal(find('2026-10-12', 'payments-api').length, 1);
  assert.equal(kinds('duplicate').length, 1);
});

test('"Payments-API" on 10-19 is moved to web-gateway, not merged into payments', () => {
  const pay = find('2026-10-19', 'payments-api');
  assert.equal(pay.length, 1);
  assert.equal(pay[0].requests, 95398); // the real payments row is untouched
  const gw = find('2026-10-19', 'web-gateway');
  assert.equal(gw.length, 1);
  assert.equal(gw[0].requests, 588035);
  assert.deepEqual(gw[0].flags, ['reassigned']);
});

test('negative cost is flipped and flagged', () => {
  const [row] = find('2026-10-09', 'search');
  assert.equal(row.cost_usd, 130.28);
  assert.ok(row.flags.includes('cost-sign-fixed'));
  assert.ok(data.rows.every((r) => r.cost_usd >= 0));
});

test('missing p95 stays null (never 0)', () => {
  assert.equal(find('2026-10-05', 'media-resize')[0].p95_ms, null);
  assert.equal(find('2026-10-15', 'auth-api')[0].p95_ms, null);
  assert.equal(kinds('missing-p95').length, 2);
  assert.ok(!data.rows.some((r) => r.p95_ms === 0));
});

test('rows come out sorted and the out-of-order row is noted', () => {
  for (let i = 1; i < data.rows.length; i++) assert.ok(data.rows[i - 1].date <= data.rows[i].date);
  const ooo = kinds('out-of-order');
  assert.equal(ooo.length, 1);
  assert.equal(ooo[0].service, 'ledger');
  assert.equal(ooo[0].date, '2026-10-25');
});

test('the raw input is not modified', () => {
  const r = raw.find((x) => x.date === '2026-10-09' && x.service === 'search');
  assert.equal(r.cost_usd, -130.28);
});

test('garbage rows are dropped with a reason, not thrown', () => {
  const out = clean([
    { date: '2026-02-30', service: 'a', region: 'x', requests: 1, errors: 0, p95_ms: 1, cost_usd: 1 },
    { date: '2026-10-01', service: 'a', region: 'x', requests: 5, errors: 9, p95_ms: 1, cost_usd: 1 },
    { date: '2026-10-01', service: 'a', region: 'x', requests: '5', errors: 0, p95_ms: 1, cost_usd: 1 },
    null,
    { date: '2026-10-01', service: 'a', region: 'x', requests: 5, errors: 0, p95_ms: 1, cost_usd: 1 },
  ]);
  assert.equal(out.rows.length, 1);
  assert.equal(out.notes.filter((n) => n.kind === 'dropped').length, 4);
});

test('an odd name with no safe match is dropped, not guessed', () => {
  const base = { region: 'x', p95_ms: 1 };
  const out = clean([
    { ...base, date: '2026-10-01', service: 'a', requests: 100, errors: 0, cost_usd: 1 },
    { ...base, date: '2026-10-01', service: 'b', requests: 100, errors: 0, cost_usd: 1 },
    { ...base, date: '2026-10-02', service: 'a', requests: 100, errors: 0, cost_usd: 1 },
    // "A" clashes with a; b is missing that day, but the cost per request is 50x b's, so don't guess.
    { ...base, date: '2026-10-02', service: 'A', requests: 100, errors: 0, cost_usd: 50 },
  ]);
  assert.equal(out.rows.length, 3);
  assert.ok(out.notes.some((n) => n.kind === 'dropped' && n.detail.includes('"A"')));
});

test('an odd name with a free slot is simply renamed', () => {
  const base = { region: 'x', p95_ms: 1, requests: 1, errors: 0, cost_usd: 1 };
  const out = clean([{ ...base, date: '2026-10-01', service: 'auth' }, { ...base, date: '2026-10-02', service: 'Auth ' }]);
  assert.deepEqual(out.rows.map((r) => r.service), ['auth', 'auth']);
  assert.equal(out.notes.filter((n) => n.kind === 'renamed').length, 1);
});
