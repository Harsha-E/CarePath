import { normalizeHeadingDeg } from "../contracts/reexports.ts";
import { degToRad } from "../sensors/DeviceOrientationFrame.ts";
import type {
  FusedMotionIncrement,
  InternalPoseState,
  PoseInitParams,
} from "../types/pdr.ts";

const OPAQUE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;

function isValidOpaqueId(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return (
    trimmed.length >= 2 && trimmed.length <= 128 && OPAQUE_ID_RE.test(trimmed)
  );
}

export function roundMm(value: number): number {
  const rounded = Math.round(value * 1000) / 1000;
  // Normalize IEEE 754 -0 (e.g. from Math.cos(270° * pi / 180)) to +0.
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * Maintains the visitor's 2D indoor position in the authoritative CarePath
 * local metric coordinate frame:
 *   +X = Facility East (m)
 *   +Y = Facility North (m)
 *   heading_deg in [0, 360) clockwise from Facility North (+Y)
 *   z_m = floor elevation_m (never derived from accelerometer)
 *
 * Step propagation (full float64 precision internally; rounded to 0.001 m only
 * when emitting public snapshots):
 *   x_next = x + L * sin(theta_rad)
 *   y_next = y + L * cos(theta_rad)
 */
export interface EngineCheckpoint {
  state: InternalPoseState | null;
  totalStepsPropagated: number;
}

export class PDRPositionEngine {
  private state: InternalPoseState | null = null;
  private totalStepsPropagated = 0;

  isInitialized(): boolean {
    return this.state !== null;
  }

  getState(): InternalPoseState | null {
    return this.state ? { ...this.state } : null;
  }

  getRoundedPosition(): { x: number; y: number; zM: number } | null {
    if (!this.state) return null;
    return {
      x: roundMm(this.state.x),
      y: roundMm(this.state.y),
      zM: roundMm(this.state.zM),
    };
  }

  getStepsPropagated(): number {
    return this.totalStepsPropagated;
  }

  initializePose(params: PoseInitParams): InternalPoseState {
    if (
      !isValidOpaqueId(params.facilityId) ||
      !isValidOpaqueId(params.versionId) ||
      !isValidOpaqueId(params.buildingId) ||
      !isValidOpaqueId(params.floorId)
    ) {
      throw new RangeError(
        "initializePose requires valid OpaqueId facilityId, versionId, buildingId, and floorId (2-128 chars, alphanumeric/underscore/hyphen)."
      );
    }

    if (
      !Number.isFinite(params.x) ||
      !Number.isFinite(params.y) ||
      !Number.isFinite(params.zM)
    ) {
      throw new RangeError("initializePose requires finite x, y, and zM coordinates.");
    }

    if (!Number.isFinite(params.headingDeg)) {
      throw new RangeError("initializePose requires a finite headingDeg.");
    }

    if (
      !Number.isFinite(params.accuracyRadiusM) ||
      params.accuracyRadiusM < 0
    ) {
      throw new RangeError("initializePose requires non-negative accuracyRadiusM.");
    }

    if (
      !Number.isFinite(params.headingAccuracyDeg) ||
      params.headingAccuracyDeg < 0 ||
      params.headingAccuracyDeg > 180
    ) {
      throw new RangeError(
        "initializePose requires headingAccuracyDeg within [0, 180]."
      );
    }

    if (params.floorBoundsM) {
      const b = params.floorBoundsM;
      if (
        !Number.isFinite(b.min_x) ||
        !Number.isFinite(b.min_y) ||
        !Number.isFinite(b.max_x) ||
        !Number.isFinite(b.max_y) ||
        b.max_x < b.min_x ||
        b.max_y < b.min_y
      ) {
        throw new RangeError("initializePose received invalid floorBoundsM.");
      }
    }

    const nowUtc =
      params.timestampUtcMs !== undefined
        ? Math.round(params.timestampUtcMs)
        : Math.round(Date.now());
    const nowMono = params.timestampMonotonicMs ?? 0;

    this.state = {
      facilityId: params.facilityId.trim(),
      versionId: params.versionId.trim(),
      buildingId: params.buildingId.trim(),
      floorId: params.floorId.trim(),
      x: params.x,
      y: params.y,
      zM: params.zM,
      headingDeg: normalizeHeadingDeg(params.headingDeg),
      headingReference: params.headingReference,
      source: params.source,
      initializedSource: params.source,
      lastAnchorId: params.lastAnchorId ?? null,
      floorBoundsM: params.floorBoundsM ? { ...params.floorBoundsM } : null,
      initializedAtMonoMs: nowMono,
      initializedAtUtcMs: nowUtc,
      initialAccuracyRadiusM: params.accuracyRadiusM,
      initialHeadingAccuracyDeg: params.headingAccuracyDeg,
    };
    this.totalStepsPropagated = 0;
    return this.getState()!;
  }

  /**
   * Apply a validated fused motion increment to the current 2D pose.
   * Returns exact internal float64 displacement `(dx, dy)` and updated state.
   */
  propagate(increment: FusedMotionIncrement): {
    dx: number;
    dy: number;
    state: InternalPoseState;
  } {
    if (!this.state) {
      throw new Error("Cannot propagate PDR position before initializePose().");
    }

    const headingDeg = normalizeHeadingDeg(increment.headingDeg);
    const thetaRad = degToRad(headingDeg);
    const dx = increment.stepLengthM * Math.sin(thetaRad);
    const dy = increment.stepLengthM * Math.cos(thetaRad);

    if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
      throw new RangeError("Computed non-finite PDR displacement.");
    }

    // Keep full float64 precision internally; zM remains the floor elevation.
    this.state.x += dx;
    this.state.y += dy;
    this.state.headingDeg = headingDeg;
    this.state.headingReference = increment.headingReference;
    this.state.source = increment.source;
    this.totalStepsPropagated += 1;

    return { dx, dy, state: this.getState()! };
  }

  reset(): void {
    this.state = null;
    this.totalStepsPropagated = 0;
  }

  captureCheckpoint(): EngineCheckpoint {
    return {
      state: this.state
        ? {
            ...this.state,
            floorBoundsM: this.state.floorBoundsM
              ? { ...this.state.floorBoundsM }
              : null,
          }
        : null,
      totalStepsPropagated: this.totalStepsPropagated,
    };
  }

  restoreCheckpoint(cp: EngineCheckpoint): void {
    this.state = cp.state
      ? {
          ...cp.state,
          floorBoundsM: cp.state.floorBoundsM
            ? { ...cp.state.floorBoundsM }
            : null,
        }
      : null;
    this.totalStepsPropagated = cp.totalStepsPropagated;
  }

  validateInitParams(params: PoseInitParams): void {
    if (
      !isValidOpaqueId(params.facilityId) ||
      !isValidOpaqueId(params.versionId) ||
      !isValidOpaqueId(params.buildingId) ||
      !isValidOpaqueId(params.floorId)
    ) {
      throw new RangeError(
        "Requires valid OpaqueId facilityId, versionId, buildingId, and floorId (2-128 chars)."
      );
    }
    if (
      !Number.isFinite(params.x) ||
      !Number.isFinite(params.y) ||
      !Number.isFinite(params.zM)
    ) {
      throw new RangeError("Requires finite x, y, and zM coordinates.");
    }
    if (!Number.isFinite(params.headingDeg)) {
      throw new RangeError("Requires a finite headingDeg.");
    }
    if (!Number.isFinite(params.accuracyRadiusM) || params.accuracyRadiusM < 0) {
      throw new RangeError("Requires non-negative accuracyRadiusM.");
    }
    if (
      !Number.isFinite(params.headingAccuracyDeg) ||
      params.headingAccuracyDeg < 0 ||
      params.headingAccuracyDeg > 180
    ) {
      throw new RangeError("Requires headingAccuracyDeg within [0, 180].");
    }
    if (params.floorBoundsM) {
      const b = params.floorBoundsM;
      if (
        !Number.isFinite(b.min_x) ||
        !Number.isFinite(b.min_y) ||
        !Number.isFinite(b.max_x) ||
        !Number.isFinite(b.max_y) ||
        b.max_x < b.min_x ||
        b.max_y < b.min_y
      ) {
        throw new RangeError("Received invalid floorBoundsM.");
      }
    }
  }

  commitPreparedPose(state: InternalPoseState): void {
    this.state = {
      ...state,
      floorBoundsM: state.floorBoundsM ? { ...state.floorBoundsM } : null,
    };
    this.totalStepsPropagated = 0;
  }
}
