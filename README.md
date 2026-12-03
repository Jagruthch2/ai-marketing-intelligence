# AI Marketing Intelligence Assistant

Crawls a product website, measures SEO metrics, computes a deterministic SEO score and (in later stages) uses an LLM to write prioritised marketing recommendations.

**Current status: Stage 3B (BFS crawler).** The backend has a health check, URL utilities (`backend/src/utils/url.utils.js`), a safe fetching service (`backend/src/services/http.service.js`) and a polite BFS crawler that honours robots.txt (`backend/src/services/crawler.service.js`), all covered by tests. There are no SEO metrics, scoring, AI functionality or audit endpoint yet.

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
