
import asyncio
import logging
import os
import threading
import time
import weakref
from contextlib import asynccontextmanager
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

# --------------------------------------------------
# Environment configuration
# --------------------------------------------------

BACKEND_DIR = Path(__file__).resolve().parents[1]
ENV_FILE = BACKEND_DIR / ".env"

# A backend-specific file wins, while the project-level file remains a
# convenient fallback for local runs. Real environment variables take priority.
load_dotenv(ENV_FILE, override=False)
load_dotenv(BACKEND_DIR.parent / ".env", override=False)

# --------------------------------------------------
# Logging configuration
# --------------------------------------------------

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(levelname)s | %(name)s | %(message)s",
)

# Hide HTTP request URLs that may contain API keys.
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)

logger = logging.getLogger(__name__)

# --------------------------------------------------
# Database and router imports
# --------------------------------------------------

from app.services.database import init_db
from app.services.db_connection import (
    RequestDatabaseSessionMiddleware,
    connection_target,
    get_connection,
)
from app.services.performance import PerformanceLoggingMiddleware
from app.routers import (
    auth,
    chat,
    documents,
    conversations,
    tools,
    export,
)

# --------------------------------------------------
# Application lifespan
# --------------------------------------------------

@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("Starting AI Document Chatbot API...")
    from app.services.llm_service import (
        close_shared_http_client,
        open_shared_http_client,
    )

    open_shared_http_client()
    try:
        try:
            provider, target, source = connection_target()
            if provider == "Turso":
                logger.info(
                    "Active database provider: %s | host=%s",
                    provider,
                    target,
                )
            else:
                logger.info(
                    "Active database provider: %s | path=%s | path_source=%s",
                    provider,
                    target,
                    source,
                )
            init_db()
            logger.info("Database initialized successfully.")
        except Exception as exc:
            logger.exception(
                "Database initialization failed (runtime=%s, error_type=%s).",
                "vercel" if os.getenv("VERCEL") else "local",
                type(exc).__name__,
            )
            raise
        yield
    finally:
        await close_shared_http_client()
        logger.info("AI Document Chatbot API stopped.")

# --------------------------------------------------
# FastAPI application
# --------------------------------------------------

app = FastAPI(
    title="AI Document Chatbot API",
    description=(
        "AI-powered document assistant with multi-document RAG, "
        "conversation history, document analysis and exports."
    ),
    version="1.0.0",
    lifespan=lifespan,
)

# --------------------------------------------------
# CORS configuration
# --------------------------------------------------

is_vercel = bool(os.getenv("VERCEL"))

DEFAULT_FRONTEND_ORIGINS = (
    []
    if is_vercel
    else [
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "http://localhost:5173",
        "http://127.0.0.1:5173",
    ]
)

configured_origins = os.getenv("FRONTEND_URL", "")

frontend_origins = set(DEFAULT_FRONTEND_ORIGINS)

frontend_origins.update(
    origin.strip().rstrip("/")
    for origin in configured_origins.split(",")
    if origin.strip()
)

for vercel_host in (
    os.getenv("VERCEL_URL", ""),
    os.getenv("VERCEL_BRANCH_URL", ""),
    os.getenv("VERCEL_PROJECT_PRODUCTION_URL", ""),
):
    host = vercel_host.strip().rstrip("/")
    if host:
        if host.startswith(("http://", "https://")):
            frontend_origins.add(host)
        else:
            frontend_origins.add(f"https://{host}")

allowed_origins = sorted(frontend_origins)

logger.info("Allowed frontend origins: %s", allowed_origins)

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Accept", "X-Requested-With"],
    expose_headers=["Content-Disposition", "X-Conversation-Id"],
    max_age=600,
)
app.add_middleware(RequestDatabaseSessionMiddleware)
app.add_middleware(PerformanceLoggingMiddleware)

# --------------------------------------------------
# Register API routers
# --------------------------------------------------

app.include_router(
    chat.router,
    prefix="/api/chat",
    tags=["Chat"],
)

app.include_router(auth.router, prefix="/api/auth", tags=["Authentication"])

app.include_router(
    documents.router,
    prefix="/api/documents",
    tags=["Documents"],
)

app.include_router(
    conversations.router,
    prefix="/api/conversations",
    tags=["Conversations"],
)

app.include_router(
    tools.router,
    prefix="/api/tools",
    tags=["AI Tools"],
)

app.include_router(
    export.router,
    prefix="/api/export",
    tags=["Export"],
)

# --------------------------------------------------
# Health check endpoints
# --------------------------------------------------

_HEALTH_CACHE_TTL_SECONDS = 15.0
_READY_CACHE_TTL_SECONDS = 5.0
_HEALTH_DB_TIMEOUT_SECONDS = 5.0
_health_cache_lock = threading.Lock()
_health_cache: dict[str, tuple[float, bool]] = {}
_health_inflight_locks: weakref.WeakKeyDictionary[
    asyncio.AbstractEventLoop, dict[str, asyncio.Lock]
] = weakref.WeakKeyDictionary()
_health_active_pings: set[str] = set()


def _ping_database() -> None:
    with get_connection() as conn:
        conn.execute("SELECT 1").fetchone()


def _get_health_inflight_lock(cache_key: str) -> asyncio.Lock:
    loop = asyncio.get_running_loop()
    with _health_cache_lock:
        loop_locks = _health_inflight_locks.get(loop)
        if loop_locks is None:
            loop_locks = {}
            _health_inflight_locks[loop] = loop_locks
        lock = loop_locks.get(cache_key)
        if lock is None:
            lock = asyncio.Lock()
            loop_locks[cache_key] = lock
        return lock


def _run_bounded_ping(cache_key: str) -> bool:
    """Run _ping_database while guarding against overlapping stuck workers."""
    try:
        _ping_database()
        return True
    finally:
        with _health_cache_lock:
            _health_active_pings.discard(cache_key)


async def _check_database_ready(cache_key: str, ttl_seconds: float) -> bool:
    from starlette.concurrency import run_in_threadpool

    now = time.monotonic()
    with _health_cache_lock:
        cached = _health_cache.get(cache_key)
        if cached is not None and cached[0] > now and cached[1]:
            return True

    # Single-flight guard per event loop & cache key prevents cache stampedes.
    async with _get_health_inflight_lock(cache_key):
        now = time.monotonic()
        with _health_cache_lock:
            cached = _health_cache.get(cache_key)
            if cached is not None and cached[0] > now and cached[1]:
                return True
            if cache_key in _health_active_pings:
                # A prior timed-out worker thread is still running; do not
                # spawn another blocked worker thread.
                return False
            _health_active_pings.add(cache_key)

        try:
            await asyncio.wait_for(
                run_in_threadpool(_run_bounded_ping, cache_key),
                timeout=_HEALTH_DB_TIMEOUT_SECONDS,
            )
            with _health_cache_lock:
                _health_cache[cache_key] = (time.monotonic() + ttl_seconds, True)
            return True
        except Exception:
            logger.exception("Health check database ping failed.")
            with _health_cache_lock:
                _health_cache.pop(cache_key, None)
            return False


def clear_health_cache() -> None:
    with _health_cache_lock:
        _health_cache.clear()
        _health_inflight_locks.clear()
        _health_active_pings.clear()


@app.get("/", tags=["Health"])
async def root():
    return {
        "success": True,
        "message": "AI Document Chatbot API is running.",
        "version": app.version,
    }


@app.get("/api/health/live", tags=["Health"])
async def health_live():
    return {
        "success": True,
        "status": "alive",
        "service": "AI Document Chatbot API",
    }


@app.get("/api/health/ready", tags=["Health"])
async def health_ready():
    from app.services.storage import storage_status

    db_ok = await _check_database_ready("ready", _READY_CACHE_TTL_SECONDS)
    storage_ok, storage_state = storage_status()
    ready = db_ok and storage_ok

    payload = {
        "success": ready,
        "status": "ready" if ready else "degraded",
        "service": "AI Document Chatbot API",
        "checks": {
            "database": "ok" if db_ok else "unavailable",
            "storage": "ok" if storage_ok else storage_state,
        },
    }
    if ready:
        return payload
    return JSONResponse(status_code=503, content=payload)


@app.get("/api/health", tags=["Health"])
async def health_check():
    db_ok = await _check_database_ready("health", _HEALTH_CACHE_TTL_SECONDS)
    if db_ok:
        return {
            "success": True,
            "status": "healthy",
            "service": "AI Document Chatbot API",
        }
    return JSONResponse(
        status_code=503,
        content={
            "success": False,
            "status": "degraded",
            "service": "AI Document Chatbot API",
        },
    )

# --------------------------------------------------
# HTTP exception handler
# --------------------------------------------------

@app.exception_handler(Exception)
async def global_exception_handler(
    request: Request,
    exc: Exception,
):
    logger.exception(
        "Unhandled exception on %s %s",
        request.method,
        request.url.path,
    )

    return JSONResponse(
        status_code=500,
        content={
            "success": False,
            "message": "Something went wrong. Please try again.",
        },
    )
