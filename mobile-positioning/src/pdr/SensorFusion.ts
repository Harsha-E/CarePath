import { degToRad } from "../sensors/DeviceOrientationFrame.ts";
import type { HeadingSnapshot } from "../types/heading.ts";
import type {
  FusionDecision,
  SensorFusionConfig,
} from "../types/pdr.ts";
import type { SensorStreamHealth } from "../types/sensors.ts";
import type { StepEvent, StepLengthEstimate } from "../types/steps.ts";

const DEFAULT_FUSION_CONFIG: Required<SensorFusionConfig> = {
  lowQualityThreshold: 0.6,
  irregularWalkMultiplier: 1.4,
  lowQualityMultiplier: 1.35,
  reorientationMultiplier: 1.6,
  magUnavailableMultiplier: 1.25,
  magDisturbedMultiplier: 1.75,
  baseStepHeadingNoiseDeg: 1.5,
  baseBiasProcessNoiseDeg: 0.4,
  minPlausibleStepM: 0.15,
  maxPlausibleStepM: 1.8,
  maxHeadingAgeMs: 2500,
};

export interface FusionInputs {
  isInitialized: boolean;
  step: StepEvent;
  stepLength: StepLengthEstimate;
  heading: HeadingSnapshot;
  sensorHealth: SensorStreamHealth;
}

/**
 * Combines Phase 2 step/stride outputs, Phase 3 heading/magnetic reliability,
 * and Phase 1 sensor stream health into a validated motion increment.
 *
 * Source eligibility rules:
 * - `"pdr_fused"` ONLY when:
 *     headingReference === "facility"
 *     && magneticHealth === "clean"
 *     && magneticFieldCheck === "validated"
 * - `"pdr"` in all other accepted cases (never claims fusion when magnetic
 *   validation is unavailable, disturbed, or operating in relative frame).
 */
export class SensorFusion {
  private readonly cfg: Required<SensorFusionConfig>;

  constructor(config: SensorFusionConfig = {}) {
    this.cfg = { ...DEFAULT_FUSION_CONFIG, ...config };
  }

  fuse(inputs: FusionInputs): FusionDecision {
    const { isInitialized, step, stepLength, heading, sensorHealth } = inputs;

    if (!isInitialized) {
      return { accepted: false, reason: "Position is not initialized." };
    }

    if (
      sensorHealth === "unavailable" ||
      sensorHealth === "permission_denied"
    ) {
      return {
        accepted: false,
        reason: `Sensor health is '${sensorHealth}'.`,
      };
    }

    if (
      !Number.isFinite(stepLength.stepLengthM) ||
      stepLength.stepLengthM < this.cfg.minPlausibleStepM ||
      stepLength.stepLengthM > this.cfg.maxPlausibleStepM
    ) {
      return {
        accepted: false,
        reason: `Implausible step length: ${stepLength.stepLengthM} m.`,
      };
    }

    if (
      !Number.isFinite(stepLength.uncertaintyM) ||
      stepLength.uncertaintyM < 0
    ) {
      return {
        accepted: false,
        reason: `Invalid step length uncertainty: ${stepLength.uncertaintyM} m.`,
      };
    }

    if (!Number.isFinite(step.quality) || step.quality < 0 || step.quality > 1) {
      return {
        accepted: false,
        reason: `Invalid step quality: ${step.quality}.`,
      };
    }

    if (
      heading.walkingHeadingDeg === null ||
      !Number.isFinite(heading.walkingHeadingDeg)
    ) {
      return {
        accepted: false,
        reason: "Walking heading is unavailable.",
      };
    }

    if (
      heading.headingAccuracyDeg === null ||
      !Number.isFinite(heading.headingAccuracyDeg) ||
      heading.headingAccuracyDeg < 0 ||
      heading.headingAccuracyDeg > 180
    ) {
      return {
        accepted: false,
        reason: "Heading uncertainty is unusable.",
      };
    }

    // Check heading freshness when UTC timestamps are populated.
    if (
      heading.updatedAtUtcMs > 0 &&
      step.timestampUtcMs > 0 &&
      Math.abs(step.timestampUtcMs - heading.updatedAtUtcMs) >
        this.cfg.maxHeadingAgeMs
    ) {
      return {
        accepted: false,
        reason: "Heading estimate is stale relative to step timestamp.",
      };
    }

    const warnings: string[] = [];
    let stepSigmaMult = 1.0;
    let headingNoiseMult = 1.0;
    let biasNoiseMult = 1.0;

    if (step.walkingState === "irregular") {
      stepSigmaMult *= this.cfg.irregularWalkMultiplier;
      headingNoiseMult *= 1.2;
      warnings.push("Irregular walking cadence");
    }

    if (step.quality < this.cfg.lowQualityThreshold) {
      stepSigmaMult *= this.cfg.lowQualityMultiplier;
      headingNoiseMult *= 1.15;
      warnings.push(`Low step quality (${step.quality.toFixed(2)})`);
    }

    if (heading.deviceReorientationFlag) {
      headingNoiseMult *= this.cfg.reorientationMultiplier;
      biasNoiseMult *= this.cfg.reorientationMultiplier;
      warnings.push("Device reorientation active");
    }

    if (sensorHealth === "interrupted") {
      stepSigmaMult *= 1.3;
      headingNoiseMult *= 1.3;
      biasNoiseMult *= 1.4;
      warnings.push("Sensor stream interrupted");
    }

    // Preserve Phase 3 magnetic field validation distinctions.
    if (
      heading.magneticHealth === "disturbed" ||
      heading.magneticFieldCheck === "disturbed"
    ) {
      headingNoiseMult *= this.cfg.magDisturbedMultiplier;
      biasNoiseMult *= this.cfg.magDisturbedMultiplier;
      warnings.push("Magnetic disturbance detected");
    } else if (heading.magneticFieldCheck === "unavailable") {
      headingNoiseMult *= this.cfg.magUnavailableMultiplier;
      biasNoiseMult *= this.cfg.magUnavailableMultiplier;
      warnings.push("Magnetic field validation unavailable");
    }

    // Modulate gently by heading confidence (never drops below 1.0).
    if (heading.headingConfidence < 0.5) {
      const confPenalty = 1 + (0.5 - heading.headingConfidence);
      headingNoiseMult *= confPenalty;
      biasNoiseMult *= confPenalty;
      warnings.push("Low heading confidence");
    }

    const eligibleForFused =
      heading.headingReference === "facility" &&
      heading.magneticHealth === "clean" &&
      heading.magneticFieldCheck === "validated";

    return {
      accepted: true,
      stepLengthM: stepLength.stepLengthM,
      stepLengthSigmaM: stepLength.uncertaintyM * stepSigmaMult,
      headingDeg: heading.walkingHeadingDeg,
      headingReference: heading.headingReference,
      headingAccuracyDeg: heading.headingAccuracyDeg,
      stepHeadingNoiseRad: degToRad(
        this.cfg.baseStepHeadingNoiseDeg * headingNoiseMult
      ),
      biasProcessNoiseRad: degToRad(
        this.cfg.baseBiasProcessNoiseDeg * biasNoiseMult
      ),
      source: eligibleForFused ? "pdr_fused" : "pdr",
      stepQuality: step.quality,
      walkingState: step.walkingState,
      magneticHealth: heading.magneticHealth,
      magneticFieldCheck: heading.magneticFieldCheck,
      deviceReorientationFlag: heading.deviceReorientationFlag,
      warnings,
      timestampMonotonicMs: step.timestampMonotonicMs,
      timestampUtcMs: step.timestampUtcMs,
    };
  }
}
