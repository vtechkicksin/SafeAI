'use strict';
// Starts the real server on a free port and calls it over HTTP.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../server');

let server, base;
test.before(async () => {
  server = createApp();
  await new Promise((resolve) => server.listen(0, resolve));
  base = `http://localhost:${server.address().port}`;
});
test.after(() => server.close());

const get = async (p) => {
  const res = await fetch(base + p);
  return { status: res.status, type: res.headers.get('content-type'), body: await res.json() };
};

test('GET /api/meta lists services, range and data notes', async () => {
  const { status, body } = await get('/api/meta');
  assert.equal(status, 200);
  assert.equal(body.services.length, 8);
  assert.equal(body.rowCount, 240);
  assert.equal(body.from, '2026-10-01');
  assert.equal(body.to, '2026-10-30');
  assert.ok(body.notes.some((n) => n.kind === 'reassigned'));
  assert.equal(body.flagLabels['cost-sign-fixed'], 'cost sign fixed');
});

test('GET /api/summary flags search', async () => {
  const { status, type, body } = await get('/api/summary');
  assert.equal(status, 200);
  assert.match(type, /application\/json/);
  assert.equal(body.services[0].service, 'search');
  assert.equal(body.services[0].status, 'red');
  assert.equal(body.brief[0].service, 'search');
});

test('service filter narrows the summary', async () => {
  const { body } = await get('/api/summary?service=ledger');
  assert.deepEqual(body.brief.map((b) => b.status), ['green']);
  assert.equal(body.kpis.worstP95.service, 'ledger');
});

test('"all" means no service filter', async () => {
  const all = await get('/api/rows?service=all');
  assert.equal(all.body.total, 240);
});

test('GET /api/timeseries returns one series per service', async () => {
  const { body } = await get('/api/timeseries?from=2026-10-01&to=2026-10-07');
  assert.equal(body.series.length, 8);
  assert.ok(body.series.every((s) => s.points.length === 7));
});

test('GET /api/rows supports search', async () => {
  const { body } = await get('/api/rows?q=cost-sign-fixed');
  assert.equal(body.total, 1);
  assert.equal(body.rows[0].service, 'search');
});

test('bad input gets a 400 with a readable message', async () => {
  for (const p of ['/api/summary?service=nope', '/api/rows?from=2026-13-01', '/api/rows?from=2026-10-20&to=2026-10-01']) {
    const { status, body } = await get(p);
    assert.equal(status, 400, p);
    assert.equal(typeof body.error, 'string');
  }
});

test('unknown endpoint is a 404, other methods a 405', async () => {
  assert.equal((await get('/api/nothing')).status, 404);
  const res = await fetch(base + '/api/meta', { method: 'POST' });
  assert.equal(res.status, 405);
});

test('static files cannot escape the public folder', async () => {
  const res = await fetch(base + '/..%2fserver.js');
  assert.equal(res.status, 404);
});
