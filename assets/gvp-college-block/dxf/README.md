# GVP Prof B. Sarwasware Rao Block — Organized DXF Assets

Generated deterministically from `apps/portal/src/lib/collegeBuilding.ts` via `generate_gvp_dxf.py` (AutoCAD **R2010**, metric meters `$INSUNITS = 6`).

## Files

| File | Floor | Status |
|---|---|---|
| `gvp_bsr_floor_g_600.dxf` | Ground Floor (`600`-series) | Live geometry (rooms, walls, corridors, doors, stairs) |
| `gvp_bsr_floor_1_700.dxf` | First Floor (`700`-series) | Live geometry (rooms, walls, corridors, doors, stairs) |
| `gvp_bsr_floor_2_800.dxf` | Second Floor (`800`-series) | Live geometry — re-import anytime to regenerate Floor 2 |
| `gvp_bsr_floor_3_template.dxf` | Third Floor (template only) | **No 3rd-floor map uploaded yet** — exterior shell + aligned stair/courtyard cores only |

## CAD Layers

- `A-WALL` — exterior & interior wall polylines
- `A-AREA` — room, corridor, and courtyard polygons
- `A-STAIR` — vertically aligned staircase footprints
- `A-DOOR` — doorway center markers (scaled to `width_m`)
- `LABELS` — room codes & floor notes

## Regenerate

```powershell
python assets/gvp-college-block/dxf/generate_gvp_dxf.py
```
