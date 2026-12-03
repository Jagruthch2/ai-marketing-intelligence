# AI Marketing Intelligence Assistant

Crawls a product website, measures SEO metrics, computes a deterministic SEO score and (in later stages) uses an LLM to write prioritised marketing recommendations.

**Current status: Stage 5 (audit API and Gemini recommendations).** The backend has a safe HTTP service, a robots-aware BFS crawler, five deterministic SEO metrics, a weighted scoring service and `POST /api/audit`, which also asks Google Gemini for prioritised recommendations. The React dashboard for the audit is not built yet.

## Audit API

`POST /api/audit` crawls the site (one audit at a time), computes the five metrics and the overall score with deterministic code, then asks Google Gemini to write recommendations from those results. **The model never calculates or changes a metric or the score.**

Request body (any extra property is rejected with 400; crawl limits, models and prompts are not caller-configurable):

```json
{ "url": "https://example.com/" }
```

Example (PowerShell, with the backend running):

```powershell
Invoke-RestMethod -Method Post -Uri http://localhost:5000/api/audit `
  -ContentType 'application/json' -Body '{"url":"https://example.com/"}' |
  ConvertTo-Json -Depth 10
```

Successful response (`200`), abbreviated:

```json
{
  "requestedUrl": "https://example.com/",
  "auditedUrl": "https://example.com/",
  "status": "completed",
  "crawl": { "status": "completed", "terminationReason": "queue-exhausted", "durationMs": 1830, "counts": {}, "coverage": {} },
  "overallScore": { "score": 85, "status": "final", "provisional": false, "contributions": [], "excludedMetrics": [] },
  "metrics": [ { "id": "metadata", "name": "Title and meta description", "weight": 25, "score": 100, "status": "pass" } ],
  "pages": [ { "url": "https://example.com/", "depth": 0, "status": 200, "metadata": {}, "h1": {}, "indexability": {}, "structuredData": {} } ],
  "internalLinks": [ { "url": "https://example.com/gone", "status": 404, "result": "broken", "sourcePages": ["https://example.com/"] } ],
  "findings": [ { "id": "broken_internal_links:...:http-404", "metricId": "broken_internal_links", "severity": "error", "message": "..." } ],
  "aiRecommendations": {
    "status": "generated",
    "code": null,
    "message": "Recommendations generated from the deterministic audit evidence.",
    "validationIssues": [],
    "recommendations": [
      { "priority": "high", "title": "...", "explanation": "...", "actionableSteps": ["..."], "expectedBenefit": "...", "estimatedEffort": "low", "findingIds": ["broken_internal_links:...:http-404"] }
    ]
  },
  "warnings": [],
  "limitations": []
}
```

Raw HTML, response headers and redirect chains are never returned.

### Status codes

| Code | When |
|------|------|
| `200` | Audit completed or **partial**, including when the AI step fails independently |
| `400` | Invalid body, extra properties, invalid URL, or a prohibited destination (localhost, private/link-local IPs, non-default ports, credentials, non-http(s); also a start URL that redirects to one) |
| `429` | Another audit is already running (`Retry-After: 30`); the slot is released when the audit ends, fails or the client disconnects |
| `502` | The start URL could not be audited: DNS or network failure, HTTP error status, not HTML, blocked by robots.txt, unreadable body |
| `504` | The start URL (or the crawl deadline before any page was analysed) timed out |
| `500` | Unexpected internal error (no stack trace is returned) |

Error bodies look like `{ "error": "message", "code": "MACHINE_CODE" }`. If the client disconnects, the crawl is cancelled and Gemini is not called.

### Partial results

A crawl that stops early (request budget, deadline, page or depth limit, HTTP 429 from the site) still returns `200` with `status: "partial"`. Page metrics are computed over analysed pages only (`passing / evaluated`); unanalysed pages are reported as `unknownCount` and coverage, not as failures. `overallScore.provisional` is `true` and `limitations` explains why.

### AI recommendations and failure handling

`aiRecommendations.status` is one of:

| Status | Meaning |
|--------|---------|
| `generated` | Valid recommendations (possibly an empty list). Items that were malformed or cited unknown finding IDs are omitted and listed in `validationIssues`. |
| `skipped` | Gemini was not called: no actionable verified problem, or the request was cancelled. |
| `unavailable` | Gemini could not be used: `AI_NOT_CONFIGURED`, `AI_AUTH_FAILED`, `AI_QUOTA_EXCEEDED`, `AI_RATE_LIMITED`, `AI_TIMEOUT`, `AI_MODEL_UNAVAILABLE`, `AI_REQUEST_REJECTED`, `AI_SERVICE_ERROR`, `AI_CANCELLED`. |
| `failed` | Gemini answered but the output was unusable (`AI_REFUSED` covers safety blocking): `AI_REFUSED`, `AI_INCOMPLETE_OUTPUT`, `AI_INVALID_OUTPUT`, `AI_OUTPUT_REJECTED`. |

In every non-`generated` case the metrics, score, findings and crawl evidence are still returned and `recommendations` is `[]`. No fake recommendations are ever produced. A valid `findingIds` reference only proves the finding exists in the evidence sent to the model, not that every sentence is correct.

## Configuration

Copy `backend/.env.example` to `backend/.env` (git-ignored) and set:

| Variable | Purpose |
|----------|---------|
| `PORT` | Backend port (default `5000`) |
| `GEMINI_API_KEY` | Your Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey). Backend only; never put it in the frontend or commit it. |
| `GEMINI_MODEL` | Gemini model name (the example uses `gemini-3.5-flash-lite`; any model that supports structured JSON output and is available to your key works) |

Without the key or model, `POST /api/audit` still works and reports `aiRecommendations.status: "unavailable"`. Gemini requests use a 30 s deadline, a 4000-token output cap (Gemini counts its internal "thinking" tokens against it) and no automatic retries. Provider error text is never returned or logged, only a safe code.

To run a crawl and the deterministic analysis directly, without the API or Gemini, from `backend/`:

```powershell
$env:CRAWL_URL='https://example.com/'; @'
import { crawlWebsite } from './src/services/crawler.service.js';
import { analyzeSeo } from './src/services/seo.service.js';
import { calculateSeoScore } from './src/services/scoring.service.js';

const crawl = await crawlWebsite(process.env.CRAWL_URL);
const metrics = analyzeSeo(crawl);
const score = calculateSeoScore(metrics, crawl);
console.log(JSON.stringify({
  requestedUrl: crawl.requestedUrl,
  auditedHostname: crawl.auditedHostname,
  crawlStatus: crawl.status,
  crawlCoverage: score.crawlCoverage,
  score: score.score,
  scoreStatus: score.status,
  availableOriginalWeight: score.availableOriginalWeight,
  metrics: metrics.map(({ id, name, weight, score, status, evaluatedItems, passingCount, failingCount, unknownCount, uncheckedCount, findings }) => ({
    id, name, weight, score, status, evaluatedItems, passingCount, failingCount, unknownCount, uncheckedCount,
    findings: findings.map(({ id, code, subject }) => ({ id, code, subject })),
  })),
}, null, 2));
'@ | node --input-type=module -
```

Automated backend tests run with `npm test`.

## Structure

- `backend/` - Node.js + Express API (ES modules, Vitest + Supertest tests)
- `frontend/` - React + Vite + Tailwind CSS

## Prerequisites

Node.js `^22.12.0`, `^24.0.0` or `>=26.0.0`, and npm. These ranges come from the installed dependencies (Vitest 5 for the backend tests; Vite 8 for the frontend, which alone also allows `^20.19.0`). Odd-numbered releases such as 23 and 25 are not supported by Vitest 5. npm only prints a warning for an unsupported Node version unless `engine-strict` is enabled.

## Setup

```powershell
cd backend
npm install
copy .env.example .env   # PORT defaults to 5000; add GEMINI_API_KEY and GEMINI_MODEL for AI recommendations

cd ..\frontend
npm install
```

## Run (two terminals)

```powershell
# Terminal 1 - backend on http://localhost:5000
cd backend
npm run dev        # or: npm start

# Terminal 2 - frontend on http://localhost:5173
cd frontend
npm run dev
```

Open http://localhost:5173. The page should show "Backend connected". The Vite dev server proxies `/api` requests to `http://localhost:5000`.

## Test

```powershell
cd backend
npm test
```

## Verify the health endpoint manually

```powershell
curl http://localhost:5000/api/health
# {"status":"ok"}
```

## Environment variables

| Variable | Default | Where | Purpose |
|----------|---------|-------|---------|
| `PORT` | `5000` | `backend/.env` | Backend port. If you change it, update the proxy target in `frontend/vite.config.js`. |
| `GEMINI_API_KEY` | none | `backend/.env` | Gemini API key for recommendations. Optional; without it the AI step reports "unavailable". |
| `GEMINI_MODEL` | none | `backend/.env` | Gemini model name for recommendations. |
