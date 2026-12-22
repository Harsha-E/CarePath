# Non-Blocking Contract Proposals for Team Review

Status: **Draft — do not modify `contracts/` until reviewed and approved by the team.**

Both items below were surfaced during Phase 0 contract inspection. The mobile positioning module currently works safely around both without altering any shared contract file.

---

## Proposal 1: Align `VerticalConnector.stops[].floor_id` Nullability

### Observation
- In `contracts/v1/facility.schema.json` (lines 301–306), `VerticalConnector.stops[].floor_id` permits `null`:
  ```json
  "floor_id": {
    "oneOf": [
      { "type": "null" },
      { "$ref": "common.schema.json#/$defs/OpaqueId" }
    ]
  }
  ```
- In `contracts/ts/index.ts` (line 166), the TypeScript interface declares `floor_id` as non-null:
  ```ts
  export interface VerticalConnectorStop {
    floor_id: string;
    space_id: string;
    nav_node_id: string;
  }
  ```
- `contracts/ts/validate.ts` (line 279) also assumes `stop.floor_id` is a valid non-null key in `floorById`.

### Suggested Fix
Confirm whether a vertical connector stop can ever legitimately lack a `floor_id`:
- If **no** (recommended): tighten `facility.schema.json` to `{ "$ref": "common.schema.json#/$defs/OpaqueId" }` (PATCH or MINOR depending on whether any draft bundles emit `null`).
- If **yes**: update `VerticalConnectorStop.floor_id` to `string | null` in `contracts/ts/index.ts` and guard `validate.ts`.

### Current Mobile Positioning Workaround
Defensively check for non-null `stop.floor_id` before indexing floors.

---

## Proposal 2: Explicit `disabled` / `revoked` Status on `QrAnchor`

### Observation
- `contracts/v1/qr_anchors.schema.json` (v1.0.0) currently exposes `verified: boolean` and `last_verified_at: string | null`, with no dedicated `enabled` / `disabled` / `revoked` field.
- Real hospitals periodically move walls, renovate corridors, or remove/damage printed QR stickers while keeping historical `qra` IDs immutable (per `contracts/README.md`).

### Open Question for Platform Team
Should `QrAnchor` gain an optional backward-compatible field (MINOR bump `1.1.0`), for example:
```json
"status": {
  "type": "string",
  "enum": ["active", "disabled", "revoked"],
  "default": "active"
}
```
or is removing/unverifying the anchor (`verified: false`) in a newly published bundle sufficient?

### Current Mobile Positioning Workaround
Phase 5 `QRAnchorResolver` will reject any anchor where `verified !== true` or where `qra` is absent from the active bundle. No extra fields are assumed.
