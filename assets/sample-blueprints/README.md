# CarePath Sample Blueprints (Engine-Friendly)

Upload any of these files in **Floors & Upload** (`http://127.0.0.1:5173`) with the Python worker running on port `8000`:

| File | Format | Parser Adapter | Scale Verification | Best Use |
| --- | --- | --- | --- | --- |
| `kgh_vizag_floor_g.dxf` | DXF (R2010, meters) | `parser-ezdxf` | **Verified** (`$INSUNITS = 6`) | Ground floor walls, rooms, labels |
| `kgh_vizag_floor_1.dxf` | DXF (R2010, meters) | `parser-ezdxf` | **Verified** (`$INSUNITS = 6`) | Level 1 aligned vertical core |
| `kgh_vizag_floor_g.svg` | Safe Vector SVG | `parser-svgelements` | Uncalibrated (preview) | Fast vector SVG upload test |
| `kgh_vizag_floor_g.png` | High-contrast PNG | `geom-opencv` | Uncalibrated (preview) | Raster HoughLinesP extraction test |
| `kgh_vizag_floor_g.jpg` | High-contrast JPEG | `geom-opencv` | Uncalibrated (preview) | JPEG upload & magic-byte test |

Regenerate anytime with:
```powershell
python assets/sample-blueprints/generate.py
```
