
import logging
import os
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
            if os.getenv("SKIP_STARTUP_DB_INIT", "").strip().lower() in {"1", "true", "yes"}:
                logger.info("Skipping startup DB init (SKIP_STARTUP_DB_INIT enabled).")
            else:
                init_db()
                logger.info("Database initialized successfully.")
        except Exception:
            logger.exception("Database initialization failed.")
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
# Health check
# --------------------------------------------------

@app.get("/", tags=["Health"])
async def root():
    return {
        "success": True,
        "message": "AI Document Chatbot API is running.",
        "version": app.version,
    }


@app.get("/api/health", tags=["Health"])
async def health_check():
    from starlette.concurrency import run_in_threadpool

    def _ping_db() -> None:
        with get_connection() as conn:
            conn.execute("SELECT 1").fetchone()

    try:
        await run_in_threadpool(_ping_db)
        return {
            "success": True,
            "status": "healthy",
            "service": "AI Document Chatbot API",
        }
    except Exception:
        logger.exception("Health check database ping failed.")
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
