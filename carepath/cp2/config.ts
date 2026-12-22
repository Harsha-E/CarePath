/**
 * Configurable CP-2 sensor, calibration, fusion, and uncertainty parameters.
 * All values in DEFAULT_UNCALIBRATED_CP2_CONFIG are conservative placeholders —
 * they are NOT field-validated on physical hospital hardware.
 */

import { CarePathCp2Error } from "./errors.ts";

export interface Cp2Config {
  calibrationStatus: "uncalibrated_default" | "field_tuned";
  sampling: {
    minDtSec: number;
    maxDtSec: number;
    maxAccelMps2: number;
    maxGyroRadPerSec: number;
    minGravityNormMps2: number;
    maxGravityNormMps2: number;
  };
  gravityFilter: {
    /** Weight on previous gravity estimate (0 < alpha < 1). */
    alpha: number;
    /** Pitch dot band |dot(screenUp, up)| for continuous flat-to-upright forward blending. */
    blendLowDot: number;
    blendHighDot: number;
    /** Minimum norm of blended horizontal forward vector before declaring degenerate pose. */
    minForwardNorm: number;
    /** Extra uncertainty (deg) applied at midpoint of flat-to-upright blend band. */
    poseTransitionPenaltyDeg: number;
  };
  stationary: {
    windowSize: number;
    accelStdThresholdMps2: number;
    gyroNormThresholdRadS: number;
    minDurationSec: number;
    /** Exponential smoothing factor for 3D gyro bias updates during stationary lock. */
    biasUpdateRate: number;
  };
  magnetometer: {
    minFieldUt: number;
    maxFieldUt: number;
    maxFieldSlewUtPerSec: number;
    minHorizontalCrossNorm: number;
    defaultAccuracyDeg: {
      high: number;
      medium: number;
      low: number;
    };
  };
  fusion: {
    alphaMin: number;
    alphaMax: number;
    gyroDriftDegPerSec: number;
    gapUncertaintyRateDegPerSec: number;
    lowConfidenceAccuracyDeg: number;
    /** Accuracy (deg) at which heuristic confidence reaches 0. */
    confidenceZeroDeg: number;
    /** Hard upper ceiling for heuristic confidence (< 1.0 unless ground-truth calibrated). */
    maxConfidenceCap: number;
    maxInitialMagAccuracyDeg: number;
  };
  qrPrior: {
    baseViewingConeDeg: number;
    defaultSurveyUncertaintyDeg: number;
    movingScanPenaltyDeg: number;
    minQrHeadingAccuracyDeg: number;
    maxPriorAgeMs: number;
    maxClockSkewMs: number;
  };
}

export const DEFAULT_UNCALIBRATED_CP2_CONFIG: Cp2Config = {
  calibrationStatus: "uncalibrated_default",
  sampling: {
    minDtSec: 0.002,
    maxDtSec: 0.25,
    maxAccelMps2: 60.0,
    maxGyroRadPerSec: 25.0,
    minGravityNormMps2: 3.0,
    maxGravityNormMps2: 20.0,
  },
  gravityFilter: {
    alpha: 0.85,
    blendLowDot: 0.65,
    blendHighDot: 0.9,
    minForwardNorm: 0.15,
    poseTransitionPenaltyDeg: 8.0,
  },
  stationary: {
    windowSize: 20,
    accelStdThresholdMps2: 0.12,
    gyroNormThresholdRadS: 0.06,
    minDurationSec: 0.6,
    biasUpdateRate: 0.05,
  },
  magnetometer: {
    minFieldUt: 25.0,
    maxFieldUt: 65.0,
    maxFieldSlewUtPerSec: 12.0,
    minHorizontalCrossNorm: 2.0,
    defaultAccuracyDeg: {
      high: 12.0,
      medium: 25.0,
      low: 45.0,
    },
  },
  fusion: {
    alphaMin: 0.92,
    alphaMax: 0.99,
    gyroDriftDegPerSec: 0.8,
    gapUncertaintyRateDegPerSec: 2.5,
    lowConfidenceAccuracyDeg: 35.0,
    confidenceZeroDeg: 120.0,
    maxConfidenceCap: 0.95,
    maxInitialMagAccuracyDeg: 90.0,
  },
  qrPrior: {
    baseViewingConeDeg: 22.0,
    defaultSurveyUncertaintyDeg: 6.0,
    movingScanPenaltyDeg: 15.0,
    minQrHeadingAccuracyDeg: 8.0,
    maxPriorAgeMs: 10_000,
    maxClockSkewMs: 5_000,
  },
};

export function validateCp2Config(config: Cp2Config): void {
  if (config.sampling.minDtSec <= 0 || config.sampling.maxDtSec <= config.sampling.minDtSec) {
    throw new CarePathCp2Error("INVALID_CONFIG", "Invalid sampling dt bounds");
  }
  if (config.gravityFilter.alpha <= 0 || config.gravityFilter.alpha >= 1) {
    throw new CarePathCp2Error("INVALID_CONFIG", "gravityFilter.alpha must be in (0, 1)");
  }
  if (
    config.gravityFilter.blendLowDot < 0 ||
    config.gravityFilter.blendHighDot > 1 ||
    config.gravityFilter.blendHighDot <= config.gravityFilter.blendLowDot
  ) {
    throw new CarePathCp2Error("INVALID_CONFIG", "Invalid gravityFilter blend dot range");
  }
  if (config.fusion.maxConfidenceCap <= 0 || config.fusion.maxConfidenceCap >= 1) {
    throw new CarePathCp2Error(
      "INVALID_CONFIG",
      "fusion.maxConfidenceCap must be strictly in (0, 1) without ground-truth calibration"
    );
  }
  if (config.fusion.alphaMin <= 0 || config.fusion.alphaMax >= 1 || config.fusion.alphaMax < config.fusion.alphaMin) {
    throw new CarePathCp2Error("INVALID_CONFIG", "Invalid fusion alpha range");
  }
  if (config.magnetometer.minFieldUt <= 0 || config.magnetometer.maxFieldUt <= config.magnetometer.minFieldUt) {
    throw new CarePathCp2Error("INVALID_CONFIG", "Invalid magnetometer field bounds");
  }
}

export function mergeCp2Config(
  overrides: {
    [K in keyof Cp2Config]?: Cp2Config[K] extends object ? Partial<Cp2Config[K]> : Cp2Config[K];
  } = {}
): Cp2Config {
  const merged: Cp2Config = {
    calibrationStatus: overrides.calibrationStatus ?? DEFAULT_UNCALIBRATED_CP2_CONFIG.calibrationStatus,
    sampling: { ...DEFAULT_UNCALIBRATED_CP2_CONFIG.sampling, ...overrides.sampling },
    gravityFilter: { ...DEFAULT_UNCALIBRATED_CP2_CONFIG.gravityFilter, ...overrides.gravityFilter },
    stationary: { ...DEFAULT_UNCALIBRATED_CP2_CONFIG.stationary, ...overrides.stationary },
    magnetometer: {
      ...DEFAULT_UNCALIBRATED_CP2_CONFIG.magnetometer,
      ...overrides.magnetometer,
      defaultAccuracyDeg: {
        ...DEFAULT_UNCALIBRATED_CP2_CONFIG.magnetometer.defaultAccuracyDeg,
        ...overrides.magnetometer?.defaultAccuracyDeg,
      },
    },
    fusion: { ...DEFAULT_UNCALIBRATED_CP2_CONFIG.fusion, ...overrides.fusion },
    qrPrior: { ...DEFAULT_UNCALIBRATED_CP2_CONFIG.qrPrior, ...overrides.qrPrior },
  };
  validateCp2Config(merged);
  return merged;
}
