'use strict';
// A small HTTP server: JSON API under /api, the page from /public.
// No dependencies. Run with `npm start`, then open http://localhost:3000
//
//   GET /api/meta                               services, date range, data notes
//   GET /api/summary?service=&from=&to=         brief, KPIs, service table
//   GET /api/timeseries?service=&from=&to=      daily points for the charts
//   GET /api/rows?service=&from=&to=&q=         the cleaned rows (search with q)

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { clean, isRealDate } = require('./src/clean');
const metrics = require('./src/metrics');

const DATA_FILE = path.join(__dirname, 'data', 'service-usage.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

function loadData(file = DATA_FILE) {
  return clean(JSON.parse(fs.readFileSync(file, 'utf8')));
}

class BadRequest extends Error {}

// Reads and checks the query string. Unknown values are rejected, not ignored,
// so a typo in a shared link shows an error instead of a silently wrong page.
function readFilters(params, data) {
  const f = {};
  const service = (params.get('service') || '').trim();
  if (service && service !== 'all') {
    if (!data.services.includes(service)) throw new BadRequest(`Unknown service "${service}". Known: ${data.services.join(', ')}.`);
    f.service = service;
  }
  for (const key of ['from', 'to']) {
    const v = (params.get(key) || '').trim();
    if (!v) continue;
    if (!isRealDate(v)) throw new BadRequest(`"${key}" must be a date like 2026-10-01.`);
    f[key] = v;
  }
  if (f.from && f.to && f.from > f.to) throw new BadRequest('"from" is after "to".');
  const q = params.get('q') || '';
  if (q.length > 100) throw new BadRequest('"q" is too long (100 characters max).');
  if (q.trim()) f.q = q.trim();
  return f;
}

const routes = {
  '/api/meta': (data) => ({
    services: data.services, from: data.from, to: data.to, rowCount: data.rows.length,
    notes: data.notes, flagLabels: metrics.FLAG_LABELS,
  }),
  '/api/summary': (data, f) => metrics.summary(data, f),
  '/api/timeseries': (data, f) => metrics.timeseries(data, f),
  '/api/rows': (data, f) => {
    const rows = metrics.filterRows(data.rows, f);
    return { total: rows.length, rows };
  },
};

function send(res, status, body, type = 'application/json') {
  const payload = type === 'application/json' ? JSON.stringify(body) : body;
  res.writeHead(status, {
    'Content-Type': `${type}; charset=utf-8`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(payload);
}

function serveStatic(pathname, res) {
  let rel;
  try { rel = decodeURIComponent(pathname === '/' ? '/index.html' : pathname); } catch { return send(res, 400, { error: 'Bad path.' }); }
  const file = path.resolve(PUBLIC_DIR, '.' + rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 404, { error: 'Not found.' });
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, { error: 'Not found.' });
    send(res, 200, buf, TYPES[path.extname(file)] || 'application/octet-stream');
  });
}

function createApp(data = loadData()) {
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Only GET is supported.' });
    if (!url.pathname.startsWith('/api/')) return serveStatic(url.pathname, res);

    const route = routes[url.pathname];
    if (!route) return send(res, 404, { error: `No such endpoint. Try: ${Object.keys(routes).join(', ')}` });
    try {
      send(res, 200, route(data, readFilters(url.searchParams, data)));
    } catch (err) {
      if (err instanceof BadRequest) return send(res, 400, { error: err.message });
      console.error(err);
      send(res, 500, { error: 'Something went wrong on the server.' });
    }
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const data = loadData();
  createApp(data).listen(port, () => {
    console.log(`Loaded ${data.rows.length} rows (${data.from} to ${data.to}), ${data.notes.length} data notes.`);
    console.log(`Dashboard: http://localhost:${port}`);
  });
}

module.exports = { createApp, loadData, readFilters };
