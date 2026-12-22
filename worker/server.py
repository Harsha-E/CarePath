"""Hardened FastAPI server exposing the license-cleared Python geometry worker.

Security controls:
- Optional/production-enforced Bearer token authentication (WORKER_API_KEY, WORKER_ENV)
- Magic-byte & hardened SVG XML validation before parser invocation
- Upload size cap (enforced before parsing)
- Per-client sliding-window rate limiting
- Bounded concurrent processing semaphore & execution timeout
- Environment-configured CORS origins & X-Request-Id tracing
- Safe error responses (never leaks filesystem paths or stack traces)
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import logging
import os
import tempfile
import time
import uuid
from collections import defaultdict, deque
from pathlib import Path

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from worker.adapters.base import LicenseComplianceError
from worker.pipeline.orchestrator import process_floorplan_file
from worker.pipeline.svg_safety import verify_magic_bytes

logger = logging.getLogger("carepath.worker")

MAX_UPLOAD_BYTES = int(os.getenv("WORKER_MAX_UPLOAD_BYTES", str(50 * 1024 * 1024)))
RATE_LIMIT_PER_MIN = int(os.getenv("WORKER_RATE_LIMIT_PER_MIN", "30"))
MAX_CONCURRENCY = int(os.getenv("WORKER_MAX_CONCURRENCY", "4"))
PROCESS_TIMEOUT_SEC = float(os.getenv("WORKER_TIMEOUT_SECONDS", "30.0"))
WORKER_ENV = os.getenv("WORKER_ENV", "development").lower()
WORKER_API_KEY = os.getenv("WORKER_API_KEY", "").strip()

_default_origins = (
    "http://localhost:5173,http://127.0.0.1:5173"
    if WORKER_ENV != "production"
    else ""
)
ALLOWED_ORIGINS = [
    o.strip() for o in os.getenv("WORKER_CORS_ORIGINS", _default_origins).split(",") if o.strip()
]

app = FastAPI(title="CarePath Geometry Worker API", version="1.1.0")
if ALLOWED_ORIGINS:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=ALLOWED_ORIGINS,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "X-Request-Id", "X-Tenant-Id"],
    )

_rate_buckets: dict[str, deque[float]] = defaultdict(deque)
_concurrency_sem = asyncio.Semaphore(MAX_CONCURRENCY)


def _check_rate_limit(client_key: str) -> None:
    now = time.monotonic()
    bucket = _rate_buckets[client_key]
    cutoff = now - 60.0
    while bucket and bucket[0] < cutoff:
        bucket.popleft()
    if len(bucket) >= RATE_LIMIT_PER_MIN:
        raise HTTPException(
            status_code=429,
            detail={"code": "RATE_LIMITED", "message": "Too many requests; retry later.", "retryable": True},
        )
    bucket.append(now)


def require_auth(
    request: Request,
    authorization: str | None = Header(default=None),
) -> str:
    """Verify Bearer token when WORKER_API_KEY is configured, and fail closed in production."""
    if not WORKER_API_KEY:
        if WORKER_ENV == "production":
            raise HTTPException(
                status_code=503,
                detail={"code": "AUTH_MISCONFIGURED", "message": "Worker authentication key not configured.", "retryable": False},
            )
        return request.client.host if request.client else "dev-local"

    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(
            status_code=401,
            detail={"code": "UNAUTHORIZED", "message": "Missing Bearer authorization token.", "retryable": False},
        )
    token = authorization[7:].strip()
    if not hmac.compare_digest(token, WORKER_API_KEY):
        raise HTTPException(
            status_code=401,
            detail={"code": "UNAUTHORIZED", "message": "Invalid authorization token.", "retryable": False},
        )
    return hashlib.sha256(token.encode("utf-8")).hexdigest()[:16]


@app.middleware("http")
async def add_request_id_and_safe_errors(request: Request, call_next):
    request_id = request.headers.get("X-Request-Id") or f"req_{uuid.uuid4().hex[:12]}"
    request.state.request_id = request_id
    try:
        response = await call_next(request)
    except Exception:
        logger.exception("Unhandled worker error request_id=%s", request_id)
        response = JSONResponse(
            status_code=500,
            content={
                "code": "INTERNAL_ERROR",
                "message": "An unexpected processing error occurred.",
                "retryable": True,
                "request_id": request_id,
            },
        )
    response.headers["X-Request-Id"] = request_id
    return response


@app.get("/api/v1/health")
def health() -> dict[str, object]:
    return {
        "status": "ok",
        "service": "carepath-geometry-worker",
        "env": WORKER_ENV,
        "auth_configured": bool(WORKER_API_KEY),
        "adapters": [
            "parser-ezdxf",
            "parser-svgelements",
            "parser-pdfplumber",
            "parser-pypdfium2",
            "geom-opencv",
            "geom-shapely",
            "geom-networkx",
        ],
    }


@app.post("/api/v1/process-floorplan")
async def process_floorplan(
    request: Request,
    file: UploadFile = File(...),
    facility_id: str = Form("fac_local"),
    building_id: str = Form("bld_main"),
    floor_id: str = Form("flr_00"),
    floor_index: int = Form(0),
    floor_label: str = Form("G"),
    source_id: str = Form("src_upload"),
    auth_subject: str = Depends(require_auth),
) -> dict[str, object]:
    request_id = getattr(request.state, "request_id", f"req_{uuid.uuid4().hex[:12]}")
    client_ip = request.client.host if request.client else "unknown"
    _check_rate_limit(f"{auth_subject}:{client_ip}")

    filename = Path(file.filename or "upload").name  # strip any directory traversal components
    raw = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(raw) == 0:
        raise HTTPException(
            status_code=422,
            detail={"code": "EMPTY_FILE", "message": "Uploaded file is empty.", "retryable": False},
        )
    if len(raw) > MAX_UPLOAD_BYTES:
        raise HTTPException(
            status_code=413,
            detail={"code": "FILE_TOO_LARGE", "message": "Uploaded file exceeds size limit.", "retryable": False},
        )

    # Zero-trust signature & hardened XML/SVG validation before writing temp files or invoking parsers.
    try:
        verified_fmt = verify_magic_bytes(filename, raw)
    except ValueError as exc:
        raise HTTPException(
            status_code=422,
            detail={"code": "INVALID_FILE", "message": str(exc), "retryable": False},
        ) from exc

    sha256 = hashlib.sha256(raw).hexdigest()
    suffix = Path(filename).suffix.lower()

    async with _concurrency_sem:
        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp_path = Path(tmp_dir) / f"input{suffix}"
            tmp_path.write_bytes(raw)
            try:
                out = await asyncio.wait_for(
                    asyncio.to_thread(
                        process_floorplan_file,
                        tmp_path,
                        filename=filename,
                        facility_id=facility_id,
                        building_id=building_id,
                        floor_id=floor_id,
                        floor_index=floor_index,
                        floor_label=floor_label,
                        source_id=source_id,
                    ),
                    timeout=PROCESS_TIMEOUT_SEC,
                )
            except asyncio.TimeoutError as exc:
                raise HTTPException(
                    status_code=504,
                    detail={"code": "PROCESSING_TIMEOUT", "message": "Processing exceeded allowed time budget.", "retryable": True},
                ) from exc
            except LicenseComplianceError as exc:
                raise HTTPException(
                    status_code=403,
                    detail={"code": "LICENSE_BLOCKED", "message": str(exc), "retryable": False},
                ) from exc
            except ValueError as exc:
                raise HTTPException(
                    status_code=422,
                    detail={"code": "PARSE_ERROR", "message": str(exc), "retryable": False},
                ) from exc

    return {
        "schema_version": "1.0.0",
        "request_id": request_id,
        "source_id": source_id,
        "filename": filename,
        "sha256": sha256,
        "detected_format": verified_fmt,
        "adapter_id": out.adapter_id,
        "warnings": out.warnings,
        "raw_metadata": out.raw_metadata,
        "floor_draft": out.floor.model_dump(),
        "nav_graph_draft": out.nav_graph.model_dump(),
        "verification_issues": [i.model_dump() for i in out.verification_issues],
    }
