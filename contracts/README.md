# Shared Contracts (v1.0.0)

Single source of truth for both the **Main Hospital Digitization Platform** and the **Mobile Positioning Team** (PDR, sensor fusion, QR anchor relocalization).

## Coordinate Frame Rules
- **Authoritative 2D Frame (Local Metric Space per building):**
  - Units: meters (`m`), rounded to `0.001 m` (1 mm) on publish.
  - Right-handed 2D plane: `+X` = Facility East, `+Y` = Facility North, `elevation_m` = height above ground datum (`0.0`).
  - `heading_deg`: `[0, 360)` **clockwise from Facility North (`+Y`)** (`0°`=+Y, `90°`=+X, `180°`=-Y, `270°`=-X).
  - `Opening.angle_deg`: wall tangent bearing in Facility degrees CW from `+Y` (`90°` = East-West wall).
- **Three.js Mapping (Right-Handed Y-Up):**
  - `three.x = facility.x`
  - `three.y = floor.elevation_m`
  - `three.z = -facility.y`
- **Source-to-Facility Affine Transform (`T · R · S · p`, CCW positive about source origin):**
  - `x_fac = cos(θ) * (scale_x * x_src) - sin(θ) * (scale_y * y_src) + translate_x`
  - `y_fac = sin(θ) * (scale_x * x_src) + cos(θ) * (scale_y * y_src) + translate_y`
  - where `θ = rotation_deg * π / 180`. Scaling is applied **before** rotation to avoid shear when `scale_x != scale_y`.
- **True North & Compass Alignment (for Mobile PDR):**
  - `true_north_offset_deg` = **True bearing of Facility `+Y`** (degrees clockwise from Geographic True North to Facility `+Y`).
  - `magnetic_declination_deg` = East-positive angle (`true_heading_deg = (magnetic_heading_deg + magnetic_declination_deg + 360) % 360`).
  - `facility_heading_deg = (true_compass_heading_deg - building.true_north_offset_deg + 360) % 360`.
  - When `building.north_offset_verified` is `false`, clients must treat compass-to-facility alignment as uncalibrated and set `heading_reference: "relative"` or rely on QR anchor resets.
- **QR Anchor Heading Reset:**
  - `facing_heading_deg` is the direction the mounted QR sticker **faces outward** (wall normal, CW from Facility `+Y`).
  - A visitor standing in front of the sticker looking at it faces: `visitor_heading_deg = (facing_heading_deg + 180) % 360`.
  - `qr_payload.ver` records the **minting** version at print time, not a hard equality check. Anchor IDs (`id` / `qra`) are immutable across versions; resolve `qra` against the active bundle first.
- **Clock Domain:** `PositionEstimate.timestamp_ms` is **Unix epoch UTC milliseconds**.
- **Edge Distance:** For `walk` edges, `distance_m` equals 2D Euclidean distance (rounded to `0.001 m`). For `elevator`, `distance_m` equals `|Δelevation_m|`. For `stairs`/`ramp`, `distance_m` is true walking path length (`>=` 3D Euclidean distance).
- **Identifiers:** Always key routing, anchors, and positioning by opaque `floor_id` / `building_id` / `nav_node_id`, never by display labels (`floor_label`).

## Versioning Policy & Draft/Published Separation
- Breaking changes bump `MAJOR`. Backward-compatible additions bump `MINOR`. Clarifications bump `PATCH`.
- No sub-agent or downstream module may redefine or fork these schemas.
- Draft mutations never alter published bundles. A bundle may only be marked `published` when `nav_graph.validation.is_valid === true`, `blocking_errors === 0`, `verification_issues` contains zero `blocking` entries, all anchors/connectors/transforms are verified, and `manifest.json` carries exact 64-hex `sha256` checksums and byte sizes.
