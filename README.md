# AI Marketing Intelligence Assistant

A web app that audits a public product website and turns the findings into prioritised marketing recommendations. It crawls a limited number of pages, measures five SEO metrics with fixed rules, computes a weighted score, and asks Google Gemini for recommendations based on the evidence. It is for small marketing or product teams who want a quick, explainable look at on-page SEO basics.

- **Gemini writes recommendations only.** It never calculates or alters a metric or the score; both are final before Gemini is called.
- **The audit works without Gemini.** If the AI step is unavailable or unusable, the full deterministic report is still returned, and no substitute recommendations are invented.

See also [RESULTS.md](RESULTS.md) (a real audit), [DECISIONS.md](DECISIONS.md) and [AI_USAGE.md](AI_USAGE.md).

## Stack

React 19, Vite, Tailwind CSS and Axios (frontend); Node.js, Express 5, Axios, Cheerio, Zod and robots-parser (backend); Google Gemini via `@google/genai`; Vitest, Supertest and React Testing Library for tests. No database.

## Setup

**Prerequisites:** npm and Node.js `^22.12.0`, `^24.0.0` or `>=26.0.0` (backend `engines`; Vitest 5 does not support odd releases such as 23 or 25). Checked on Node 26.14.0.

Run every command from the repository root (it works the same in PowerShell, cmd and bash):

```powershell
npm --prefix backend ci
npm --prefix frontend ci
copy backend\.env.example backend\.env     # macOS/Linux: cp backend/.env.example backend/.env
```

`backend/.env` is git-ignored; never commit it.

| Variable | Purpose |
|----------|---------|
| `PORT` | Backend port, default `5000`. If changed, update the proxy in `frontend/vite.config.js`. |
| `GEMINI_API_KEY` | Key from [Google AI Studio](https://aistudio.google.com/apikey). Backend only. |
| `GEMINI_MODEL` | Model name (`.env.example` uses `gemini-3.5-flash-lite`); it must support structured JSON output. |

Both Gemini variables are needed for recommendations; without them the audit still runs and the AI status is `unavailable`. Each Gemini call has a 30 s deadline, a 4000-token output cap and no retries. It is made only when at least one actionable finding exists: an error or a warning, excluding "not checked" and "inconclusive" notices. Tests never call Gemini.

## Run

```powershell
npm --prefix backend run dev       # terminal 1: http://localhost:5000  (or: npm --prefix backend start)
npm --prefix frontend run dev      # terminal 2: http://localhost:5173
```

The Vite dev server proxies `/api` to the backend. `GET /api/health` returns `{"status":"ok"}`.

**Using the dashboard:** open http://localhost:5173, enter a full public URL such as `https://example.com/`, and choose **Run Audit**. An audit can take up to about 2.5 minutes (120 s crawl plus a 30 s Gemini call); **Cancel** stops the crawl and skips Gemini. Results show the score (marked *Provisional* and *Partial crawl* where relevant), metric cards, recommendations, evidence and methodology.

## Test, lint, build

```powershell
npm --prefix backend test              # 452 tests (network and Gemini mocked)
npm --prefix frontend test             # 23 tests
npm --prefix frontend run lint
npm --prefix frontend run build        # output in frontend/dist
```

Last run (2026-12-04): all four passed.

## API

`POST /api/audit` with body `{ "url": "https://example.com/" }`. Extra properties are rejected, so callers cannot set crawl limits, models or prompts. One audit runs at a time.

```powershell
Invoke-RestMethod -Method Post -Uri http://localhost:5000/api/audit `
  -ContentType 'application/json' -Body '{"url":"https://example.com/"}' | ConvertTo-Json -Depth 10
```

The `200` response has `status` (`completed` or `partial`), `crawl`, `overallScore`, `metrics`, `pages`, `internalLinks`, `findings` (stable IDs), `aiRecommendations`, `warnings` and `limitations`. Raw HTML and headers are never returned. A real example is [results/plausible-final-audit.json](results/plausible-final-audit.json).

| Code | Meaning |
|------|---------|
| 200 | Audit completed or partial (also when only the AI step failed) |
| 400 | Invalid body or URL, or a prohibited destination (private/local address, non-default port, credentials, non-http(s)) |
| 429 | Another audit is running (`Retry-After: 30`) |
| 502 / 504 | Start URL unreachable, not HTML, blocked by robots.txt / timed out |
| 413 / 500 | Body over 100 KB / unexpected error (no stack trace) |

Errors are `{ "error": "...", "code": "..." }`.

**Partial results.** If the crawl stops early (request budget, deadline, page or depth limit, HTTP 429), the response is still `200` with `status: "partial"` and a provisional score. Pages not analysed count as `unknownCount`, links not checked as `uncheckedCount`; neither is treated as a failure.

**AI status** is `generated`, `skipped` (nothing actionable, or cancelled), `unavailable` (not configured, key rejected, quota or credits exhausted, rate limit, timeout, provider error) or `failed` (blocked, cut off or invalid output). Only `generated` carries recommendations. [results/plausible-ai-unavailable-audit.json](results/plausible-ai-unavailable-audit.json) is a real report whose AI step returned `unavailable` (`AI_REQUEST_REJECTED`) while the audit itself was unaffected. Later diagnosis showed depleted prepaid credits; see [AI_USAGE.md](AI_USAGE.md).

## Architecture

```
React dashboard ──POST /api/audit──► Express (Zod request check, one audit at a time)
                                          │
                                  audit.service
        ┌───────────────┬─────────────────┼──────────────────┐
  crawler.service   seo.service    scoring.service      ai.service
  (robots, BFS,     (5 metrics,    (weighted score,     (select findings → Gemini →
   http.service)     findings)      provisional flag)    Zod + finding-ID validation)
                                          │
                       public report (no raw HTML) ──► dashboard
```

**Evidence sent to Gemini:** score, metric summaries, coverage, limitations and at most 25 findings, chosen errors-first and round-robin across metrics. Page text is cleaned, clipped and placed in a delimited block labelled as untrusted data.

**Validation:** output is checked with Zod (at most 5 recommendations, bounded lengths), and any recommendation citing a finding ID that was not sent is dropped. A valid ID shows the finding exists, not that every sentence is accurate, so a person should review recommendations.

## The five metrics and scoring

| # | Metric | Weight | Passes when |
|---|--------|-------:|-------------|
| 1 | Title and meta description | 25 | First `<title>` is 30–60 characters and first `meta name="description"` is 70–160 characters (Unicode code points, trimmed, both non-empty) |
| 2 | Broken internal links | 30 | Healthy: the destination's final response is HTTP 2xx. Broken: final 4xx/5xx, listed with every linking page (404/410 "confirmed missing"; 401/403, 429 and 5xx labelled separately as possibly blocking or temporary). Anything else is neither: unchecked, blocked, unverifiable, an off-host redirect, other statuses |
| 3 | H1 heading quality | 15 | Exactly one non-empty `<h1>` |
| 4 | Indexability signals | 20 | No applicable `noindex`/`none` in robots or Googlebot meta tags or `X-Robots-Tag`. Canonical anomalies are warnings and do not change the score |
| 5 | Structured data readiness | 10 | At least one parsable JSON-LD entity whose type is `Organization`, `WebSite`, `WebPage`, `Product`, `SoftwareApplication`, `Service`, `Article` or `BreadcrumbList` |

**Structured-data recognition.** Types are collected from top-level entities, arrays and `@graph`. A type counts only if it resolves to Schema.org: an unqualified name under a Schema.org `@context` URL or `@vocab`, a full `https://schema.org/Type` URL, or a prefix declared as Schema.org (such as `schema:Product`). Remote contexts are never fetched and scripts are parsed, not executed. This is limited readiness checking, not a JSON-LD processor or Schema.org validator.

The weights are application-specific choices. They were not empirically calibrated against search rankings.

- Page metrics: `passing ÷ analysed pages × 100`. Broken links: `healthy ÷ (healthy + broken) × 100` over destinations whose status was verified. Its status is `fail` if any broken link was verified; otherwise `partial` if the crawl was partial or any destination was unchecked or inconclusive; `pass` only when everything was verified healthy; `unavailable` if nothing was verified.
- Overall: `Σ(score × weight) ÷ Σ(weights of scorable metrics)`, rounded to two decimals. A metric that cannot be scored is excluded and the rest renormalised.
- The score is **provisional** if a metric was excluded or partial or the crawl was partial. Unanalysed pages and unchecked links sit outside the score, so quality and coverage are reported separately.

## Crawl limits and scope

| Limit | Value |
|-------|-------|
| Analysed HTML pages / tracked destinations | 20 / 500 |
| HTTP requests (including redirects and robots.txt) | 100 |
| Depth (start page is 0) / overall deadline | 3 / 120 s |
| Request timeout / redirects / response size | 10 s / 5 / 2 MB |
| Delay between requests to a host | at least 250 ms (longer `Crawl-delay` honoured) |

- **Exact hostname only.** Subdomains are excluded and `www` differs from the bare domain. If the start URL redirects, the final host becomes the audited host, with a warning.
- **Sequential, static HTML.** Pages are parsed as served, without running JavaScript. Only internal links are checked.
- **robots.txt** for each scheme and host is fetched, then cached, before any page request to that origin, including redirect hops (product token `AIMarketingIntelligenceBot`). 404/410 means no restrictions; any other failure to verify means the host is treated as disallowed. An HTTP 429 ends the crawl as partial.
- Tracked destinations are de-duplicated by normalised URL and keep all their source pages. Network requests can still repeat when different redirecting URLs reach the same final URL; redirect hops and robots.txt count toward the 100-request budget.

## Security measures and limits

URLs must be http(s) with default ports, no credentials and at most 2048 characters. `localhost` and non-public IP ranges are refused. DNS is resolved once and the connection can use only those validated addresses; redirects are followed manually and revalidated at every hop; proxy variables are ignored. The API uses a strict Zod schema, a 100 KB body limit and returns no stack traces. The API key stays in the backend and provider error text is never exposed.

**This reduces SSRF risk; it is not complete protection.** The blocked ranges are a fixed list, the check relies on the host's DNS resolver and network, and there is no egress firewall. A real deployment would also need authentication, rate limiting and network-level controls.

## Known limitations

- **Sampling, not full coverage.** Results describe only the crawled pages.
- **No rendering.** Client-side-rendered content is not seen; bodies are decoded as UTF-8 only.
- **Indexability is a directive check.** It does not verify that a search engine has indexed anything.
- **Structured data is limited.** Valid Schema.org types outside the list above, such as `BlogPosting`, are reported as "no recognised relevant type", which is different from absent or malformed markup. There is no full Schema.org validation or rich-result check.
- **Broken-link scores depend on coverage:** a 100 describes only the destinations that were verified.
- **Heuristics.** Length and H1 rules are guidelines, not ranking rules; no ranking improvement is promised.
- **AI output can misread evidence** even with valid finding IDs.
- **MVP scope.** No stored history, authentication or deployment setup; the backend does not serve `frontend/dist`.
