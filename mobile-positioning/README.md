# CarePath — Mobile Indoor Positioning Module

Isolated, browser-based mobile positioning module for CarePath.

> **Isolation boundary:** This directory owns its own `package.json`, build config, tests, and UI. It consumes `../contracts/` and `../fixtures/` **read-only** and does not modify teammate-owned files or shared schemas.

## Current Phase: Phase 1 — Mobile Sensor Acquisition

Implemented:
- Isolated React + TypeScript + Vite (HTTPS) + Vitest + Playwright setup.
- Canonical contract re-exports (`src/contracts/reexports.ts`) with safe `[0, 360)` heading normalization.
- `SensorManager` (`src/sensors/SensorManager.ts`): capability detection, iOS 13+ permission handling, accelerometer/gyroscope/orientation/magnetometer normalization, invalid-sample filtering, stream-gap watchdog, and `visibilitychange` lifecycle management.
- `DeviceOrientationFrame` (`src/sensors/DeviceOrientationFrame.ts`): screen-orientation compensation, tilt/gravity helper utilities, and raw compass normalization.
- Mobile-first diagnostic UI (`Init` and `Diagnostics` tabs active; `Live` and `QR` clearly marked for Phases 2–5).
- Non-blocking contract proposals for teammate review in `docs/CONTRACT_PROPOSALS.md`.

## Commands (run inside `mobile-positioning/`)

```powershell
cd D:\CarePath\mobile-positioning
npm install
npm run typecheck
npm test
npm run dev
```

For real-device testing on Android Chrome or iOS Safari, open the HTTPS LAN URL printed by `npm run dev` (accept the self-signed dev certificate from `@vitejs/plugin-basic-ssl`).

## Contract Validation (Repo Root)

```powershell
cd D:\CarePath
npm run contracts:validate
```
