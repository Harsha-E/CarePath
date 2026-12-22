/**
 * CarePath CP-2 HeadingEngine orchestrator.
 * Platform-independent pure TypeScript: consumes SensorFrameSource, FacilityOrientationContext,
 * and VerifiedQrHeadingPrior (zero dependency on CP-1 internals). Emits HeadingEstimate only.
 */

import { convertQrFacingToVisitorHeading } from "./angles.ts";
import { remapScreenAngle, SensorCalibrationState } from "./calibration.ts";
import { DEFAULT_UNCALIBRATED_CP2_CONFIG, mergeCp2Config, type Cp2Config } from "./config.ts";
import { CarePathCp2Error } from "./errors.ts";
import { alignHeadingObservation } from "./frameAligner.ts";
import { AdaptiveComplementaryHeadingFilter } from "./headingFusion.ts";
import type {
  FacilityOrientationContext,
  HeadingDiagnosticEvent,
  HeadingEstimate,
  HeadingFusionFilter,
  HeadingObservation,
  RawSensorSample,
  SensorFrameSource,
  VerifiedQrHeadingPrior,
} from "./types.ts";

export interface HeadingEngineOptions {
  config?: Parameters<typeof mergeCp2Config>[0];
  filter?: HeadingFusionFilter;
  orientation?: FacilityOrientationContext | null;
  nowMs?: () => number;
}

export class HeadingEngine {
  private readonly config: Cp2Config;
  private readonly calibration: SensorCalibrationState;
  private readonly filter: HeadingFusionFilter;
  private readonly nowMs: () => number;
  private readonly estimateListeners = new Set<(estimate: HeadingEstimate) => void>();
  private readonly diagnosticListeners = new Set<(event: HeadingDiagnosticEvent) => void>();

  private orientation: FacilityOrientationContext | null;
  private activeSource: SensorFrameSource | null = null;
  private lastTimestampMs: number | null = null;
  private currentEstimate: HeadingEstimate | null = null;
  private sequence = 0;

  constructor(options: HeadingEngineOptions = {}) {
    this.config = options.config ? mergeCp2Config(options.config) : DEFAULT_UNCALIBRATED_CP2_CONFIG;
    this.calibration = new SensorCalibrationState(this.config);
    this.filter = options.filter ?? new AdaptiveComplementaryHeadingFilter(this.config);
    this.orientation = options.orientation ?? null;
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  getConfig(): Cp2Config {
    return this.config;
  }

  getCurrentHeading(): HeadingEstimate | null {
    return this.currentEstimate;
  }

  subscribe(listener: (estimate: HeadingEstimate) => void): () => void {
    this.estimateListeners.add(listener);
    return () => {
      this.estimateListeners.delete(listener);
    };
  }

  subscribeDiagnostics(listener: (event: HeadingDiagnosticEvent) => void): () => void {
    this.diagnosticListeners.add(listener);
    return () => {
      this.diagnosticListeners.delete(listener);
    };
  }

  setOrientationContext(orientation: FacilityOrientationContext | null): void {
    this.orientation = orientation;
    if (
      orientation?.northOffsetVerified &&
      orientation.trueNorthOffsetDeg !== null &&
      this.filter.activeFrame === "device_relative" &&
      this.currentEstimate?.headingDeg === null
    ) {
      this.filter.resetToFrame("facility", null, null);
    }
  }

  async attachAndStart(source: SensorFrameSource): Promise<void> {
    this.stop();
    this.activeSource = source;
    await source.start(
      (sample) => this.processSample(sample),
      (error) => {
        this.emitDiagnostic({
          code: "SENSOR_ERROR",
          message: error.message,
          timestampMs: this.nowMs(),
        });
      }
    );
  }

  stop(): void {
    if (this.activeSource) {
      this.activeSource.stop();
      this.activeSource = null;
    }
  }

  reset(): void {
    this.calibration.reset();
    this.filter.resetToFrame("device_relative", null, null);
    this.lastTimestampMs = null;
    this.currentEstimate = null;
    this.sequence = 0;
  }

  /**
   * Apply a verified QR anchor heading prior.
   * Establishes 'facility' frame independently of building.north_offset_verified.
   */
  applyQrHeadingPrior(prior: VerifiedQrHeadingPrior): HeadingEstimate {
    const now = this.nowMs();
    const prov = prior.provenance;

    if (
      !prov ||
      prov.source !== "cp1_resolved_anchor" ||
      prov.anchorVerified !== true ||
      (prov.resolutionStatus !== "tracking" && prov.resolutionStatus !== "low_confidence")
    ) {
      this.emitDiagnostic({
        code: "QR_PRIOR_REJECTED",
        message: "Rejected QR heading prior without valid verified CP-1 provenance",
        timestampMs: now,
      });
      throw new CarePathCp2Error("INVALID_QR_PRIOR", "Invalid or unverified QR prior provenance");
    }

    if (this.orientation && prov.buildingId !== this.orientation.buildingId) {
      this.emitDiagnostic({
        code: "QR_PRIOR_REJECTED",
        message: `QR prior building '${prov.buildingId}' does not match active '${this.orientation.buildingId}'`,
        timestampMs: now,
      });
      throw new CarePathCp2Error(
        "QR_PRIOR_BUILDING_MISMATCH",
        `QR prior building '${prov.buildingId}' mismatches active building '${this.orientation.buildingId}'`
      );
    }

    if (
      !Number.isFinite(prior.facingHeadingDeg) ||
      prior.facingHeadingDeg < 0 ||
      prior.facingHeadingDeg >= 360
    ) {
      throw new CarePathCp2Error(
        "INVALID_QR_PRIOR",
        `facingHeadingDeg must be finite in [0, 360), got ${String(prior.facingHeadingDeg)}`
      );
    }

    if (!Number.isInteger(prior.scannedAtMs) || prior.scannedAtMs <= 0) {
      throw new CarePathCp2Error("INVALID_QR_PRIOR", "scannedAtMs must be a positive UTC integer");
    }

    if (prior.scannedAtMs > now + this.config.qrPrior.maxClockSkewMs) {
      throw new CarePathCp2Error("QR_PRIOR_FUTURE_TIMESTAMP", "QR prior timestamp is too far in the future");
    }

    if (now - prior.scannedAtMs > this.config.qrPrior.maxPriorAgeMs) {
      throw new CarePathCp2Error("QR_PRIOR_STALE", "QR prior timestamp exceeded maxPriorAgeMs");
    }

    const visitorDeg = convertQrFacingToVisitorHeading(prior.facingHeadingDeg);
    this.filter.applyQrPrior(visitorDeg, {
      wasStationary: prior.wasStationary ?? this.calibration.getIsStationary(),
      cameraAngleUncertaintyDeg: prior.cameraAngleUncertaintyDeg ?? null,
      surveyUncertaintyDeg: prior.surveyUncertaintyDeg ?? null,
    });

    this.emitDiagnostic({
      code: "QR_PRIOR_APPLIED",
      message: `Applied verified QR prior '${prov.anchorId}' -> facility heading`,
      timestampMs: prior.scannedAtMs,
    });

    return this.emitEstimate(prior.scannedAtMs);
  }

  /**
   * Process one normalized RawSensorSample through validation, 3D calibration,
   * frame alignment, and heading fusion.
   */
  processSample(sample: RawSensorSample): HeadingEstimate {
    if (!Number.isFinite(sample.timestampMs) || sample.timestampMs < 0) {
      this.emitDiagnostic({
        code: "DROPPED_INVALID_SAMPLE",
        message: "Dropped sample with invalid timestampMs",
        timestampMs: this.nowMs(),
      });
      return this.currentEstimate ?? this.emitEstimate(this.nowMs());
    }

    // Reject non-monotonic timestamps cleanly.
    if (this.lastTimestampMs !== null && sample.timestampMs <= this.lastTimestampMs) {
      this.emitDiagnostic({
        code: "DROPPED_INVALID_SAMPLE",
        message: "Dropped non-monotonic sample timestamp",
        timestampMs: sample.timestampMs,
      });
      return this.currentEstimate ?? this.emitEstimate(sample.timestampMs);
    }

    let dtSec: number | null = null;
    let isGap = false;
    if (this.lastTimestampMs !== null) {
      const rawDt = (sample.timestampMs - this.lastTimestampMs) / 1000;
      if (rawDt > this.config.sampling.maxDtSec) {
        isGap = true;
        this.filter.applyGapPenalty(rawDt);
        this.emitDiagnostic({
          code: "STREAM_GAP",
          message: `Sensor stream gap of ${rawDt.toFixed(3)}s; skipped gyro integration`,
          timestampMs: sample.timestampMs,
        });
      } else if (rawDt >= this.config.sampling.minDtSec) {
        dtSec = rawDt;
      }
    }
    this.lastTimestampMs = sample.timestampMs;

    // Prevent double screen rotation if adapter already remapped device axes.
    const shouldRemap = !sample.screenRemapped;
    const remap = (v: typeof sample.accelWithGravity) =>
      v && shouldRemap ? remapScreenAngle(v, sample.screenAngleDeg) : v;

    const accelRemapped = remap(sample.accelWithGravity);
    const linearRemapped = remap(sample.linearAccel);
    const gyroRemapped = remap(sample.gyroRadPerSec);
    const magRemapped = remap(sample.magUt);

    this.calibration.updateAccel(accelRemapped, linearRemapped, gyroRemapped, isGap ? null : dtSec);
    this.filter.setStationary(this.calibration.getIsStationary());

    // 1. Gyro prediction (skipped across stream gaps).
    if (gyroRemapped && dtSec !== null && !isGap) {
      const yawRateCw = this.calibration.extractYawRateCwDegPerSec(gyroRemapped);
      if (yawRateCw !== null) {
        this.filter.predictGyro(yawRateCw, dtSec);
      }
    }

    // 2. Magnetometer / tilt-compensated azimuth observation.
    let candidateObs: HeadingObservation | null = null;
    if (magRemapped) {
      const az = this.calibration.computeMagneticAzimuth(
        magRemapped,
        sample.magAccuracy,
        sample.timestampMs
      );
      this.filter.setMagneticInterference(this.calibration.getMagneticInterference());
      if (az) {
        this.filter.setVerticalPoseFallback(az.verticalPoseFallback);
        if (az.degeneratePose) {
          this.emitDiagnostic({
            code: "DEGENERATE_POSE_BLEND",
            message: "Skipped magnetic update due to degenerate blended forward vector",
            timestampMs: sample.timestampMs,
          });
        } else {
          if (az.poseTransitionPenaltyDeg > 0) {
            this.filter.applyPoseTransitionPenalty(az.poseTransitionPenaltyDeg);
          }
          candidateObs = {
            deg: az.deg,
            frame: "magnetic_north",
            accuracyDeg: az.accuracyDeg,
            source: "mag_only",
          };
        }
      } else if (this.calibration.getMagneticInterference()) {
        this.emitDiagnostic({
          code: "MAG_INTERFERENCE",
          message: "Rejected magnetometer sample due to interference or low accuracy",
          timestampMs: sample.timestampMs,
        });
      }
    }

    // 3. Fallback to explicit OS-fused heading if raw mag didn't yield an observation.
    if (!candidateObs && sample.osHeading && Number.isFinite(sample.osHeading.deg)) {
      candidateObs = {
        deg: sample.osHeading.deg,
        frame: sample.osHeading.frame,
        accuracyDeg: sample.osHeading.accuracyDeg ?? 25.0,
        source: "os_heading",
      };
    }

    // 4. Single frame-alignment gate (prevents double-offset & unverified compass fusion).
    if (candidateObs) {
      const aligned = alignHeadingObservation(
        candidateObs,
        this.filter.activeFrame,
        this.orientation,
        sample.timestampMs
      );
      if (aligned.diagnostic) {
        this.emitDiagnostic(aligned.diagnostic);
      }
      if (aligned.observation) {
        this.filter.updateObservation(aligned.observation);
      }
    }

    return this.emitEstimate(sample.timestampMs);
  }

  private emitEstimate(timestampMs: number): HeadingEstimate {
    const estimate: HeadingEstimate = {
      ...this.filter.getEstimate(timestampMs),
      sequence: this.sequence++,
    };
    this.currentEstimate = estimate;
    for (const listener of this.estimateListeners) {
      listener(estimate);
    }
    return estimate;
  }

  private emitDiagnostic(event: HeadingDiagnosticEvent): void {
    for (const listener of this.diagnosticListeners) {
      listener(event);
    }
  }
}
