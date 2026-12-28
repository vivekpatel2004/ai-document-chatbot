# AI Document Chatbot

A chat-first document assistant built with React, Vite, TypeScript, FastAPI, SQLite/libSQL, and Gemini. Users upload private PDF, DOCX, or TXT files, then ask questions grounded in selected documents. Answers stream into a persistent conversation with page-aware citations.

## Features

- Email/password signup and login with server-validated ownership for documents, conversations, messages, downloads, and exports.
- New Chat, Overview, Documents, Chat History, and Settings navigation.
- Private PDF, DOCX, and TXT uploads. Local disk is the development default; Backblaze B2 or Cloudflare R2 use the existing S3-compatible adapter.
- Gemini `gemini-embedding-001` vectors stored with document chunks; RAG retrieval scopes context to selected, authenticated-user documents.
- Gemini streaming, citations with filename/page references, persistent chat history, light/dark themes, and TXT/Markdown/PDF export.
- SQLite for local development and Turso/libSQL for hosted persistence.

## Local setup on Windows

Install Python 3.11+, Node.js 20+, and npm. From PowerShell at the project root:

```powershell
Copy-Item backend/.env.example backend/.env
Set-Location backend
py -3.11 -m venv venv
.\venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
Set-Location ..\frontend
npm ci
```

Edit `backend/.env` and set the existing `GEMINI_API_KEY` used by Gemini chat (or the supported `GOOGLE_API_KEY` alias). Keep SQLite and local file storage for a simple local run. Start the services in separate terminals:

```powershell
# Terminal 1, from backend/
.\venv\Scripts\Activate.ps1
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000

# Terminal 2, from frontend/
npm run dev
```

Open <http://localhost:3000>. Vite automatically proxies `/api/*` requests to `http://127.0.0.1:8000` in development. Sign up, upload a PDF/DOCX/TXT document, select it for a new chat, ask a question, then revisit the conversation from Chat History. Use the conversation export control to download PDF, DOCX, Markdown, or TXT.

## Environment and services

Copy the backend template to `backend/.env`. The full variable reference and provider examples are in [CONFIGURATION.md](CONFIGURATION.md) and [ENVIRONMENT.md](ENVIRONMENT.md).

- Local mode: `DATABASE_PROVIDER=sqlite`, `STORAGE_PROVIDER=local`.
- Hosted mode: set `DATABASE_PROVIDER=turso`, `DATABASE_URL`, and `DATABASE_AUTH_TOKEN`; set `STORAGE_PROVIDER=r2` with the B2 or R2 endpoint, access key, secret key, and bucket name. The `R2_*` names are retained for compatibility with the S3 adapter.
- Keep every database, Gemini, and object-storage secret on the backend. Only the public API URL belongs in `VITE_API_BASE_URL`.
- Do not use local SQLite, `uploads/`, or ChromaDB directories as production persistence. The app's current RAG data is stored in database chunks; old local Chroma files are not required by the current request path.

## Docker development

Create `backend/.env` and set `GOOGLE_API_KEY`, then run from the project root:

```powershell
docker compose up --build
```

The frontend is at <http://localhost>, the API at <http://localhost:8000>, and the health endpoint is `/api/health`. Compose passes the backend configuration from `backend/.env`; the example file defaults to SQLite and local uploads. Set those providers to `sqlite`/`local` for local-only development, or to `turso`/`r2` to deliberately use hosted services. Do not rely on container files for production persistence.

## Deployment (Vercel Full-Stack: Frontend + FastAPI Backend)

This repository is configured to deploy both the React + Vite frontend and the Python FastAPI backend in a single Vercel project using [`vercel.json`](vercel.json) and [`api/index.py`](api/index.py).

- **API routing:** `/api/*` is routed to the Python Serverless Function (`api/index.py`).
- **Frontend SPA:** All other routes serve `frontend/dist/index.html`.
- **Same-origin API URL:** Leave `VITE_API_BASE_URL` empty when deploying both together on Vercel so the frontend calls relative `/api/...` paths.
- **Required Vercel environment variables (backend secrets — never prefix with `VITE_`):**
  - `DATABASE_PROVIDER=turso`
  - `DATABASE_URL=libsql://...`
  - `DATABASE_AUTH_TOKEN=...`
  - `GEMINI_API_KEY=...` (or `GOOGLE_API_KEY`)
  - `STORAGE_PROVIDER=r2`
  - `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_ENDPOINT` (or `R2_ACCOUNT_ID` for Cloudflare R2)
- **Optional serverless tuning variables:**
  - `GEMINI_MODEL` (default configured in `backend/app/services/llm_service.py`)
  - `LLM_REQUEST_TIMEOUT_SECONDS` (defaults to `55` on Vercel, `120` locally)
  - `MAX_UPLOAD_FILE_SIZE_MB` (recommended `4` on Vercel Serverless Functions; default `25` locally)
  - `SKIP_STARTUP_DB_INIT=true` (optional after schema migration to reduce cold-start latency)
  - `FRONTEND_URL` (only needed if serving the frontend from additional origins)

### Health Endpoints

- `GET /api/health/live` — Instant process liveness check (never calls DB, R2, or Gemini).
- `GET /api/health/ready` — Readiness check for database connectivity (5s healthy cache) and storage configuration (no network call to R2/Gemini); returns HTTP `503` if degraded.
- `GET /api/health` — Backward-compatible health check with a 15s healthy cache to avoid redundant DB round trips while still returning `503` on failures.

### Known Vercel Serverless Limitations

- **Request body limit (4.5 MB):** Vercel Serverless Functions cap incoming request payloads at 4.5 MB. For larger PDFs/DOCX files (up to 25 MB), either use direct-to-R2/B2 presigned uploads or host the FastAPI backend on a container service (Render, Cloud Run, Railway) and set `VITE_API_BASE_URL`.
- **Execution timeout:** Configured with `maxDuration: 60` in `vercel.json` (subject to your Vercel plan limit). Very large documents with many chunks to embed may exceed serverless timeouts.
- **Ephemeral filesystem:** `DATABASE_PROVIDER=sqlite` and `STORAGE_PROVIDER=local` do not persist on Vercel. Always use Turso and S3-compatible object storage (R2/B2) in production.
- **Per-instance memory caches:** In-memory document metadata caches, fallback embedding caches, and per-process embedding rate limiters are not shared across concurrent serverless instances.
- **Python bundle size:** Monitor the first deployment bundle size against Vercel's 250 MB unzipped function limit (`pymupdf`, `numpy`, `boto3`, `reportlab`, `google-genai`, `python-docx`).

See [DEPLOYMENT.md](DEPLOYMENT.md) for alternative split deployments and operations guidance.

## Checks

```powershell
Set-Location backend
python -m unittest discover -s tests -v
python -m compileall -q app
Set-Location ..\frontend
npm run build
```

For operations and backup guidance, see [ADMIN_GUIDE.md](ADMIN_GUIDE.md).
