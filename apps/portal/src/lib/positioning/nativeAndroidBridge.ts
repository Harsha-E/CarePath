/**
 * Native Android Integration Contracts (ARCore + ML Kit OCR)
 *
 * This repository does not currently contain a native Android Gradle/Kotlin shell
 * (the portal is a React + Vite PWA). These interfaces define the EXACT bridge
 * contract a native Android WebView/TWA host must inject on `window`:
 *
 *   - `window.__carepathArCore`   : ARCore 6-DoF session lifecycle & pose stream
 *   - `window.__carepathMlKitOcr` : On-device Google ML Kit Text Recognition OCR
 *
 * All methods honestly return `unavailable` in standard browsers — never mocks
 * or fabricates sample poses/text.
 */

import type { VioPoseObservation } from "./visualInertialAdapter.ts";

export interface NativeMlKitOcrObservation {
  rawText: string;
  confidence: number;
  timestampMs: number;
  frameWidth: number;
  frameHeight: number;
  /** True only when paired with a valid native ARCore camera pose at the same timestamp. */
  hasValidCameraPose: boolean;
}

export interface NativeMlKitOcrHost {
  isAvailable(): boolean;
  startScan(): boolean;
  stopScan(): void;
  getLatestOcrJson(): string | null;
}

export interface NativeArCoreHostV2 {
  isAvailable(): boolean;
  startSession(): boolean;
  pauseSession(): void;
  resumeSession(): boolean;
  resetSession(): void;
  disposeSession(): void;
  getLatestPoseJson(): string | null;
}

function getOcrHost(): NativeMlKitOcrHost | null {
  if (typeof window === "undefined") return null;
  const h = (window as unknown as { __carepathMlKitOcr?: NativeMlKitOcrHost }).__carepathMlKitOcr;
  return h && typeof h.getLatestOcrJson === "function" ? h : null;
}

function getArCoreHostV2(): NativeArCoreHostV2 | null {
  if (typeof window === "undefined") return null;
  const h = (window as unknown as { __carepathArCore?: NativeArCoreHostV2 }).__carepathArCore;
  return h && typeof h.getLatestPoseJson === "function" ? h : null;
}

export function getNativeAndroidCapabilities(): {
  arCoreAvailable: boolean;
  mlKitOcrAvailable: boolean;
} {
  return {
    arCoreAvailable: Boolean(getArCoreHostV2()?.isAvailable?.()),
    mlKitOcrAvailable: Boolean(getOcrHost()?.isAvailable?.()),
  };
}

export function pollNativeMlKitOcr(): NativeMlKitOcrObservation | null {
  const host = getOcrHost();
  if (!host) return null;
  try {
    const raw = host.getLatestOcrJson();
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<NativeMlKitOcrObservation>;
    if (typeof parsed.rawText !== "string" || !parsed.rawText.trim()) return null;
    return {
      rawText: parsed.rawText.trim(),
      confidence: Number(Math.max(0, Math.min(1, parsed.confidence ?? 0.5)).toFixed(2)),
      timestampMs: typeof parsed.timestampMs === "number" ? parsed.timestampMs : Date.now(),
      frameWidth: typeof parsed.frameWidth === "number" ? parsed.frameWidth : 0,
      frameHeight: typeof parsed.frameHeight === "number" ? parsed.frameHeight : 0,
      hasValidCameraPose: Boolean(parsed.hasValidCameraPose),
    };
  } catch {
    return null;
  }
}

export function parseNativeArCorePose(rawJson: string | null): VioPoseObservation | null {
  if (!rawJson) return null;
  try {
    const p = JSON.parse(rawJson) as Partial<VioPoseObservation>;
    if (typeof p.trackingState !== "string") return null;
    return {
      provider: "android_arcore",
      frame: "arcore_world",
      trackingState: p.trackingState,
      translationM: Array.isArray(p.translationM) ? (p.translationM as [number, number, number]) : null,
      orientationQuat: Array.isArray(p.orientationQuat)
        ? (p.orientationQuat as [number, number, number, number])
        : null,
      confidence: Number(Math.max(0, Math.min(1, p.confidence ?? 0)).toFixed(2)),
      valid: Boolean(p.trackingState === "tracking" && Array.isArray(p.translationM)),
      timestampMs: typeof p.timestampMs === "number" ? p.timestampMs : Date.now(),
      isGlobalPosition: false,
      note: "Native ARCore local VIO pose.",
    };
  } catch {
    return null;
  }
}
