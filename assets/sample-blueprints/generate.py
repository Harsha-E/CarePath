"""Generate clean, engine-friendly hospital floor-plan blueprints for CarePath.

Outputs (all in this folder):
- kgh_vizag_floor_g.dxf  (meters, $INSUNITS=6 -> calibration_verified=True)
- kgh_vizag_floor_1.dxf  (meters, $INSUNITS=6 -> calibration_verified=True)
- kgh_vizag_floor_g.svg  (safe vector SVG, no scripts/DOCTYPE)
- kgh_vizag_floor_g.png  (high-contrast raster PNG optimized for OpenCV HoughLinesP)
- kgh_vizag_floor_g.jpg  (high-contrast JPEG optimized for OpenCV HoughLinesP)
"""

from __future__ import annotations

from pathlib import Path

import ezdxf
from PIL import Image, ImageDraw

OUT_DIR = Path(__file__).resolve().parent

# Authoritative 24m x 14m Ground Floor layout (meters, +Y North)
FLOOR_G_EXTERIOR = [(0, 0), (24, 0), (24, 14), (0, 14)]
FLOOR_G_INTERIOR_LINES = [
    # Main horizontal corridor walls (y=5 and y=8)
    ((0, 5), (24, 5)),
    ((0, 8), (24, 8)),
    # Vertical room partitions - South wing (y=0..5)
    ((8, 0), (8, 5)),
    ((16, 0), (16, 5)),
    # Vertical room partitions - North wing (y=8..14)
    ((8, 8), (8, 14)),
    ((16, 8), (16, 14)),
    ((20, 8), (20, 14)),
]
FLOOR_G_LABELS = [
    ("Main Lobby", 4.0, 2.5),
    ("OPD Registration", 12.0, 2.5),
    ("Emergency Triage", 20.0, 2.5),
    ("Ground Corridor", 12.0, 6.5),
    ("Pharmacy", 4.0, 11.0),
    ("Consultation Rooms", 12.0, 11.0),
    ("Elevator Bank A", 18.0, 11.0),
    ("Stairwell A", 22.0, 11.0),
]

# Matching Level 1 layout (24m x 14m, aligned vertical core at x=16..24, y=8..14)
FLOOR_1_INTERIOR_LINES = [
    ((0, 5), (24, 5)),
    ((0, 8), (24, 8)),
    ((10, 0), (10, 5)),
    ((16, 0), (16, 5)),
    ((8, 8), (8, 14)),
    ((16, 8), (16, 14)),
    ((20, 8), (20, 14)),
]
FLOOR_1_LABELS = [
    ("Radiology & CT", 5.0, 2.5),
    ("MRI Suite", 13.0, 2.5),
    ("Nurse Station", 20.0, 2.5),
    ("Level 1 Corridor", 12.0, 6.5),
    ("Diagnostic Lab", 4.0, 11.0),
    ("ICU Ward", 12.0, 11.0),
    ("Elevator Bank A", 18.0, 11.0),
    ("Stairwell A", 22.0, 11.0),
]


def write_dxf(path: Path, interior_lines: list, labels: list) -> None:
    doc = ezdxf.new("R2010")
    doc.header["$INSUNITS"] = 6  # meters -> verified metric scale
    doc.layers.add("WALLS", color=7)
    doc.layers.add("PARTITIONS", color=3)
    doc.layers.add("LABELS", color=5)
    msp = doc.modelspace()

    msp.add_lwpolyline(FLOOR_G_EXTERIOR, close=True, dxfattribs={"layer": "WALLS"})
    for p1, p2 in interior_lines:
        msp.add_line(p1, p2, dxfattribs={"layer": "PARTITIONS"})
    for text, x, y in labels:
        msp.add_text(text, dxfattribs={"layer": "LABELS", "height": 0.6}).set_placement((x, y))

    doc.saveas(str(path))


def write_svg(path: Path) -> None:
    # Canvas: 24m x 14m mapped at 40px/m with 40px margin => 1040 x 640
    scale = 40
    margin = 40
    h = 14 * scale + margin * 2

    def tx(x: float) -> float:
        return margin + x * scale

    def ty(y: float) -> float:
        return h - margin - y * scale

    lines = [
        '<svg xmlns="http://www.w3.org/2000/svg" width="1040" height="640" viewBox="0 0 1040 640">',
        f'  <rect id="EXTERIOR" x="{tx(0)}" y="{ty(14)}" width="{24*scale}" height="{14*scale}" fill="#ffffff" stroke="#1e293b" stroke-width="8" />',
    ]
    for idx, ((x1, y1), (x2, y2)) in enumerate(FLOOR_G_INTERIOR_LINES):
        lines.append(
            f'  <line id="WALL_{idx}" x1="{tx(x1)}" y1="{ty(y1)}" x2="{tx(x2)}" y2="{ty(y2)}" stroke="#334155" stroke-width="5" />'
        )
    for idx, (text, x, y) in enumerate(FLOOR_G_LABELS):
        lines.append(
            f'  <text id="LABEL_{idx}" x="{tx(x)}" y="{ty(y)}" font-family="sans-serif" font-size="16" font-weight="600" text-anchor="middle" fill="#0f172a">{text}</text>'
        )
    lines.append("</svg>")
    path.write_text("\n".join(lines), encoding="utf-8")


def write_raster(png_path: Path, jpg_path: Path) -> None:
    # High-contrast clean architectural drawing: 1600 x 1000 px
    scale = 60
    mx, my = 80, 80
    w, h = 24 * scale + mx * 2, 14 * scale + my * 2
    img = Image.new("RGB", (w, h), (255, 255, 255))
    draw = ImageDraw.Draw(img)

    def tx(x: float) -> int:
        return int(mx + x * scale)

    def ty(y: float) -> int:
        return int(h - my - y * scale)

    # Thick crisp exterior walls
    draw.rectangle([tx(0), ty(14), tx(24), ty(0)], outline=(15, 23, 42), width=12)
    # Interior walls
    for (x1, y1), (x2, y2) in FLOOR_G_INTERIOR_LINES:
        draw.line([(tx(x1), ty(y1)), (tx(x2), ty(y2))], fill=(30, 41, 59), width=8)

    img.save(str(png_path), format="PNG")
    img.save(str(jpg_path), format="JPEG", quality=95)


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    write_dxf(OUT_DIR / "kgh_vizag_floor_g.dxf", FLOOR_G_INTERIOR_LINES, FLOOR_G_LABELS)
    write_dxf(OUT_DIR / "kgh_vizag_floor_1.dxf", FLOOR_1_INTERIOR_LINES, FLOOR_1_LABELS)
    write_svg(OUT_DIR / "kgh_vizag_floor_g.svg")
    write_raster(OUT_DIR / "kgh_vizag_floor_g.png", OUT_DIR / "kgh_vizag_floor_g.jpg")
    for p in sorted(OUT_DIR.iterdir()):
        if p.suffix.lower() in {".dxf", ".svg", ".png", ".jpg"}:
            print(f"Generated {p.name} ({p.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
