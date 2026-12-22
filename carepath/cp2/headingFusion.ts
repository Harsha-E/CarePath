/**
 * Adaptive complementary heading fusion filter with:
 * - Explicit active HeadingFrame enforcement (rejects mismatched frames)
 * - Stationary drift freeze
 * - Evidence-based QR prior (circular inverse-variance blend; never hardcoded 10 deg / 1.0)
 * - Heuristic confidence score capped strictly below 1.0
 */

import { clamp, norm360, toContractHeadingReference, wrapDeltaDeg } from "./angles.ts";
import type { Cp2Config } from "./config.ts";
import type {
  HeadingEstimate,
  HeadingFrame,
  HeadingFusionFilter,
  HeadingObservation,
  HeadingSource,
  QrHeadingEvidence,
} from "./types.ts";

export class AdaptiveComplementaryHeadingFilter implements HeadingFusionFilter {
  private readonly config: Cp2Config;
  private frame: HeadingFrame = "device_relative";
  private headingDeg: number | null = null;
  private accuracyDeg: number | null = null;
  private source: HeadingSource = "none";
  private isStationary = false;
  private magneticInterference = false;
  private verticalPoseFallback = false;
  private lastObsHadGyro = false;

  constructor(config: Cp2Config) {
    this.config = config;
  }

  get activeFrame(): HeadingFrame {
    return this.frame;
  }

  resetToFrame(frame: HeadingFrame, initialDeg: number | null, accuracyDeg: number | null): void {
    this.frame = frame;
    this.headingDeg = initialDeg === null ? null : norm360(initialDeg);
    this.accuracyDeg = accuracyDeg === null ? null : clamp(accuracyDeg, 0, 180);
    this.source = initialDeg === null ? "none" : "gyro_only";
    this.lastObsHadGyro = false;
  }

  setStationary(isStationary: boolean): void {
    this.isStationary = isStationary;
  }

  setMagneticInterference(active: boolean): void {
    this.magneticInterference = active;
  }

  setVerticalPoseFallback(active: boolean): void {
    this.verticalPoseFallback = active;
  }

  predictGyro(yawRateCwDegPerSec: number, dtSec: number): void {
    if (!Number.isFinite(yawRateCwDegPerSec) || !Number.isFinite(dtSec) || dtSec <= 0) {
      return;
    }

    // Initialize relative heading cleanly on first gyro reading when no anchor exists yet.
    if (this.headingDeg === null) {
      this.headingDeg = 0;
      this.accuracyDeg = 30.0;
      this.source = "gyro_only";
    }

    this.lastObsHadGyro = true;

    // During ZUPT stationary lock, freeze yaw drift propagation.
    if (this.isStationary) {
      return;
    }

    this.headingDeg = norm360(this.headingDeg + yawRateCwDegPerSec * dtSec);
    const curAcc = this.accuracyDeg ?? 30.0;
    this.accuracyDeg = clamp(curAcc + this.config.fusion.gyroDriftDegPerSec * dtSec, 0, 180);
    if (this.source === "none") {
      this.source = "gyro_only";
    }
  }

  updateObservation(obs: HeadingObservation): boolean {
    if (obs.frame !== this.frame) {
      return false;
    }
    if (!Number.isFinite(obs.deg) || !Number.isFinite(obs.accuracyDeg)) {
      return false;
    }

    const obsDeg = norm360(obs.deg);
    const obsAcc = clamp(obs.accuracyDeg, 1, 180);

    if (this.headingDeg === null || this.accuracyDeg === null) {
      if (obsAcc > this.config.fusion.maxInitialMagAccuracyDeg) {
        return false;
      }
      this.headingDeg = obsDeg;
      this.accuracyDeg = obsAcc;
      this.source = obs.source;
      return true;
    }

    // Adaptive gain: trust gyro more (higher alpha) when observation uncertainty is high.
    const ratio = clamp(obsAcc / 60.0, 0, 1);
    const alpha =
      this.config.fusion.alphaMin +
      (this.config.fusion.alphaMax - this.config.fusion.alphaMin) * ratio;

    const err = wrapDeltaDeg(obsDeg, this.headingDeg);
    this.headingDeg = norm360(this.headingDeg + (1 - alpha) * err);

    // Blend accuracy cautiously toward observation quality without collapsing unrealistically.
    const nextAcc = alpha * this.accuracyDeg + (1 - alpha) * obsAcc;
    this.accuracyDeg = clamp(nextAcc, Math.min(this.accuracyDeg, obsAcc), 180);
    this.source = this.lastObsHadGyro ? "fused_gyro_mag" : obs.source;
    return true;
  }

  applyGapPenalty(gapSec: number): void {
    if (!Number.isFinite(gapSec) || gapSec <= 0 || this.accuracyDeg === null) return;
    this.accuracyDeg = clamp(
      this.accuracyDeg + this.config.fusion.gapUncertaintyRateDegPerSec * gapSec,
      0,
      180
    );
  }

  applyPoseTransitionPenalty(penaltyDeg: number): void {
    if (!Number.isFinite(penaltyDeg) || penaltyDeg <= 0 || this.accuracyDeg === null) return;
    this.accuracyDeg = clamp(this.accuracyDeg + penaltyDeg * 0.25, 0, 180);
  }

  /**
   * Apply a verified QR anchor wall-normal heading prior in the 'facility' frame.
   * Uses evidence-based uncertainty and circular inverse-variance weighting.
   */
  applyQrPrior(
    qrVisitorDeg: number,
    evidence: QrHeadingEvidence
  ): { headingDeg: number; accuracyDeg: number } {
    const normalizedQr = norm360(qrVisitorDeg);
    const surveyDeg =
      evidence.surveyUncertaintyDeg !== null && Number.isFinite(evidence.surveyUncertaintyDeg)
        ? Math.max(0, evidence.surveyUncertaintyDeg)
        : this.config.qrPrior.defaultSurveyUncertaintyDeg;
    const camDeg =
      evidence.cameraAngleUncertaintyDeg !== null &&
      Number.isFinite(evidence.cameraAngleUncertaintyDeg)
        ? Math.max(0, evidence.cameraAngleUncertaintyDeg)
        : 0;
    const motionDeg = evidence.wasStationary ? 0 : this.config.qrPrior.movingScanPenaltyDeg;

    const sigmaQr = clamp(
      Math.hypot(this.config.qrPrior.baseViewingConeDeg, surveyDeg, motionDeg, camDeg),
      this.config.qrPrior.minQrHeadingAccuracyDeg,
      180
    );

    if (this.frame !== "facility" || this.headingDeg === null || this.accuracyDeg === null) {
      this.frame = "facility";
      this.headingDeg = normalizedQr;
      this.accuracyDeg = sigmaQr;
      this.source = "qr_prior";
      return { headingDeg: this.headingDeg, accuracyDeg: this.accuracyDeg };
    }

    // Circular inverse-variance weighted update when already tracking in 'facility'.
    const wQr = 1 / (sigmaQr * sigmaQr);
    const wCur = 1 / Math.max(1, this.accuracyDeg * this.accuracyDeg);
    const gain = wQr / (wQr + wCur);

    const err = wrapDeltaDeg(normalizedQr, this.headingDeg);
    this.headingDeg = norm360(this.headingDeg + gain * err);
    this.accuracyDeg = clamp(
      Math.sqrt(1 / (wQr + wCur)),
      this.config.qrPrior.minQrHeadingAccuracyDeg,
      180
    );
    this.source = "qr_prior";
    return { headingDeg: this.headingDeg, accuracyDeg: this.accuracyDeg };
  }

  getEstimate(timestampMs: number): Omit<HeadingEstimate, "sequence"> {
    if (this.headingDeg === null || this.accuracyDeg === null) {
      return {
        headingDeg: null,
        frame: this.frame,
        contractHeadingReference: toContractHeadingReference(this.frame),
        headingAccuracyDeg: null,
        confidence: 0,
        source: "none",
        status: "unavailable",
        isStationary: this.isStationary,
        magneticInterference: this.magneticInterference,
        verticalPoseFallback: this.verticalPoseFallback,
        timestampMs,
      };
    }

    // Uncalibrated heuristic confidence strictly bounded in [0, maxConfidenceCap] (< 1.0).
    let rawConf = 1 - this.accuracyDeg / this.config.fusion.confidenceZeroDeg;
    if (this.magneticInterference) rawConf *= 0.85;
    if (this.frame === "device_relative") rawConf *= 0.7;
    const confidence = clamp(rawConf, 0, this.config.fusion.maxConfidenceCap);

    const status =
      this.accuracyDeg > this.config.fusion.lowConfidenceAccuracyDeg ||
      this.frame === "device_relative" ||
      confidence < 0.4
        ? "low_confidence"
        : "valid";

    return {
      headingDeg: this.headingDeg,
      frame: this.frame,
      contractHeadingReference: toContractHeadingReference(this.frame),
      headingAccuracyDeg: this.accuracyDeg,
      confidence,
      source: this.source,
      status,
      isStationary: this.isStationary,
      magneticInterference: this.magneticInterference,
      verticalPoseFallback: this.verticalPoseFallback,
      timestampMs,
    };
  }
}
