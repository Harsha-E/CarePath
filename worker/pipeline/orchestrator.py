"""End-to-end floor-plan processing orchestrator combining all approved open-source libraries."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from contracts.python.models import Floor, NavigationGraph, VerificationIssue
from worker.adapters.base import InputFormat
from worker.adapters.deterministic import select_ingestion_route
from worker.pipeline.geometry import normalize_and_polygonize
from worker.pipeline.nav_graph import build_nav_graph
from worker.pipeline.parsers import (
    parse_dxf_file,
    parse_pdf_file,
    parse_raster_image,
    parse_svg_file,
)
from worker.pipeline.svg_safety import verify_magic_bytes


@dataclass
class PipelineOutput:
    adapter_id: str
    detected_format: InputFormat
    floor: Floor
    nav_graph: NavigationGraph
    verification_issues: list[VerificationIssue]
    warnings: list[str]
    raw_metadata: dict[str, object]


def detect_format_from_name(filename: str) -> InputFormat:
    low = filename.strip().lower()
    if low.endswith(".dwg"):
        raise ValueError("Proprietary .dwg files are not supported in v1. Export as .dxf or vector .pdf.")
    if low.endswith(".dxf"):
        return "dxf"
    if low.endswith(".svg"):
        return "svg"
    if low.endswith(".pdf"):
        return "pdf_vector"
    if low.endswith(".png"):
        return "png"
    if low.endswith(".jpg") or low.endswith(".jpeg"):
        return "jpg"
    raise ValueError(f"Unsupported floor-plan file extension: {filename}")


def process_floorplan_file(
    file_path: Path,
    *,
    filename: str,
    facility_id: str,
    building_id: str,
    floor_id: str,
    floor_index: int,
    floor_label: str,
    source_id: str,
    version_id: str = "ver_0001_draft",
) -> PipelineOutput:
    """Run magic-byte/XML check -> license-gated parser -> Shapely polygonize -> NetworkX graph."""
    fmt = detect_format_from_name(filename)
    verify_magic_bytes(filename, file_path.read_bytes())
    select_ingestion_route(fmt, verify_licenses=True)

    if fmt == "dxf":
        bundle = parse_dxf_file(file_path, source_id=source_id)
    elif fmt == "svg":
        bundle = parse_svg_file(file_path, source_id=source_id)
    elif fmt == "pdf_vector":
        bundle = parse_pdf_file(file_path, source_id=source_id)
    else:
        bundle = parse_raster_image(file_path, source_id=source_id)

    floor, issues, warnings = normalize_and_polygonize(
        bundle,
        floor_id=floor_id,
        floor_index=floor_index,
        floor_label=floor_label,
    )
    nav_graph, issues = build_nav_graph(
        facility_id=facility_id,
        version_id=version_id,
        building_id=building_id,
        floor=floor,
        existing_issues=issues,
    )

    return PipelineOutput(
        adapter_id=bundle.adapter_id,
        detected_format=fmt,
        floor=floor,
        nav_graph=nav_graph,
        verification_issues=issues,
        warnings=warnings,
        raw_metadata=bundle.raw_metadata,
    )
