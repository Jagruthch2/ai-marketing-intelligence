# AI Marketing Intelligence Assistant

Crawls a product website, measures SEO metrics, computes a deterministic SEO score and (in later stages) uses an LLM to write prioritised marketing recommendations.

**Current status: Stage 4 (deterministic SEO analysis and scoring).** The backend has a safe HTTP service, a robots-aware BFS crawler, five deterministic SEO metrics and a weighted scoring service. There is no audit endpoint, OpenAI integration or dashboard yet.

To run a real-site crawl and print a summary without raw HTML bodies, from `backend/`:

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
copy .env.example .env   # optional; PORT defaults to 5000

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
