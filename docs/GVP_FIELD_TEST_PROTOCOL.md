# GVP Prof B. Sarwasware Rao Block — Physical Field-Test Protocol

> **Status:** Not yet executed on physical hardware. Do **not** mark GVP geometry, scale, north offset, rooms, openings, or QR anchors as `PHYSICALLY-VERIFIED` until real measurements are recorded below.

## 1. Equipment & Pre-Test Checklist
- At least 1 ARCore-supported Android phone (note model & Android version) + 1 non-ARCore browser fallback phone.
- Laser distance measure or 30 m tape measure.
- Printed QR anchor stickers mounted at measured positions (`GVP-G-ENT`, `GVP-1-STW`, `GVP-2-STE`).
- Stopwatch / timestamped checkpoint log sheet.

## 2. Ground-Truth Calibration Measurements
| Item | Measured Value | Method | Date | Verified By |
|---|---|---|---|---|
| Main Entrance GPS (`origin_lat`, `origin_lng`) | *pending* | Outdoor RTK/phone avg (3 min) | | |
| Floor G corridor width (m) | *pending* | Tape measure | | |
| Floor-to-floor height G→1 / 1→2 (m) | *pending* | Stair riser count × height | | |
| True north offset (° CW from +Y) | *pending* | Physical compass / surveyed bearing | | |
| Doorway clear widths (`601`, `602`, `716`, `801`, `805`) | *pending* | Tape measure | | |

## 3. Repeatable Walking Test Matrix
Run each route **3 times** under each condition and record `(start_time, end_time, predicted_xy, ground_truth_xy, floor_predicted, floor_actual)`:

| ID | Route | Carry Mode | Lighting / Crowd |
|---|---|---|---|
| T1 | `Main Entrance → 602` (straight + turn) | Hand-held | Normal, quiet |
| T2 | `601 → 602` (adjacent rooms) | Hand-held | Normal, quiet |
| T3 | `Main Entrance → 716` (stairs G→1 + turn) | Hand-held | Normal, quiet |
| T4 | `801 → 602` (stairs 2→1→G) | Pocket | Normal, quiet |
| T5 | `601 → 608` (full corridor run) | Hand-held | Crowded corridor |
| T6 | Any corridor segment | Hand-held | Low light / camera covered |
| T7 | Scan `GVP-G-ENT` after walking 20 m | Hand-held | QR relocalization check |

## 4. Required Metrics (Compute Separately per Condition)
- **Horizontal position error:** median (`p50`), 90th percentile (`p90`), and `max` (meters)
- **Floor classification accuracy:** `%` correct floors + false floor-flip count
- **QR relocalization recovery error:** error immediately before vs after scan
- **Camera tracking loss recovery time:** seconds from loss to re-lock
- **False arrival / route deviation rate:** count per 10 runs

> Synthetic replay results from `apps/portal/src/lib/positioning/benchmark.ts` must **never** be entered into this table.
