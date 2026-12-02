# AI Marketing Intelligence Assistant

Crawls a product website, measures SEO metrics, computes a deterministic SEO score and (in later stages) uses an LLM to write prioritised marketing recommendations.

**Current status: Stage 1 (project initialisation).** Only a health check exists. There is no crawling, scoring or AI functionality yet.

## Structure

- `backend/` - Node.js + Express API (ES modules, Vitest + Supertest tests)
- `frontend/` - React + Vite + Tailwind CSS

## Prerequisites

Node.js 20 or newer and npm.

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
