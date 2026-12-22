# CarePath — Mobile Indoor Positioning Module

Isolated, browser-based mobile positioning module for CarePath.

> **Isolation boundary:** This directory owns its own `package.json`, build config, tests, and UI. It consumes `../contracts/` and `../fixtures/` **read-only** and does not modify teammate-owned files or shared schemas.

## Current Phase: Phase 6 — CarePath Integration & E2E Tests

Implemented modules:
- **Phase 1:** `SensorManager`, `DeviceOrientationFrame`, permission & stream-health diagnostics.
- **Phase 2:** `StepDetector`, `StepLengthEstimator` (Weinberg + calibration), `StepPipeline`.
- **Phase 3:** `HeadingEstimator` (tilt-compensated world-up gyro, screen-orientation compensation, conservative magnetic gating with independent `magneticFieldCheck`), `HeadingPipeline`.
- **Phase 4:** `SensorFusion`, `PDRPositionEngine`, `PositionConfidenceManager` (3-state correlated `[δx, δy, δθ_bias]` covariance), `DriftMonitor`, `PositioningPipeline`, `LiveTrackingScreen` (blank manual-pin defaults + diagnostic SVG coordinate plane).
- **Phase 5:** `CameraManager`, `QRScanner` (`BarcodeDetector` + lazy `jsqr`), `QRAnchorResolver`, `MockBundleProvider`, atomic `PositionCorrectionManager` (`prepare → validate → commit`), `QrRelocalizeScreen`.
- **Phase 6:** `bundleIntegrity.ts` (Web Crypto SHA-256, safe path resolution, semver check, cross-file integrity), `HttpBundleProvider` (`sourceMode: "live_bundle"`), `CarePathIntegrationAdapter` (canonical `PositioningAdapter`), contract integration tests, Playwright E2E spec.

## Host Integration Example (`PositioningAdapter`)

```ts
import { CarePathIntegrationAdapter } from "./src/integration/CarePathIntegrationAdapter.ts";
import { HttpBundleProvider } from "./src/integration/HttpBundleProvider.ts";

const adapter = new CarePathIntegrationAdapter({
  // Required: host bundle-compatibility semver (distinct from dev package version "0.1.0").
  bundleProvider: new HttpBundleProvider({ clientVersion: "<host-semver>" }),
  positioningPipeline,
  headingPipeline,
});

// Subscribe to schema-compliant PositionEstimate updates.
const unsubscribe = adapter.subscribe((estimate) => {
  // Renderer converts facility coords via facilityToThree(x, y, z_m ?? floor.elevation_m)
});

// Load a published bundle from a host-supplied HTTPS manifest URL.
try {
  await adapter.setActiveBundle(manifestUrl, bundleVersionId);
} catch (err) {
  // BundleIntegrationError (typed code); never falls back silently to mock data.
}

// Forward an externally scanned anchor ID (origin recorded as "host_notification").
adapter.notifyAnchorScanned(anchorId);

// Cleanup on teardown.
unsubscribe();
adapter.dispose();
```

## Commands (run inside `mobile-positioning/`)

```powershell
cd D:\CarePath\mobile-positioning
npm run typecheck
npm test
npm run build
npm run test:e2e
npm run dev
```

For real-device testing on Android Chrome or iOS Safari, open the HTTPS LAN URL printed by `npm run dev` (accept the self-signed dev certificate from `@vitejs/plugin-basic-ssl`).
