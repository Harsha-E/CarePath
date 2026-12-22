# CarePath Mobile Positioning — Phase 7 Real-Device Validation Log

> **Acceptance principle:** Software correctness (automated tests), device compatibility (sensors & camera on physical phones), and real-world positioning accuracy (measured physical error) are tracked **separately**. Passing one does not prove the others.

Status: **Template ready — awaiting physical-device runs (no real-device accuracy claimed yet).**

---

## 1. Environment & HTTPS Setup

- **Commit tested:** `____________________` (baseline Phase 6 commit: `21219ba`)
- **Branch:** `feat/mobile-positioning`
- **Dev server command:** `npm run dev -- --host 0.0.0.0` (note: `vite.config.ts` already sets `host: true` with `@vitejs/plugin-basic-ssl`)
- **HTTPS URL used:** `https://____________________:5173`
- **Certificate type:** `[ ] Basic SSL dev cert (accepted on device)` / `[ ] Local trusted cert (e.g. mkcert)` / `[ ] HTTPS tunnel` *(do not disable browser security)*
- **Physical test site:** `____________________` (e.g., corridor width, floor material, nearby elevators/metal doors)

### Test Devices

| Field | Device A (Android Chrome) | Device B (iOS Safari) |
|---|---|---|
| Make / Model | | |
| OS Version | | |
| Browser Version | | |
| Screen Orientation Lock | `[ ] Unlocked` `[ ] Portrait` | `[ ] Unlocked` `[ ] Portrait` |
| Location Services (iOS compass ref) | N/A | `[ ] On` `[ ] Off` |
| Low Power / Battery Saver | `[ ] Off` `[ ] On` | `[ ] Off` `[ ] On` |

---

## 2. Test Log (Run in Order: T1 → T8)

### T1 — Permissions & Capabilities

| Device | HTTPS Secure? | Motion Perm | Orientation Perm | Camera Perm | `absoluteOrientationEventSupported` | `Magnetometer` API | `BarcodeDetector` / `jsqr` | Motion Hz | Orient Hz | Mag Hz | Invalid Samples (30 s) | Notes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Android Chrome | | | | | | | | | | | | |
| iOS Safari | | | | | | | | | | | | |

---

### T2 — Heading & Axis Calibration

Record **all three raw gyro axes** (`X=beta`, `Y=gamma`, `Z=alpha`), device orientation, screen orientation angle, `deviceHeadingDeg`, and `walkingHeadingDeg` separately for each phone hold. Expected CarePath convention: **+90° CW on right turn, −90° CW on left turn.**

| Device | Hold | Turn | Raw Gyro X / Y / Z (rad/s or °/s) | Screen Angle (°) | `deviceHeadingDeg` Start → End | `walkingHeadingDeg` Start → End | Actual ΔCW (°) | Sign Correct? | Notes |
|---|---|---|---|---|---|---|---|---|---|
| Android | Flat (0°) | Right 90° | | | | | | `[ ] Y [ ] N` | |
| Android | Flat (0°) | Left 90° | | | | | | `[ ] Y [ ] N` | |
| Android | Tilted (45°) | Right 90° | | | | | | `[ ] Y [ ] N` | |
| Android | Tilted (45°) | Left 90° | | | | | | `[ ] Y [ ] N` | |
| Android | Upright (90°) | Right 90° | | | | | | `[ ] Y [ ] N` | |
| Android | Upright (90°) | Left 90° | | | | | | `[ ] Y [ ] N` | |
| Android | Rotate 0°→90° | Screen only | | `0 → 90` | | | `0` (walk held) | `[ ] Y [ ] N` | |
| iOS | Flat (0°) | Right 90° | | | | | | `[ ] Y [ ] N` | |
| iOS | Flat (0°) | Left 90° | | | | | | `[ ] Y [ ] N` | |
| iOS | Tilted (45°) | Right 90° | | | | | | `[ ] Y [ ] N` | |
| iOS | Tilted (45°) | Left 90° | | | | | | `[ ] Y [ ] N` | |
| iOS | Upright (90°) | Right 90° | | | | | | `[ ] Y [ ] N` | |
| iOS | Upright (90°) | Left 90° | | | | | | `[ ] Y [ ] N` | |
| iOS | Rotate 0°→90° | Screen only | | `0 → 90` | | | `0` (walk held) | `[ ] Y [ ] N` | |

---

### T3 — Step Detection

| Device | Scenario | Ground Truth Steps | Detected Steps | Error (%) | Rejected False | Rejected Dup | Walking State Observed | Notes |
|---|---|---|---|---|---|---|---|---|
| Android | Normal walk (20 steps) | 20 | | | | | | |
| Android | Slow walk (20 steps) | 20 | | | | | | |
| Android | Fast walk (20 steps) | 20 | | | | | | |
| Android | Stationary (15 s) | 0 | | N/A | | | | |
| Android | Pocket tap / gentle shake | 0 | | N/A | | | | |
| iOS | Normal walk (20 steps) | 20 | | | | | | |
| iOS | Slow walk (20 steps) | 20 | | | | | | |
| iOS | Fast walk (20 steps) | 20 | | | | | | |
| iOS | Stationary (15 s) | 0 | | N/A | | | | |
| iOS | Pocket tap / gentle shake | 0 | | N/A | | | | |

---

### T4 — Stride Calibration (Weinberg `K`)

| Device | Tester Height (m) | Distance (m) | Pre-Cal Est (m) | Pre-Cal Err (%) | Initial `K` | Calibrated `K` | Post-Cal Est (m) | Post-Cal Err (%) | Notes |
|---|---|---|---|---|---|---|---|---|---|
| Android | User 1: | 10 m (cal) | | | | | | | |
| Android | User 1: | 20 m (check) | | | | | | | |
| Android | User 2: | 20 m (check) | | | | | | | |
| iOS | User 1: | 10 m (cal) | | | | | | | |
| iOS | User 1: | 20 m (check) | | | | | | | |
| iOS | User 2: | 20 m (check) | | | | | | | |

---

### T5 — Heading Drift & Magnetics

| Device | Scenario | Duration / Dist | Start Heading (°) | End Heading (°) | Drift (°/min) | `magneticHealth` | `magneticFieldCheck` | Accepted / Rejected Compass | Notes |
|---|---|---|---|---|---|---|---|---|---|
| Android | Stationary bias test | 60 s | | | | | | | |
| Android | Straight walk (open corridor) | 20 m | | | | | | | |
| Android | Past elevator / metal door | 20 m | | | | | | | |
| iOS | Stationary bias test | 60 s | | | | | | | |
| iOS | Straight walk (open corridor) | 20 m | | | | | | | |
| iOS | Past elevator / metal door | 20 m | | | | | | | |

---

### T6 — 2D PDR Trajectory & Positioning Accuracy

Record **endpoint error (m and % of distance)** AND **intermediate checkpoint errors** along the route (not endpoint alone).

| Device | Route | Actual Dist (m) | Intermediate Checkpoint Errors (m) | Endpoint Est (x, y) | Endpoint True (x, y) | Endpoint Error (m) | Error (% dist) | `accuracy_radius_m` | Error ≤ Radius? | Source (`pdr`/`pdr_fused`) |
|---|---|---|---|---|---|---|---|---|---|---|
| Android | Straight 10 m | 10 | @5 m: | | | | | | `[ ] Y [ ] N` | |
| Android | Straight 20 m | 20 | @5 m: / @10 m: / @15 m: | | | | | | `[ ] Y [ ] N` | |
| Android | Straight 30 m | 30 | @10 m: / @20 m: | | | | | | `[ ] Y [ ] N` | |
| Android | 90° L-turn | | @corner: | | | | | | `[ ] Y [ ] N` | |
| Android | Closed loop | | @c1: / @c2: / @c3: | | | | | | `[ ] Y [ ] N` | |
| iOS | Straight 10 m | 10 | @5 m: | | | | | | `[ ] Y [ ] N` | |
| iOS | Straight 20 m | 20 | @5 m: / @10 m: / @15 m: | | | | | | `[ ] Y [ ] N` | |
| iOS | Straight 30 m | 30 | @10 m: / @20 m: | | | | | | `[ ] Y [ ] N` | |
| iOS | 90° L-turn | | @corner: | | | | | | `[ ] Y [ ] N` | |
| iOS | Closed loop | | @c1: / @c2: / @c3: | | | | | | `[ ] Y [ ] N` | |

---

### T7 — QR Relocalization

*(Printed test stickers using `mock_fixture` payloads `qra_001`, `qra_002`, `qra_003` — clearly record distance and angle from sticker.)*

| Device | Anchor | Scan Dist / Angle | Engine | Decode Time (ms) | Residual (m) | Floor Change & Trail Reset? | Camera Indicator Off After Scan? | Notes |
|---|---|---|---|---|---|---|---|---|
| Android | `qra_001` | 0.5 m / 0° | | | | N/A | `[ ] Y [ ] N` | |
| Android | `qra_001` | 1.0 m / 0° | | | | N/A | `[ ] Y [ ] N` | |
| Android | `qra_001` | 1.5 m / 30° oblique | | | | N/A | `[ ] Y [ ] N` | |
| Android | `qra_002 → qra_003` | 1.0 m / 0° | | | | `[ ] Y [ ] N` | `[ ] Y [ ] N` | |
| iOS | `qra_001` | 0.5 m / 0° | | | | N/A | `[ ] Y [ ] N` | |
| iOS | `qra_001` | 1.0 m / 0° | | | | N/A | `[ ] Y [ ] N` | |
| iOS | `qra_001` | 1.5 m / 30° oblique | | | | N/A | `[ ] Y [ ] N` | |
| iOS | `qra_002 → qra_003` | 1.0 m / 0° | | | | `[ ] Y [ ] N` | `[ ] Y [ ] N` | |

---

### T8 — Interruptions & Battery *(Repeat at Least Twice Before Concluding)*

| Device | Run # | Duration | Foregrounded? | Screen Brightness | Temp Start → End | Battery Start → End (%) | Drain (%/10 min) | Screen Lock / Tab Switch Recovery | Interruptions Logged | Duplicate Camera Streams? |
|---|---|---|---|---|---|---|---|---|---|---|
| Android | 1 | 10 min | `[ ] Yes` | | | → | | | | `[ ] No [ ] Yes` |
| Android | 2 | 10 min | `[ ] Yes` | | | → | | | | `[ ] No [ ] Yes` |
| iOS | 1 | 10 min | `[ ] Yes` | | | → | | | | `[ ] No [ ] Yes` |
| iOS | 2 | 10 min | `[ ] Yes` | | | → | | | | `[ ] No [ ] Yes` |

---

## 3. Single-Parameter Tuning Log

> Change **one** parameter at a time, re-run the **exact same test**, and record before/after metrics.

| Date | Test # | Parameter Changed | Old Value | New Value | Reason / Failing Metric | Retest Result (Before → After) | Kept? |
|---|---|---|---|---|---|---|---|
| | | | | | | | `[ ] Y [ ] N` |
| | | | | | | | `[ ] Y [ ] N` |

---

## 4. Pre-Release Hygiene Checklist

- [ ] `npm audit` reviewed inside `mobile-positioning/` (no blind `--force`) — summary: `____________________`
- [ ] Root `npm ci && npm run contracts:validate` executed cleanly — status: `____________________`
- [ ] Teammate review of `mobile-positioning/docs/CONTRACT_PROPOSALS.md` (`VerticalConnector.stops[].floor_id` nullability, `QrAnchor` revocation/disabled flag, `QrAnchor.position` wall-vs-centerline semantics)

---

## 5. Separate Acceptance Sign-Off

| Dimension | Status | Evidence / Notes |
|---|---|---|
| **1. Software Correctness** (typecheck, 82/82 unit+integration, build, E2E) | `[ ] Pass` `[ ] Fail` | Commit `21219ba` (simulated tests only) |
| **2. Device Compatibility** (Android Chrome + iOS Safari sensors & camera) | `[ ] Pending` `[ ] Pass` `[ ] Fail` | Requires T1, T2, T7, T8 completion |
| **3. Physical Positioning Accuracy** (real-world error vs project target) | `[ ] Pending` `[ ] Pass` `[ ] Fail` | Requires T3–T7 empirical ranges (median & 90th pct; no cm claims) |
