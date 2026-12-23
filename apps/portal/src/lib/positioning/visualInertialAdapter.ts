/**
 * Visual-Inertial Tracking (VIO) Adapter Contract
 *
 * Strictly separates native Android ARCore motion tracking from browser
 * reduced-capability fallbacks. NEVER labels browser optical flow as
 * ARCore-equivalent visual-inertial odometry.
 */

export type VioTrackingState =
  | "tracking"
  | "limited_motion"
  | "limited_light"
  | "paused"
  | "lost"
  | "unavailable";

export type VioFrameId = "arcore_world" | "browser_camera_local";

export interface VioPoseObservation {
  provider: "android_arcore" | "browser_reduced_fallback";
  frame: VioFrameId;
  trackingState: VioTrackingState;
  /** Relative translation since tracking origin or anchor reset (meters). */
  translationM: [number, number, number] | null;
  /** Unit quaternion [x, y, z, w] if available. */
  orientationQuat: [number, number, number, number] | null;
  confidence: number;
  valid: boolean;
  timestampMs: number;
  /** Explicitly false when no global QR/anchor transform is bound. */
  isGlobalPosition: false;
  note: string;
}

export interface VisualInertialAdapter {
  readonly providerName: "android_arcore" | "browser_reduced_fallback";
  isSupported(): boolean;
  start(): Promise<boolean>;
  stop(): void;
  getLatestPose(): VioPoseObservation;
}

interface NativeArCoreHost {
  getLatestPoseJson?: () => string | null;
  start?: () => boolean;
  stop?: () => void;
}

function getNativeHost(): NativeArCoreHost | null {
  if (typeof window === "undefined") return null;
  const host = (window as unknown as { __carepathArCore?: NativeArCoreHost }).__carepathArCore;
  return host && typeof host.getLatestPoseJson === "function" ? host : null;
}

/**
 * Native Android ARCore bridge adapter.
 * Connects to `window.__carepathArCore` when hosted inside the Android native shell.
 * Fails honestly to `unavailable` in normal browsers.
 */
export class AndroidArCoreBridgeAdapter implements VisualInertialAdapter {
  readonly providerName = "android_arcore" as const;

  isSupported(): boolean {
    return getNativeHost() !== null;
  }

  async start(): Promise<boolean> {
    const host = getNativeHost();
    if (!host) return false;
    return host.start ? Boolean(host.start()) : true;
  }

  stop(): void {
    getNativeHost()?.stop?.();
  }

  getLatestPose(): VioPoseObservation {
    const now = Date.now();
    const host = getNativeHost();
    if (!host) {
      return {
        provider: "android_arcore",
        frame: "arcore_world",
        trackingState: "unavailable",
        translationM: null,
        orientationQuat: null,
        confidence: 0,
        valid: false,
        timestampMs: now,
        isGlobalPosition: false,
        note: "Native ARCore bridge unavailable in this browser runtime.",
      };
    }

    try {
      const raw = host.getLatestPoseJson?.();
      if (!raw) throw new Error("empty_pose");
      const parsed = JSON.parse(raw) as Partial<VioPoseObservation>;
      const valid = parsed.trackingState === "tracking" && Array.isArray(parsed.translationM);
      return {
        provider: "android_arcore",
        frame: "arcore_world",
        trackingState: parsed.trackingState ?? "lost",
        translationM: valid ? (parsed.translationM as [number, number, number]) : null,
        orientationQuat: Array.isArray(parsed.orientationQuat)
          ? (parsed.orientationQuat as [number, number, number, number])
          : null,
        confidence: valid ? Number(Math.max(0, Math.min(1, parsed.confidence ?? 0.85)).toFixed(2)) : 0,
        valid,
        timestampMs: typeof parsed.timestampMs === "number" ? parsed.timestampMs : now,
        isGlobalPosition: false,
        note: valid ? "ARCore local VIO pose (requires QR anchor for global frame)." : "ARCore tracking limited/lost.",
      };
    } catch {
      return {
        provider: "android_arcore",
        frame: "arcore_world",
        trackingState: "lost",
        translationM: null,
        orientationQuat: null,
        confidence: 0,
        valid: false,
        timestampMs: now,
        isGlobalPosition: false,
        note: "Failed to parse native ARCore pose payload.",
      };
    }
  }
}

/**
 * Explicit reduced-capability browser fallback.
 * Does NOT simulate or claim ARCore-equivalent 6-DoF visual-inertial odometry.
 */
export class BrowserReducedVioAdapter implements VisualInertialAdapter {
  readonly providerName = "browser_reduced_fallback" as const;
  private active = false;

  isSupported(): boolean {
    return typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia);
  }

  async start(): Promise<boolean> {
    this.active = this.isSupported();
    return this.active;
  }

  stop(): void {
    this.active = false;
  }

  getLatestPose(): VioPoseObservation {
    return {
      provider: "browser_reduced_fallback",
      frame: "browser_camera_local",
      trackingState: this.active ? "limited_motion" : "unavailable",
      translationM: null,
      orientationQuat: null,
      confidence: 0,
      valid: false,
      timestampMs: Date.now(),
      isGlobalPosition: false,
      note: "Browser runtime lacks native ARCore 6-DoF VIO; rely on QR + Adaptive PDR.",
    };
  }
}

export function createPlatformVioAdapter(): VisualInertialAdapter {
  const arCore = new AndroidArCoreBridgeAdapter();
  return arCore.isSupported() ? arCore : new BrowserReducedVioAdapter();
}
