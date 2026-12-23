"""Generate organized CAD DXF (R2010, meters) files for GVP Prof B. Sarwasware Rao Block.

Outputs in this folder:
- gvp_bsr_floor_g_600.dxf  (Ground Floor — 600-series, from live model geometry)
- gvp_bsr_floor_1_700.dxf  (First Floor  — 700-series, from live model geometry)
- gvp_bsr_floor_2_800.dxf  (Second Floor — 800-series, from live model geometry)
- gvp_bsr_floor_3_template.dxf  (Third Floor shell template ONLY — no 3rd-floor photo uploaded yet)

Layers follow CarePath DXF ingestion conventions:
- A-WALL   : exterior & interior walls (closed/open LWPolyline)
- A-AREA   : room, corridor & courtyard space polygons
- A-DOOR   : explicit doorway center markers
- A-STAIR  : vertically aligned staircase footprints
- LABELS   : room codes & names
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

import ezdxf

OUT_DIR = Path(__file__).resolve().parent
REPO_ROOT = OUT_DIR.parents[2]


def export_live_floors_json() -> dict:
    """Pull canonical floor geometry directly from apps/portal/src/lib/collegeBuilding.ts."""
    script = (
        "import { createCollegeBuildingProject } from './apps/portal/src/lib/collegeBuilding.ts';"
        "const p = createCollegeBuildingProject('tnt_export', 'DXF Export');"
        "process.stdout.write(JSON.stringify(p.draft.buildings[0]));"
    )
    proc = subprocess.run(
        ["node", "--experimental-strip-types", "-e", script],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(proc.stdout)


def setup_doc() -> ezdxf.document.Drawing:
    doc = ezdxf.new("R2010")
    doc.header["$INSUNITS"] = 6  # meters
    doc.layers.add("A-WALL", color=7)
    doc.layers.add("A-AREA", color=4)
    doc.layers.add("A-DOOR", color=30)
    doc.layers.add("A-STAIR", color=2)
    doc.layers.add("LABELS", color=5)
    return doc


def write_floor_dxf(floor: dict, out_path: Path, title_note: str | None = None) -> None:
    doc = setup_doc()
    msp = doc.modelspace()

    for wall in floor.get("walls", []):
        pts = [tuple(p) for p in wall.get("centerline", [])]
        if len(pts) >= 2:
            closed = len(pts) >= 4 and pts[0] == pts[-1]
            poly_pts = pts[:-1] if closed else pts
            msp.add_lwpolyline(poly_pts, close=closed, dxfattribs={"layer": "A-WALL"})

    for sp in floor.get("spaces", []):
        outer = sp.get("polygon", [[]])[0]
        if len(outer) >= 4:
            closed = outer[0] == outer[-1]
            poly_pts = [tuple(p) for p in (outer[:-1] if closed else outer)]
            layer = "A-STAIR" if sp.get("type") == "stairwell" else "A-AREA"
            msp.add_lwpolyline(poly_pts, close=closed, dxfattribs={"layer": layer})
        lp = sp.get("label_point")
        label = sp.get("room_code") or sp.get("name") or ""
        if lp and label:
            msp.add_text(
                str(label),
                dxfattribs={"layer": "LABELS", "height": 0.55},
            ).set_placement((lp[0], lp[1]))

    for opn in floor.get("openings", []):
        cx, cy = opn["center"]
        w = float(opn.get("width_m", 1.0))
        msp.add_circle((cx, cy), radius=max(0.25, w * 0.35), dxfattribs={"layer": "A-DOOR"})

    if title_note:
        b = floor.get("bounds_m", {"min_x": 0, "min_y": 0})
        msp.add_text(
            title_note,
            dxfattribs={"layer": "LABELS", "height": 0.8},
        ).set_placement((b["min_x"], b["min_y"] - 1.5))

    doc.saveas(out_path)


def write_floor3_template(floor2: dict, out_path: Path) -> None:
    """Create a blank Floor 3 DXF shell reusing Floor 2's exterior wall + vertical stair cores."""
    shell_floor = {
        "bounds_m": floor2["bounds_m"],
        "walls": [w for w in floor2.get("walls", []) if w.get("is_exterior")],
        "spaces": [sp for sp in floor2.get("spaces", []) if sp.get("type") in ("stairwell", "outdoor")],
        "openings": [],
    }
    write_floor_dxf(
        shell_floor,
        out_path,
        title_note="FLOOR 3 TEMPLATE ONLY — No 3rd-floor signboard uploaded yet",
    )


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    building = export_live_floors_json()
    floors_by_label = {f["floor_label"]: f for f in building["floors"]}

    mapping = [
        ("G", "gvp_bsr_floor_g_600.dxf", "GVP BSR Block — Floor G (600-series)"),
        ("1", "gvp_bsr_floor_1_700.dxf", "GVP BSR Block — Floor 1 (700-series)"),
        ("2", "gvp_bsr_floor_2_800.dxf", "GVP BSR Block — Floor 2 (800-series)"),
    ]
    for label, fname, note in mapping:
        flr = floors_by_label[label]
        out = OUT_DIR / fname
        write_floor_dxf(flr, out, title_note=note)
        print(f"Wrote {out.name} ({len(flr['spaces'])} spaces, {len(flr['walls'])} walls, {len(flr['openings'])} openings)")

    tpl_out = OUT_DIR / "gvp_bsr_floor_3_template.dxf"
    write_floor3_template(floors_by_label["2"], tpl_out)
    print(f"Wrote {tpl_out.name} (exterior shell + vertical stair/courtyard alignment template)")


if __name__ == "__main__":
    main()
