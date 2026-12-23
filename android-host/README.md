# CarePath Native Android Host

Real Kotlin + ARCore + ML Kit host wrapping the CarePath visitor PWA (`https://care-path.pages.dev/?visit=1`) and exposing the exact native bridge contracts defined in `apps/portal/src/lib/positioning/nativeAndroidBridge.ts`:

- `window.__carepathArCore` — ARCore 6-DoF session lifecycle & pose stream (`optional` manifest feature).
- `window.__carepathMlKitOcr` — On-device Google ML Kit Latin Text Recognition for room-number plaques.
- Automatic QR detection via ML Kit Barcode Scanning (dispatches `carepath:qr` DOM event with 3 s duplicate suppression).

## Build Status

> **UNVERIFIED IN THIS WORKSPACE:** Android SDK, Gradle, and `adb` are not installed here, so this Kotlin project has **not** been compiled or tested on physical Android hardware yet.

## To Build & Test on Android Studio

1. Open `android-host/` in Android Studio (Koala / Ladybug or newer) with JDK 17 & Android SDK 35.
2. Sync Gradle (`com.google.ar:core:1.47.0`, `com.google.mlkit:text-recognition:16.0.1`, `com.google.mlkit:barcode-scanning:17.3.0`).
3. Connect an ARCore-supported Android phone over USB and run `app`.
4. Grant Camera permission and follow `docs/GVP_FIELD_TEST_PROTOCOL.md`.
