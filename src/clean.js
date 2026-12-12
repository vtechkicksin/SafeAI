'use strict';
// Turns the raw usage export into rows we can trust, and writes down every
// change it makes so the page can show them. Pure: no I/O, easy to test.
// The raw input is never modified.

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CANONICAL_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/; // e.g. "auth-api"

function isRealDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function isWeekend(date) {
  const day = new Date(date + 'T00:00:00Z').getUTCDay();
  return day === 0 || day === 6;
}

const isCount = (n) => Number.isInteger(n) && n >= 0;

// Returns why a row is unusable, or null if it is fine.
function validate(r) {
  if (!r || typeof r !== 'object') return 'Not an object.';
  if (!isRealDate(r.date)) return `Bad date ${JSON.stringify(r.date)}.`;
  if (typeof r.service !== 'string' || !r.service.trim()) return 'Missing service name.';
  if (!isCount(r.requests)) return `Bad requests value ${JSON.stringify(r.requests)}.`;
  if (!isCount(r.errors)) return `Bad errors value ${JSON.stringify(r.errors)}.`;
  if (r.errors > r.requests) return 'More errors than requests.';
  if (typeof r.cost_usd !== 'number' || !Number.isFinite(r.cost_usd)) return 'Bad cost value.';
  return null;
}

function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function clean(raw) {
  if (!Array.isArray(raw)) throw new TypeError('Expected an array of rows.');
  const notes = [];
  const note = (kind, row, detail) =>
    notes.push({ kind, date: (row && row.date) || null, service: (row && row.service) || null, detail });

  // 1. Drop rows we cannot use, and exact duplicates.
  const seen = new Set();
  let rows = [];
  for (const r of raw) {
    const problem = validate(r);
    if (problem) { note('dropped', r, `Dropped: ${problem}`); continue; }
    const key = JSON.stringify([r.date, r.service, r.region, r.requests, r.errors, r.p95_ms, r.cost_usd]);
    if (seen.has(key)) { note('duplicate', r, 'Exact copy of another row. Kept one.'); continue; }
    seen.add(key);
    rows.push({ date: r.date, service: r.service, region: r.region, requests: r.requests,
      errors: r.errors, p95_ms: r.p95_ms, cost_usd: r.cost_usd, flags: [] });
  }

  // 2. Rows out of date order in the file (sorted at the end).
  for (let i = 1; i < rows.length; i++) {
    if (rows[i].date < rows[i - 1].date) {
      note('out-of-order', rows[i], `Listed after ${rows[i - 1].date} rows. Sorted into place.`);
    }
  }

  // 3. Service names. Lower-case kebab names are the real services. Any other
  //    spelling is matched to one, but only if that day's slot is free. If it
  //    isn't, we take the one service missing that day, and only if the row's
  //    cost per request looks like that service's. Otherwise we drop it.
  const services = [...new Set(rows.map((r) => r.service).filter((s) => CANONICAL_NAME.test(s)))].sort();
  const slot = (date, service) => `${date}|${service}`;
  const taken = new Set(rows.filter((r) => services.includes(r.service)).map((r) => slot(r.date, r.service)));
  const costPerRequest = (r) => (r.requests ? r.cost_usd / r.requests : null);
  const typicalCpr = {};
  for (const s of services) {
    typicalCpr[s] = median(rows.filter((r) => r.service === s && r.cost_usd > 0).map(costPerRequest));
  }

  const kept = [];
  for (const r of rows) {
    if (services.includes(r.service)) { kept.push(r); continue; }
    const original = r.service;
    const lower = original.trim().toLowerCase();
    if (services.includes(lower) && !taken.has(slot(r.date, lower))) {
      r.service = lower;
      r.flags.push('renamed');
      note('renamed', r, `"${original}" renamed to "${lower}".`);
    } else {
      const missing = services.filter((s) => !taken.has(slot(r.date, s)));
      const candidate = missing.length === 1 ? missing[0] : null;
      const ratio = candidate && typicalCpr[candidate] ? costPerRequest(r) / typicalCpr[candidate] : null;
      if (ratio !== null && ratio > 0.75 && ratio < 1.33) {
        r.service = candidate;
        r.flags.push('reassigned');
        note('reassigned', r,
          `Labelled "${original}", but ${lower} already has a row that day and ${candidate} has none. ` +
          `Its cost per request is ${ratio.toFixed(2)}x ${candidate}'s usual, so it was moved to ${candidate}. ` +
          'Confirm with the data owner.');
      } else {
        note('dropped', { ...r, service: original }, `Dropped: unknown service "${original}" and no safe match.`);
        continue;
      }
    }
    taken.add(slot(r.date, r.service));
    kept.push(r);
  }
  rows = kept;

  // 4. Values that are wrong but recoverable.
  for (const r of rows) {
    if (r.cost_usd < 0) {
      note('negative-cost', r, `Cost was ${r.cost_usd}. Treated as a sign error and set to ${-r.cost_usd}.`);
      r.cost_usd = -r.cost_usd;
      r.flags.push('cost-sign-fixed');
    }
    if (r.p95_ms === undefined || r.p95_ms === null || !(Number.isFinite(r.p95_ms) && r.p95_ms >= 0)) {
      note('missing-p95', r, 'No p95 latency. Left blank, not counted as 0.');
      r.p95_ms = null;
      r.flags.push('p95-missing');
    }
  }

  rows.sort((a, b) => (a.date === b.date ? a.service.localeCompare(b.service) : a.date < b.date ? -1 : 1));

  // 5. Not an error, but it changes how trends must be read.
  const avg = (xs) => xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
  const weekend = rows.filter((r) => isWeekend(r.date)).map((r) => r.requests);
  const weekday = rows.filter((r) => !isWeekend(r.date)).map((r) => r.requests);
  if (weekend.length && weekday.length) {
    const drop = Math.round((1 - avg(weekend) / avg(weekday)) * 100);
    note('observation', null,
      `Weekends carry about ${drop}% less traffic than weekdays. Not an error: trends compare whole weeks so a weekend doesn't look like an incident.`);
  }

  const dates = rows.map((r) => r.date);
  return { rows, notes, services, from: dates[0] || null, to: dates[dates.length - 1] || null };
}

module.exports = { clean, isWeekend, isRealDate };
