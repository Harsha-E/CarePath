"""Model adapter interfaces and commercial-use license gate.

Every parser, vectorization step, OCR engine, and ML model outputs canonical
structures matching /contracts/v1/facility.schema.json via contracts.python.models.
Swapping a model implementation never requires changing the canonical facility schema.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal, Optional, Protocol, runtime_checkable

from contracts.python.models import Opening, POI, Space, Wall

InputFormat = Literal["dxf", "svg", "pdf_vector", "pdf_raster", "png", "jpg"]

REGISTRY_PATH = Path(__file__).resolve().parent.parent / "registry" / "model_registry.json"


class LicenseComplianceError(RuntimeError):
    """Raised when attempting to register or run a non-compliant model/library."""


@dataclass(frozen=True)
class ModelMetadata:
    registry_id: str
    name: str
    task: str
    commercial_use_status: str
    code_license: str
    weights_license: str
    dataset_license: str


@dataclass
class ExtractionResult:
    """Canonical floor-level extraction output independent of the backing model."""

    source_id: str
    adapter_id: str
    walls: list[Wall] = field(default_factory=list)
    spaces: list[Space] = field(default_factory=list)
    openings: list[Opening] = field(default_factory=list)
    pois: list[POI] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    raw_metadata: dict[str, object] = field(default_factory=dict)


def load_registry(path: Path = REGISTRY_PATH) -> dict[str, object]:
    with path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def get_registry_entry(registry_id: str, path: Path = REGISTRY_PATH) -> dict[str, object]:
    registry = load_registry(path)
    entries: list[dict[str, object]] = registry["entries"]  # type: ignore[assignment]
    for entry in entries:
        if entry["id"] == registry_id:
            return entry
    raise KeyError(f"Registry entry not found: {registry_id!r}")


def enforce_commercial_license(
    registry_id: str,
    *,
    allow_non_commercial_research: bool = False,
    path: Path = REGISTRY_PATH,
) -> ModelMetadata:
    """Validate that a model/library is cleared for commercial SaaS use."""
    registry = load_registry(path)
    allowed = set(registry["policy"]["allowed_commercial_statuses"])  # type: ignore[index]
    entry = get_registry_entry(registry_id, path=path)
    status = str(entry["commercial_use_status"])

    if status not in allowed and not allow_non_commercial_research:
        raise LicenseComplianceError(
            f"Blocked non-compliant component '{registry_id}' "
            f"(commercial_use_status={status}, "
            f"code={entry['code_license']}, "
            f"weights={entry['weights_license']}, "
            f"dataset={entry['dataset_license']})."
        )

    return ModelMetadata(
        registry_id=str(entry["id"]),
        name=str(entry["name"]),
        task=str(entry["task"]),
        commercial_use_status=status,
        code_license=str(entry["code_license"]),
        weights_license=str(entry["weights_license"]),
        dataset_license=str(entry["dataset_license"]),
    )


@runtime_checkable
class StructuredParserAdapter(Protocol):
    registry_id: str

    def supported_formats(self) -> tuple[InputFormat, ...]: ...
    def parse(self, file_path: Path, source_id: str) -> ExtractionResult: ...


@runtime_checkable
class RasterSegmentationAdapter(Protocol):
    registry_id: str

    def segment(self, image_path: Path, source_id: str) -> ExtractionResult: ...


@runtime_checkable
class SymbolDetectionAdapter(Protocol):
    registry_id: str

    def detect_symbols(self, image_path: Path, source_id: str) -> ExtractionResult: ...


@runtime_checkable
class VectorizationAdapter(Protocol):
    registry_id: str

    def vectorize(self, raster_path: Path, output_svg_path: Path) -> Path: ...


@runtime_checkable
class OCRAdapter(Protocol):
    registry_id: str

    def extract_labels(self, image_path: Path) -> list[dict[str, object]]: ...
