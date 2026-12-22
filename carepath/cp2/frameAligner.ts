/**
 * Single frame-alignment gate converting magnetic/true-north observations into the filter's active frame.
 * Structurally prevents double-applying magnetic_declination_deg or true_north_offset_deg.
 */

import { convertTrueToFacilityHeading, magneticToTrueHeading, norm360 } from "./angles.ts";
import type {
  FacilityOrientationContext,
  HeadingDiagnosticEvent,
  HeadingFrame,
  HeadingObservation,
} from "./types.ts";

export interface FrameAlignResult {
  observation: HeadingObservation | null;
  diagnostic?: HeadingDiagnosticEvent;
}

export function alignHeadingObservation(
  obs: HeadingObservation,
  targetFrame: HeadingFrame,
  orientation: FacilityOrientationContext | null,
  timestampMs: number
): FrameAlignResult {
  if (!Number.isFinite(obs.deg) || !Number.isFinite(obs.accuracyDeg)) {
    return {
      observation: null,
      diagnostic: {
        code: "DROPPED_INVALID_SAMPLE",
        message: "Dropped non-finite heading observation",
        timestampMs,
      },
    };
  }

  const normalizedDeg = norm360(obs.deg);

  // Already in the target frame: return untouched (never re-apply declination or north offset).
  if (obs.frame === targetFrame) {
    return {
      observation: {
        deg: normalizedDeg,
        frame: targetFrame,
        accuracyDeg: obs.accuracyDeg,
        source: obs.source,
      },
    };
  }

  // Relative device frame cannot accept absolute compass observations.
  if (targetFrame === "device_relative" || obs.frame === "device_relative") {
    return {
      observation: null,
      diagnostic: {
        code: "FRAME_MISMATCH_REJECTED",
        message: `Cannot align '${obs.frame}' observation into '${targetFrame}'`,
        timestampMs,
      },
    };
  }

  // Never invert facility back to geographic frames inside CP-2.
  if (obs.frame === "facility") {
    return {
      observation: null,
      diagnostic: {
        code: "FRAME_MISMATCH_REJECTED",
        message: `Refusing to downgrade 'facility' observation into '${targetFrame}'`,
        timestampMs,
      },
    };
  }

  // Step 1: magnetic_north -> true_north (applied at most once).
  let currentFrame: HeadingFrame = obs.frame;
  let currentDeg = normalizedDeg;

  if (currentFrame === "magnetic_north") {
    if (orientation?.magneticDeclinationDeg === null || orientation?.magneticDeclinationDeg === undefined) {
      return {
        observation: null,
        diagnostic: {
          code: "DECLINATION_MISSING",
          message: "Magnetic declination unavailable; skipping magnetic-to-true conversion",
          timestampMs,
        },
      };
    }
    currentDeg = magneticToTrueHeading(currentDeg, orientation.magneticDeclinationDeg);
    currentFrame = "true_north";
  }

  if (targetFrame === "true_north") {
    return {
      observation: {
        deg: currentDeg,
        frame: "true_north",
        accuracyDeg: obs.accuracyDeg,
        source: obs.source,
      },
    };
  }

  // Step 2: true_north -> facility (requires verified true-north offset; applied at most once).
  if (targetFrame === "facility") {
    if (
      !orientation ||
      !orientation.northOffsetVerified ||
      orientation.trueNorthOffsetDeg === null
    ) {
      return {
        observation: null,
        diagnostic: {
          code: "COMPASS_BLOCKED_UNVERIFIED_NORTH",
          message: "Compass-to-facility alignment blocked: north_offset_verified is false or offset missing",
          timestampMs,
        },
      };
    }
    return {
      observation: {
        deg: convertTrueToFacilityHeading(currentDeg, orientation.trueNorthOffsetDeg),
        frame: "facility",
        accuracyDeg: obs.accuracyDeg,
        source: obs.source,
      },
    };
  }

  return {
    observation: null,
    diagnostic: {
      code: "FRAME_MISMATCH_REJECTED",
      message: `Unsupported alignment '${obs.frame}' -> '${targetFrame}'`,
      timestampMs,
    },
  };
}
