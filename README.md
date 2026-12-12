# Morning page: service usage

The page an operations lead opens first each morning. It takes 30 days of usage for 8 services and answers three questions in about a minute: **is anything broken, where is it slow, and is spend drifting?**

With the data provided, the answer is: **search is getting worse.** Its error rate is 2.7%, up from 0.84% the week before, and its p95 latency is 1,105 ms, up from 336 ms. The other 7 services are steady.

## Run it

Requires Node 18 or later. It was tested on Node 26. There is nothing to install: the project has no dependencies.

```bash
npm start
```

Then open http://localhost:3000. If port 3000 is busy, set another one, e.g. `PORT=3005 npm start`.

```bash
npm test
```

That runs 30 tests: data cleaning, metrics and alerts, and the HTTP API.

## What's on the page

Top to bottom, in the order someone with ten minutes needs it:

1. **Morning brief.** Plain sentences, e.g. *"search is getting worse: error rate 2.7% (was 0.84% the week before)…"*. Each service gets a mark that is both a colour and a word (worse / watch / steady), and the rule behind the marks is shown on the page.
2. **Three numbers**, each comparing the last 7 days with the 7 before:
   | Number | The question it answers | The decision it drives |
   |---|---|---|
   | Error rate | Is anything broken? | Page someone or not |
   | Slowest service, p95 | Where is it slow? | Where to look first |
   | Cost per 1M requests | Is spend drifting? | Is spend growing faster than usage? |
3. **Services, worst first.** Each row shows this week and last week, plus a 30-day error trend. Clicking a service focuses the whole page on it.
4. **Two charts**: error rate and p95 per day. Services that need attention are coloured and the rest are grey. Weekends are shaded, and missing values show as gaps.
5. **Filters**: service, date range and a search over the daily rows. They are kept in the URL, so a filtered view can be shared as a link.
6. **Data notes**: every fix made to the data, and why.

### The alert rule

Each service compares its last 7 days with the 7 days before.

| Mark | When |
|---|---|
| 🔴 Red | The error rate at least doubled **and** is 1% or more, or p95 is up 50% or more |
| 🟡 Amber | The error rate or p95 is up 30% or more |
| 🟢 Green | Anything else |
| ⚪ Grey | Less than 14 days selected, so there is nothing to compare |

Comparing whole weeks matters because weekends carry about 41% less traffic. A day-over-day rule would raise an alarm every Saturday.

## The data: what was wrong and what I did

The raw file in `data/` is **never edited**. Fixes happen in memory when it loads ([src/clean.js](src/clean.js)), and each one is listed on the page under Data notes. That way anyone can compare the raw file with the result.

| # | Problem | Row(s) | What I did |
|---|---|---|---|
| 1 | Exact duplicate row | payments-api, 12 Oct | Kept one copy |
| 2 | Wrong service name | `Payments-API`, 19 Oct | **Moved to web-gateway** (see below) |
| 3 | Negative cost (−130.28) | search, 9 Oct | Treated as a sign error and set to 130.28 |
| 4 | Missing p95 (`null`) | media-resize 5 Oct, auth-api 15 Oct | Left blank: skipped in averages, shown as a gap, never counted as 0 |
| 5 | Row out of date order | ledger, 25 Oct | Sorted |
| 6 | Weekend traffic dips about 41% | all services | Not an error, but it is why trends compare whole weeks |

The result is 241 raw rows → 240 clean rows: exactly 8 services × 30 days.

**Why #2 isn't just a lower-case fix.** Lower-casing `Payments-API` would give payments-api two rows on 19 Oct and inflate its numbers. The row has 588k requests and a p95 of 46 ms, which looks like web-gateway, and web-gateway has no row that day. So the code takes the one service missing that day, and moves the row there only if its cost per request matches that service. Here it is 1.03× web-gateway's usual. If it doesn't match, the row is dropped and noted rather than guessed. I'd still confirm this with whoever owns the data.

**Why #3 is flipped rather than dropped.** At $130.28, the cost is in line with search's usual cost per request. A refund or credit would more likely be a separate line than a negative daily usage cost.

The code also guards against problems this file doesn't have, such as impossible dates, more errors than requests, and numbers stored as text. Those rows are dropped with a reason, and the tests cover them.

## How it's built

```
server.js          HTTP server: JSON API + static page (node:http, no framework)
src/clean.js       raw rows → clean rows + data notes      (pure, tested)
src/metrics.js     totals, week-over-week windows, alert rule, brief sentences (pure, tested)
public/            the page: HTML, CSS and plain JS; charts are hand-drawn SVG
test/              node:test: clean, metrics, api
data/service-usage.json   the raw file, untouched
```

**API** (all `GET`; each accepts `service`, `from` and `to`, and `/api/rows` also takes `q`):

| Endpoint | Returns |
|---|---|
| `/api/meta` | Services, date range, data notes |
| `/api/summary` | Brief, three numbers, service table |
| `/api/timeseries` | Daily points per service, for the charts |
| `/api/rows` | The clean rows, searchable |

Bad input gets a `400` with a readable message, e.g. an unknown service lists the real ones. It is rejected rather than ignored, so a mistyped link shows an error instead of quietly showing the wrong data.

**Choices:**
- **No framework, no build step, no dependencies.** It's a one-page tool, so `npm start` on a fresh clone can't break on an install step.
- **Rates are weighted.** The error rate is total errors ÷ total requests, not an average of daily rates, so a quiet day can't distort it.
- **The logic lives on the server.** Cleaning and metrics are pure functions on the server, so the tests cover the numbers the page shows.

## How I checked my work

- **30 automated tests** (`npm test`) cover each data fix, weighted rates, missing p95 skipped rather than zeroed, the alert rule's edges, the fact that a weekend dip alone doesn't alert, a short range giving grey instead of a false alarm, and the HTTP API, including bad input and a request trying to reach files outside `public/`. One test asserts search's numbers against a hand count of the raw rows.
- **An independent recount.** During development I also recounted every number with a separate one-off script, sharing no code with the app, and compared it with the running API: **797 values, 0 mismatches.** I left the script out of the repo to keep it simple; the tests cover the same ground.
- **In the browser:**
  - Every filter, the click-to-focus, search, Reset, a short date range, a broken link (`?service=nope`) and a phone-sized screen.
  - A check that the numbers on screen match the API.
  - Fixed along the way: odd chart axis labels, a headline saying "today" for an older range, search not matching the labels shown on screen, and the page overflowing on phones.
- **A fresh copy.** Only the files git publishes, run in an empty folder with `npm start` and `npm test`, and no install step.

## One thing I'd change

**Compare against a steadier baseline than "last week".** Search started failing on 21 Oct, which falls inside the comparison week. So the brief says "was 0.84%" when search's real normal is about 0.6%, and it understates how bad things are. It still turns red here, but a slow regression could creep in a little each week without ever crossing the line. I'd compare the last 7 days with the median of the previous 3–4 weeks, and add a check for a steady upward slope. Then the page would catch a service that is getting worse slowly, not just one that is suddenly worse.

Smaller things, with more time:
- **Confirm the `Payments-API` → web-gateway move** with the data owner, and keep raw and corrected values side by side in the data, not just in notes.
- **Get raw latency data.** p95 over a week is approximated as a request-weighted average of daily p95s. A true weekly p95 needs the raw latencies, which this export doesn't have.
- **Test on Node 18–25.** It's only been tested on Node 26.

## Inspiration: frty2

The look borrows from [frty2.ai](https://frty2.ai): dark indigo, small mono labels, a serif headline, and plain sentences before numbers. The same page shape, "what needs me today, then the evidence", would fit their products:

- **Assure (inspections by video call).** The morning brief would say *"3 centres failed the same check twice this week"* or *"The share of calls going to a human reviewer rose from 15% to 24%"*. The worst-first table would list centres or check types instead of services. Week-over-week matters there too, since inspection volume will have its own weekly rhythm.
- **WAWM's shared inbox.** The brief would cover *after-hours messages still unanswered*, *median first-reply time vs last week*, and which channel or assistant is handing over to humans more often.

## How this was built

Built with Claude Code (an AI coding assistant), step by step: setup → data cleaning → metrics → API → page → checks → README. I reviewed and approved each step before the next. The brief suggested Codex; I used Claude Code instead.
