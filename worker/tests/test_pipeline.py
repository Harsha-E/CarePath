"""End-to-end tests exercising the real license-cleared open-source Python pipeline:
ezdxf, svgelements, pdfplumber, pypdfium2, OpenCV, Shapely, NetworkX, and FastAPI.
"""

from __future__ import annotations

from pathlib import Path

import cv2
import ezdxf
import numpy as np
import pytest
from fastapi.testclient import TestClient

from worker.adapters.base import LicenseComplianceError, enforce_commercial_license
from worker.pipeline.orchestrator import process_floorplan_file
from worker.server import app


def _make_dxf(path: Path) -> None:
    doc = ezdxf.new("R2010")
    doc.header["$INSUNITS"] = 6  # meters
    msp = doc.modelspace()
    # Outer 20m x 10m rectangle split into two rooms: Lobby (0..10) & Pharmacy (10..20)
    msp.add_lwpolyline([(0, 0), (20, 0), (20, 10), (0, 10)], close=True, dxfattribs={"layer": "A-WALL"})
    msp.add_line((10, 0), (10, 10), dxfattribs={"layer": "A-WALL"})
    msp.add_text("Main Lobby", dxfattribs={"insert": (5, 5), "layer": "A-TEXT"})
    msp.add_text("Pharmacy", dxfattribs={"insert": (15, 5), "layer": "A-TEXT"})
    doc.saveas(str(path))


def _make_svg(path: Path) -> None:
    svg = """<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200">
      <rect x="0" y="0" width="200" height="200" fill="none" stroke="black"/>
      <rect x="200" y="0" width="200" height="200" fill="none" stroke="black"/>
      <text x="80" y="100">Corridor</text>
      <text x="280" y="100">OPD Room</text>
    </svg>"""
    path.write_text(svg, encoding="utf-8")


def _make_png(path: Path) -> None:
    img = np.full((300, 500), 255, dtype=np.uint8)
    cv2.rectangle(img, (40, 40), (460, 260), 0, 5)
    cv2.line(img, (250, 40), (250, 260), 0, 5)
    cv2.imwrite(str(path), img)


def test_license_gate_blocks_non_compliant_components() -> None:
    for blocked_id in ("seg-cubicasa5k", "vec-potrace", "seg-deepfloorplan", "det-yolov8-ultralytics"):
        with pytest.raises(LicenseComplianceError):
            enforce_commercial_license(blocked_id)


def test_dxf_pipeline_extracts_rooms_labels_and_graph(tmp_path: Path) -> None:
    dxf_path = tmp_path / "ground.dxf"
    _make_dxf(dxf_path)
    out = process_floorplan_file(
        dxf_path,
        filename="ground.dxf",
        facility_id="fac_test",
        building_id="bld_main",
        floor_id="flr_00",
        floor_index=0,
        floor_label="G",
        source_id="src_dxf",
    )
    assert out.adapter_id == "parser-ezdxf"
    assert len(out.floor.walls) >= 5
    assert len(out.floor.spaces) == 2
    names = {s.name for s in out.floor.spaces}
    assert "Main Lobby" in names
    assert "Pharmacy" in names
    assert len(out.nav_graph.nodes) == 2
    assert len(out.nav_graph.edges) >= 1
    assert out.nav_graph.validation.connected_components == 1
    # Never silently invent doors or verified accessibility.
    assert out.floor.openings == []
    assert all(not s.accessibility.verified for s in out.floor.spaces)


def test_svg_pipeline_extracts_spaces_and_blocks_script(tmp_path: Path) -> None:
    svg_path = tmp_path / "plan.svg"
    _make_svg(svg_path)
    out = process_floorplan_file(
        svg_path,
        filename="plan.svg",
        facility_id="fac_test",
        building_id="bld_main",
        floor_id="flr_00",
        floor_index=0,
        floor_label="G",
        source_id="src_svg",
    )
    assert out.adapter_id == "parser-svgelements"
    assert len(out.floor.walls) >= 4
    assert len(out.floor.spaces) == 2
    assert len(out.nav_graph.edges) >= 1

    bad_svg = tmp_path / "bad.svg"
    bad_svg.write_text("<svg><script>alert(1)</script></svg>", encoding="utf-8")
    with pytest.raises(ValueError, match="disallowed"):
        process_floorplan_file(
            bad_svg,
            filename="bad.svg",
            facility_id="fac_test",
            building_id="bld_main",
            floor_id="flr_00",
            floor_index=0,
            floor_label="G",
            source_id="src_bad",
        )


def test_raster_opencv_pipeline_extracts_wall_hints(tmp_path: Path) -> None:
    png_path = tmp_path / "scan.png"
    _make_png(png_path)
    out = process_floorplan_file(
        png_path,
        filename="scan.png",
        facility_id="fac_test",
        building_id="bld_main",
        floor_id="flr_00",
        floor_index=0,
        floor_label="G",
        source_id="src_png",
    )
    assert out.adapter_id == "geom-opencv"
    assert len(out.floor.walls) >= 4
    assert out.floor.transform.calibration_verified is False


def test_fastapi_endpoints_health_and_dxf_upload(tmp_path: Path) -> None:
    client = TestClient(app)
    res_health = client.get("/api/v1/health")
    assert res_health.status_code == 200
    assert "parser-ezdxf" in res_health.json()["adapters"]

    dxf_path = tmp_path / "api_test.dxf"
    _make_dxf(dxf_path)
    with dxf_path.open("rb") as fh:
        res = client.post(
            "/api/v1/process-floorplan",
            files={"file": ("api_test.dxf", fh, "application/dxf")},
            data={
                "facility_id": "fac_api",
                "building_id": "bld_main",
                "floor_id": "flr_00",
                "floor_index": "0",
                "floor_label": "G",
                "source_id": "src_api",
            },
        )
    assert res.status_code == 200
    payload = res.json()
    assert payload["adapter_id"] == "parser-ezdxf"
    assert len(payload["floor_draft"]["spaces"]) == 2
    assert len(payload["nav_graph_draft"]["nodes"]) == 2

    # Proprietary .dwg rejected with 422
    res_dwg = client.post(
        "/api/v1/process-floorplan",
        files={"file": ("legacy.dwg", b"AC1027", "application/octet-stream")},
    )
    assert res_dwg.status_code == 422
