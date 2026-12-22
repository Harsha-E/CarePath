"""End-to-end & adversarial security/geometry/navigation tests for the Python worker."""

from __future__ import annotations

from pathlib import Path

import cv2
import ezdxf
import numpy as np
import pytest
from fastapi.testclient import TestClient

from contracts.python.models import AccessibilityAttrs, Opening, Provenance
from worker.adapters.base import LicenseComplianceError, enforce_commercial_license
from worker.pipeline.geometry import RawParseBundle, RawSegment, normalize_and_polygonize
from worker.pipeline.nav_graph import build_nav_graph
from worker.pipeline.orchestrator import process_floorplan_file
from worker.pipeline.svg_safety import validate_svg_safety, verify_magic_bytes
import worker.server as worker_server


def _make_dxf(path: Path) -> None:
    doc = ezdxf.new("R2010")
    doc.header["$INSUNITS"] = 6  # meters
    msp = doc.modelspace()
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


def test_dxf_door_arc_extraction_stays_unverified(tmp_path: Path) -> None:
    dxf_path = tmp_path / "with_door.dxf"
    doc = ezdxf.new("R2010")
    doc.header["$INSUNITS"] = 6
    msp = doc.modelspace()
    msp.add_lwpolyline([(0, 0), (20, 0), (20, 10), (0, 10)], close=True, dxfattribs={"layer": "A-WALL"})
    msp.add_line((10, 0), (10, 10), dxfattribs={"layer": "A-WALL"})
    msp.add_text("Lobby", dxfattribs={"insert": (5, 5), "layer": "A-TEXT"})
    msp.add_text("Lab", dxfattribs={"insert": (15, 5), "layer": "A-TEXT"})
    # Standard 90-degree architectural door swing arc (1.0 m radius) on the dividing wall.
    msp.add_arc(center=(10, 5), radius=1.0, start_angle=0, end_angle=90, dxfattribs={"layer": "A-DOOR"})
    doc.saveas(str(dxf_path))

    out = process_floorplan_file(
        dxf_path,
        filename="with_door.dxf",
        facility_id="fac_test",
        building_id="bld_main",
        floor_id="flr_00",
        floor_index=0,
        floor_label="G",
        source_id="src_door",
    )
    assert len(out.floor.openings) == 1
    opn = out.floor.openings[0]
    assert opn.provenance.status == "unverified"
    assert opn.accessibility.verified is False
    assert abs(opn.width_m - 1.0) < 0.05
    assert any(i.code == "UNVERIFIED_DOOR" for i in out.verification_issues)


def test_license_gate_blocks_non_compliant_components() -> None:
    for blocked_id in ("seg-cubicasa5k", "vec-potrace", "seg-deepfloorplan", "det-yolov8-ultralytics"):
        with pytest.raises(LicenseComplianceError):
            enforce_commercial_license(blocked_id)


def test_dxf_pipeline_no_false_doorway_edges(tmp_path: Path) -> None:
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
    # Shared wall is NOT proof of a doorway: ZERO fabricated edges, 2 disconnected components, UNVERIFIED_DOOR warning!
    assert out.floor.openings == []
    assert out.nav_graph.edges == []
    assert out.nav_graph.validation.connected_components == 2
    assert out.nav_graph.validation.is_valid is False
    assert any(i.code == "UNVERIFIED_DOOR" for i in out.verification_issues)
    assert all(not s.accessibility.verified for s in out.floor.spaces)

    # Adding an explicit verified doorway connects both spaces with independent accessibility flags.
    sp_a, sp_b = out.floor.spaces[0].id, out.floor.spaces[1].id
    out.floor.openings.append(
        Opening(
            id="opn_verified_1",
            wall_id=None,
            kind="door",
            center=(10.0, 5.0),
            width_m=1.1,
            angle_deg=0.0,
            connects_space_ids=(sp_a, sp_b),
            is_automatic=False,
            is_locked=False,
            staff_only=False,
            accessibility=AccessibilityAttrs(
                wheelchair_accessible=True,
                stretcher_accessible=False,  # independent from wheelchair!
                verified=True,
            ),
            provenance=Provenance(source="manual", confidence=1.0, status="verified"),
        )
    )
    graph, _ = build_nav_graph("fac_test", "ver_1", "bld_main", out.floor, [])
    assert len(graph.edges) == 1
    assert graph.edges[0].accessibility.wheelchair_accessible is True
    assert graph.edges[0].accessibility.stretcher_accessible is False
    assert graph.validation.connected_components == 1


def test_geometry_dedup_nonfinite_and_no_silent_drop() -> None:
    bundle = RawParseBundle(
        source_id="src_geo",
        source_kind="dxf",
        adapter_id="parser-ezdxf",
        source_units="m",
        scale_to_m=1.0,
        calibration_verified=True,
        segments=[
            RawSegment(0, 0, 10, 0),
            RawSegment(0, 0, 10, 0),  # duplicate
            RawSegment(10, 0, 10, 10),
            RawSegment(10, 10, 0, 10),
            RawSegment(0, 10, 0, 0),
            RawSegment(float("nan"), 0, 5, 5),  # non-finite
            RawSegment(0, 0, 0.01, 0.01),  # degenerate short
        ],
    )
    floor, _issues, warnings = normalize_and_polygonize(
        bundle, floor_id="flr_00", floor_index=0, floor_label="G"
    )
    assert len(floor.walls) == 4
    assert len(floor.spaces) == 1
    assert any("non-finite" in w for w in warnings)
    assert any("degenerate" in w for w in warnings)
    assert any("Deduplicated" in w for w in warnings)


def test_svg_security_rejects_malicious_payloads() -> None:
    payloads = [
        b'<!DOCTYPE svg SYSTEM "http://evil/x.dtd"><svg/>',
        b'<!ENTITY lol "lol"><svg/>',
        b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
        b'<svg xmlns="http://www.w3.org/2000/svg"><foreignObject/></svg>',
        b'<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>',
        b'<svg xmlns="http://www.w3.org/2000/svg"><image href="http://evil/ssrf.png"/></svg>',
    ]
    for bad in payloads:
        with pytest.raises(ValueError):
            validate_svg_safety(bad)


def test_magic_bytes_reject_spoofed_extensions() -> None:
    with pytest.raises(ValueError, match="%PDF-"):
        verify_magic_bytes("fake.pdf", b"not a pdf")
    with pytest.raises(ValueError, match="PNG"):
        verify_magic_bytes("fake.png", b"not a png")
    with pytest.raises(ValueError, match="JPEG"):
        verify_magic_bytes("fake.jpg", b"not a jpg")
    with pytest.raises(ValueError, match=r"\.dwg"):
        verify_magic_bytes("legacy.dwg", b"AC1027")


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


def test_fastapi_auth_and_security_headers(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(worker_server, "WORKER_API_KEY", "test-secret-key")
    monkeypatch.setattr(worker_server, "WORKER_ENV", "production")
    client = TestClient(worker_server.app)

    res_health = client.get("/api/v1/health")
    assert res_health.status_code == 200
    assert "X-Request-Id" in res_health.headers

    dxf_path = tmp_path / "api_test.dxf"
    _make_dxf(dxf_path)

    # Unauthenticated request rejected
    with dxf_path.open("rb") as fh:
        res_unauth = client.post(
            "/api/v1/process-floorplan",
            files={"file": ("api_test.dxf", fh, "application/dxf")},
        )
    assert res_unauth.status_code == 401

    # Valid Bearer token succeeds
    with dxf_path.open("rb") as fh:
        res_ok = client.post(
            "/api/v1/process-floorplan",
            headers={"Authorization": "Bearer test-secret-key"},
            files={"file": ("api_test.dxf", fh, "application/dxf")},
        )
    assert res_ok.status_code == 200
    assert len(res_ok.json()["floor_draft"]["spaces"]) == 2

    # Spoofed PDF rejected with 422
    res_spoof = client.post(
        "/api/v1/process-floorplan",
        headers={"Authorization": "Bearer test-secret-key"},
        files={"file": ("spoof.pdf", b"not-a-pdf", "application/pdf")},
    )
    assert res_spoof.status_code == 422
