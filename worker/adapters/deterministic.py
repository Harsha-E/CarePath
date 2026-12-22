"""Deterministic-first ingestion router.

Routes structured CAD/vector inputs to deterministic parsers (ezdxf, svgelements,
pdfplumber/pdfminer.six) and reserves ML adapters for ambiguous raster inputs.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from worker.adapters.base import InputFormat, enforce_commercial_license

IngestionMode = Literal["deterministic_parser", "raster_ml_pipeline"]


@dataclass(frozen=True)
class IngestionRoute:
    input_format: InputFormat
    mode: IngestionMode
    primary_registry_id: str
    optional_ml_fallback_ids: tuple[str, ...]


DEFAULT_ROUTES: dict[InputFormat, IngestionRoute] = {
    "dxf": IngestionRoute(
        input_format="dxf",
        mode="deterministic_parser",
        primary_registry_id="parser-ezdxf",
        optional_ml_fallback_ids=(),
    ),
    "svg": IngestionRoute(
        input_format="svg",
        mode="deterministic_parser",
        primary_registry_id="parser-svgelements",
        optional_ml_fallback_ids=(),
    ),
    "pdf_vector": IngestionRoute(
        input_format="pdf_vector",
        mode="deterministic_parser",
        primary_registry_id="parser-pdfplumber",
        optional_ml_fallback_ids=("ocr-paddleocr",),
    ),
    "pdf_raster": IngestionRoute(
        input_format="pdf_raster",
        mode="raster_ml_pipeline",
        primary_registry_id="parser-pypdfium2",
        optional_ml_fallback_ids=("vec-vtracer", "seg-sam2", "det-rtdetr", "ocr-paddleocr"),
    ),
    "png": IngestionRoute(
        input_format="png",
        mode="raster_ml_pipeline",
        primary_registry_id="geom-opencv",
        optional_ml_fallback_ids=("vec-vtracer", "seg-sam2", "det-rtdetr", "ocr-paddleocr"),
    ),
    "jpg": IngestionRoute(
        input_format="jpg",
        mode="raster_ml_pipeline",
        primary_registry_id="geom-opencv",
        optional_ml_fallback_ids=("vec-vtracer", "seg-sam2", "det-rtdetr", "ocr-paddleocr"),
    ),
}


def select_ingestion_route(
    input_format: InputFormat,
    *,
    verify_licenses: bool = True,
) -> IngestionRoute:
    """Return the deterministic-first route for an input format and enforce licenses."""
    route = DEFAULT_ROUTES[input_format]
    if verify_licenses:
        enforce_commercial_license(route.primary_registry_id)
        for fallback_id in route.optional_ml_fallback_ids:
            enforce_commercial_license(fallback_id)
    return route
