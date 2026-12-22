"""FastAPI HTTP server exposing the approved open-source Python geometry worker to the CarePath portal.

Endpoints:
  GET  /api/v1/health
  POST /api/v1/process-floorplan   (multipart/form-data)
"""

from __future__ import annotations

import asyncio
import hashlib
import tempfile
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware

from worker.adapters.base import LicenseComplianceError
from worker.pipeline.orchestrator import process_floorplan_file

MAX_UPLOAD_BYTES = 50 * 1024 * 1024
UPLOAD_CHUNK_BYTES = 1024 * 1024  # 1 MiB streaming chunks

app = FastAPI(title="CarePath Geometry Worker API", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:4173",
        "http://127.0.0.1:4173",
    ],
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)


@app.get("/api/v1/health")
def health() -> dict[str, object]:
    return {
        "status": "ok",
        "service": "carepath-geometry-worker",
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
    file: UploadFile = File(...),
    facility_id: str = Form("fac_local"),
    building_id: str = Form("bld_main"),
    floor_id: str = Form("flr_00"),
    floor_index: int = Form(0),
    floor_label: str = Form("G"),
    source_id: str = Form("src_upload"),
) -> dict[str, object]:
    filename = file.filename or "upload"
    suffix = Path(filename).suffix.lower()
    hasher = hashlib.sha256()
    total_bytes = 0

    with tempfile.TemporaryDirectory() as tmp_dir:
        tmp_path = Path(tmp_dir) / f"input{suffix}"
        with tmp_path.open("wb") as dst:
            while True:
                chunk = await file.read(UPLOAD_CHUNK_BYTES)
                if not chunk:
                    break
                total_bytes += len(chunk)
                if total_bytes > MAX_UPLOAD_BYTES:
                    raise HTTPException(
                        status_code=413,
                        detail="Uploaded file exceeds 50 MB limit.",
                    )
                hasher.update(chunk)
                dst.write(chunk)

        if total_bytes == 0:
            raise HTTPException(status_code=422, detail="Uploaded file is empty.")

        sha256 = hasher.hexdigest()
        try:
            out = await asyncio.to_thread(
                process_floorplan_file,
                tmp_path,
                filename=filename,
                facility_id=facility_id,
                building_id=building_id,
                floor_id=floor_id,
                floor_index=floor_index,
                floor_label=floor_label,
                source_id=source_id,
            )
        except LicenseComplianceError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    return {
        "schema_version": "1.0.0",
        "source_id": source_id,
        "filename": filename,
        "sha256": sha256,
        "detected_format": out.detected_format,
        "adapter_id": out.adapter_id,
        "warnings": out.warnings,
        "raw_metadata": out.raw_metadata,
        "floor_draft": out.floor.model_dump(),
        "nav_graph_draft": out.nav_graph.model_dump(),
        "verification_issues": [i.model_dump() for i in out.verification_issues],
    }
