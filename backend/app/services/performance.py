"""Per-request stage timing without recording prompts or personal data."""

import logging
import threading
import time
import uuid
from contextlib import contextmanager
from contextvars import ContextVar


logger = logging.getLogger("app.performance")
_current_trace: ContextVar["RequestPerformance | None"] = ContextVar(
    "request_performance_trace", default=None
)


class RequestPerformance:
    def __init__(self, method: str, path: str, request_id: str | None = None) -> None:
        self.request_id = request_id or uuid.uuid4().hex[:12]
        self.method = method
        self.path = path
        self.status_code = 0
        self.error_category = "none"
        self.started = time.perf_counter()
        self.stages_ms: dict[str, float] = {}
        self.database_operations = 0
        self.database_statement_counts: dict[str, int] = {}
        self.database_statement_max_ms: dict[str, float] = {}
        self.database_pipeline_batches = 0
        self.database_pipeline_statements = 0
        self._lock = threading.Lock()

    def add(self, name: str, elapsed_ms: float) -> None:
        with self._lock:
            self.stages_ms[name] = self.stages_ms.get(name, 0.0) + elapsed_ms
            if name == "database":
                self.database_operations += 1
            elif name.startswith("db_statement:"):
                statement = name.partition(":")[2]
                self.database_statement_counts[statement] = (
                    self.database_statement_counts.get(statement, 0) + 1
                )
                self.database_statement_max_ms[statement] = max(
                    self.database_statement_max_ms.get(statement, 0.0),
                    elapsed_ms,
                )

    def add_pipeline(self, statement_count: int) -> None:
        with self._lock:
            self.database_pipeline_batches += 1
            self.database_pipeline_statements += statement_count


@contextmanager
def measure_stage(name: str):
    started = time.perf_counter()
    try:
        yield
    finally:
        trace = _current_trace.get()
        if trace is not None:
            trace.add(name, (time.perf_counter() - started) * 1000)


def record_stage(name: str, elapsed_ms: float) -> None:
    trace = _current_trace.get()
    if trace is not None:
        trace.add(name, elapsed_ms)


def record_pipeline(statement_count: int) -> None:
    trace = _current_trace.get()
    if trace is not None:
        trace.add_pipeline(statement_count)


class PerformanceLoggingMiddleware:
    """Log aggregated request timings, including streamed response duration."""

    def __init__(self, app) -> None:
        self.app = app

    async def __call__(self, scope, receive, send) -> None:
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return

        trace = RequestPerformance(
            scope.get("method", "?"), scope.get("path", "?")
        )
        token = _current_trace.set(trace)

        async def send_with_request_id(message):
            if message.get("type") == "http.response.start":
                trace.status_code = int(message.get("status", 0))
                if trace.status_code >= 500:
                    trace.error_category = "server_error"
                elif trace.status_code >= 400:
                    trace.error_category = "client_error"
                headers = list(message.get("headers") or [])
                existing_id = next(
                    (value for key, value in headers if key.lower() == b"x-request-id" and value),
                    None,
                )
                if existing_id:
                    try:
                        trace.request_id = existing_id.decode("ascii")
                    except UnicodeDecodeError:
                        pass
                else:
                    headers.append((b"x-request-id", trace.request_id.encode("ascii")))
                message = {**message, "headers": headers}
            await send(message)

        try:
            await self.app(scope, receive, send_with_request_id)
        except Exception as exc:
            trace.error_category = type(exc).__name__
            raise
        finally:
            total_ms = (time.perf_counter() - trace.started) * 1000
            outcome = "error" if (trace.status_code >= 400 or trace.error_category != "none") else "ok"
            statement_metrics = {
                label: {
                    "count": count,
                    "total_ms": round(trace.stages_ms.get(f"db_statement:{label}", 0.0), 1),
                    "max_ms": round(trace.database_statement_max_ms.get(label, 0.0), 1),
                }
                for label, count in trace.database_statement_counts.items()
            }
            logger.info(
                "request_timing request_id=%s method=%s path=%s status=%d outcome=%s "
                "error_category=%s total_ms=%.1f "
                "database_operations=%d database_statement_metrics=%s "
                "database_pipeline_batches=%d database_pipeline_statements=%d stages_ms=%s",
                trace.request_id,
                trace.method,
                trace.path,
                trace.status_code,
                outcome,
                trace.error_category,
                total_ms,
                trace.database_operations,
                statement_metrics,
                trace.database_pipeline_batches,
                trace.database_pipeline_statements,
                {key: round(value, 1) for key, value in trace.stages_ms.items()},
            )
            _current_trace.reset(token)
