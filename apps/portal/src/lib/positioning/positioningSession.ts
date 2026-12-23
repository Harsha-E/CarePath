/**
 * Single PositioningSession State Owner
 *
 * Fuses QR relocalization, Adaptive PDR, Heading alignment, Visual Room-Sign OCR
 * calibration, FloorTransitionMachine, MapMatcher, and DynamicObstacleTracker into
 * ONE normalized `UnifiedPositionEstimate` stream consumed by the portal.
 */

import type { FacilityModel, Floor, QrAnchorCollection } from "../../../../../contracts/ts/index.ts";
import { resolvePortalQrAnchor } from "../pipelines/positioningBridge.ts";
import { AdaptivePdrEngine } from "./adaptivePdr.ts";
import { FloorIdentityEngine, type FloorEvidenceSnapshot } from "./floorIdentityEngine.ts";
import { matchPositionToFloor } from "./mapMatcher.ts";
import { matchRoomSignsFromOcr } from "./roomSignCalibrator.ts";
import { DynamicObstacleTracker, type ObstacleObservation } from "./sceneObstacles.ts";
import type {
  SensorStatus,
  UnifiedPositionEstimate,
  VisualTrackingStatus,
} from "./types.ts";

export interface PositioningSessionOptions {
  facility: FacilityModel;
  qrAnchors: QrAnchorCollection;
  sessionId?: string;
  allowUnverifiedQrInStudio?: boolean;
}

export class PositioningSession {
  private readonly sessionId: string;
  private readonly facility: FacilityModel;
  private readonly qrAnchors: QrAnchorCollection;
  private readonly allowUnverifiedQrInStudio: boolean;

  private readonly pdr = new AdaptivePdrEngine();
  private readonly floorEngine: FloorIdentityEngine;
  private readonly obstacles = new DynamicObstacleTracker();
  private readonly listeners = new Set<(est: UnifiedPositionEstimate) => void>();
  private lifecycleState: UnifiedPositionEstimate["lifecycleState"] = "idle";

  private estimate: UnifiedPositionEstimate;

  private static readonly DEFAULT_COV: UnifiedPositionEstimate["covariance3x3"] = [
    999, 0, 0,
    0, 999, 0,
    0, 0, Math.PI * Math.PI,
  ];

  constructor(options: PositioningSessionOptions) {
    this.sessionId = options.sessionId ?? `pos_${Date.now()}`;
    this.facility = options.facility;
    this.qrAnchors = options.qrAnchors;
    this.allowUnverifiedQrInStudio = Boolean(options.allowUnverifiedQrInStudio);
    this.floorEngine = new FloorIdentityEngine(options.facility, options.qrAnchors);

    this.estimate = {
      sessionId: this.sessionId,
      lifecycleState: "idle",
      facilityId: options.facility.facility_id,
      publishedBundleVersion: options.facility.version_id,
      floorId: null,
      rawX: null,
      rawY: null,
      x: null,
      y: null,
      zM: null,
      headingDeg: null,
      headingReference: "relative",
      positionUncertaintyM: 999,
      headingUncertaintyDeg: 180,
      covariance3x3: [...PositioningSession.DEFAULT_COV] as UnifiedPositionEstimate["covariance3x3"],
      confidence: 0,
      source: "unknown",
      positioningMode: "lost",
      sourceContributions: { qrWeight: 0, pdrWeight: 0, vioWeight: 0, roomSignWeight: 0 },
      lastTrustedAnchorId: null,
      visualTrackingStatus: "unavailable",
      sensorStatus: "unavailable",
      floorTransitionStatus: "stable",
      candidateFloorId: null,
      mapMatchingStatus: "unconstrained_no_floor",
      timestampMs: Date.now(),
    };
  }

  start(): void {
    if (this.lifecycleState === "disposed") return;
    this.lifecycleState = "running";
    this.estimate = { ...this.estimate, lifecycleState: "running", timestampMs: Date.now() };
    this.emit();
  }

  pause(): void {
    if (this.lifecycleState !== "running") return;
    this.lifecycleState = "paused";
    this.estimate = { ...this.estimate, lifecycleState: "paused", timestampMs: Date.now() };
    this.emit();
  }

  resume(): void {
    if (this.lifecycleState !== "paused") return;
    this.lifecycleState = "running";
    this.estimate = { ...this.estimate, lifecycleState: "running", timestampMs: Date.now() };
    this.emit();
  }

  reset(timestampMs = Date.now()): void {
    if (this.lifecycleState === "disposed") return;
    this.pdr.reset();
    this.obstacles.clear();
    this.floorEngine.reset(timestampMs);
    this.estimate = {
      ...this.estimate,
      floorId: null,
      rawX: null,
      rawY: null,
      x: null,
      y: null,
      zM: null,
      headingDeg: null,
      headingReference: "relative",
      positionUncertaintyM: 999,
      headingUncertaintyDeg: 180,
      covariance3x3: [...PositioningSession.DEFAULT_COV] as UnifiedPositionEstimate["covariance3x3"],
      confidence: 0,
      source: "unknown",
      positioningMode: "lost",
      sourceContributions: { qrWeight: 0, pdrWeight: 0, vioWeight: 0, roomSignWeight: 0 },
      lastTrustedAnchorId: null,
      floorTransitionStatus: "stable",
      candidateFloorId: null,
      mapMatchingStatus: "unconstrained_no_floor",
      timestampMs,
    };
    this.emit();
  }

  dispose(): void {
    this.lifecycleState = "disposed";
    this.estimate = { ...this.estimate, lifecycleState: "disposed", timestampMs: Date.now() };
    this.pdr.reset();
    this.obstacles.clear();
    this.floorEngine.dispose();
    this.listeners.clear();
  }

  private mapFloorState(snap: FloorEvidenceSnapshot): UnifiedPositionEstimate["floorTransitionStatus"] {
    switch (snap.state) {
      case "CONFIRMED":
      case "CONFIRMED_NEW_FLOOR":
        return "confirmed";
      case "AWAITING_CONFIRMATION":
        return "awaiting_confirmation";
      case "TRANSITION_SUSPECTED":
      case "CANDIDATE_FLOOR":
        return "candidate";
      default:
        return "stable";
    }
  }

  getFloorIdentitySnapshot(): FloorEvidenceSnapshot {
    return this.floorEngine.getSnapshot();
  }

  applyBarometerSample(pressureHpa: number, timestampMs = Date.now()): FloorEvidenceSnapshot {
    if (this.lifecycleState !== "running") return this.floorEngine.getSnapshot();
    const snap = this.floorEngine.applyBarometerSample(pressureHpa, timestampMs);
    this.estimate = {
      ...this.estimate,
      floorId: snap.confirmedFloorId,
      floorTransitionStatus: this.mapFloorState(snap),
      candidateFloorId: snap.candidateFloorId,
      timestampMs,
    };
    this.emit();
    return snap;
  }

  applyArCoreVerticalDelta(params: {
    trackingState: "tracking" | "limited_motion" | "limited_light" | "paused" | "lost" | "unavailable";
    deltaZM: number;
    timestampMs?: number;
  }): FloorEvidenceSnapshot {
    if (this.lifecycleState !== "running") return this.floorEngine.getSnapshot();
    const ts = params.timestampMs ?? Date.now();
    const snap = this.floorEngine.applyArCoreVerticalDelta({
      trackingState: params.trackingState,
      deltaZM: params.deltaZM,
      timestampMs: ts,
    });
    this.estimate = {
      ...this.estimate,
      floorId: snap.confirmedFloorId,
      floorTransitionStatus: this.mapFloorState(snap),
      candidateFloorId: snap.candidateFloorId,
      timestampMs: ts,
    };
    this.emit();
    return snap;
  }

  getPdrSummary() {
    return this.pdr.getSummary();
  }

  resetPdr(): void {
    this.pdr.reset();
  }

  getNonSpatialWarnings(floorId?: string, nowMs = Date.now()) {
    return this.obstacles.getNonSpatialWarnings(floorId ?? this.estimate.floorId ?? undefined, nowMs);
  }

  private getFloor(floorId: string | null): Floor | null {
    if (!floorId) return null;
    for (const b of this.facility.buildings) {
      const f = b.floors.find((flr) => flr.id === floorId);
      if (f) return f;
    }
    return null;
  }

  private emit(): void {
    const snapshot = { ...this.estimate, sourceContributions: { ...this.estimate.sourceContributions } };
    for (const l of this.listeners) l(snapshot);
  }

  subscribe(listener: (est: UnifiedPositionEstimate) => void): () => void {
    this.listeners.add(listener);
    listener({ ...this.estimate, sourceContributions: { ...this.estimate.sourceContributions } });
    return () => this.listeners.delete(listener);
  }

  getEstimate(): UnifiedPositionEstimate {
    return { ...this.estimate, sourceContributions: { ...this.estimate.sourceContributions } };
  }

  /** Authoritative QR scan relocalization (fail-closed — never falls back to anchors[0]). */
  applyQrScan(scannedCode: string, timestampMs = Date.now()): { ok: boolean; reason: string } {
    const res = resolvePortalQrAnchor({
      facilityId: this.facility.facility_id,
      bundleVersionId: this.facility.version_id,
      qrAnchors: this.qrAnchors,
      scannedCode,
      allowUnverifiedInStudio: this.allowUnverifiedQrInStudio,
    });
    if (!res.ok || !res.anchor) {
      return { ok: false, reason: res.estimate.reason };
    }

    const a = res.anchor;
    const flrRes = this.floorEngine.applyQrEvidence({
      facilityId: this.facility.facility_id,
      versionId: this.facility.version_id,
      floorId: a.floor_id,
      anchorId: a.id,
      verified: a.verified,
      timestampMs,
    });
    if (!flrRes.accepted) {
      return { ok: false, reason: flrRes.reason };
    }
    this.pdr.reset();
    const flrSnap = this.floorEngine.getSnapshot();

    const posSigma = a.verified ? 1.0 : 3.0;
    const hdgSigmaDeg = a.verified ? 10 : 25;
    const hdgSigmaRad = (hdgSigmaDeg * Math.PI) / 180;
    this.estimate = {
      ...this.estimate,
      floorId: flrSnap.confirmedFloorId,
      rawX: a.position.x,
      rawY: a.position.y,
      x: a.position.x,
      y: a.position.y,
      zM: a.position.z_m,
      headingDeg: res.estimate.headingDeg,
      headingReference: "facility",
      positionUncertaintyM: posSigma,
      headingUncertaintyDeg: hdgSigmaDeg,
      covariance3x3: [
        posSigma * posSigma, 0, 0,
        0, posSigma * posSigma, 0,
        0, 0, hdgSigmaRad * hdgSigmaRad,
      ],
      confidence: res.estimate.confidence,
      source: "qr_anchor",
      positioningMode: "qr_only",
      sourceContributions: { qrWeight: 1, pdrWeight: 0, vioWeight: 0, roomSignWeight: 0 },
      lastTrustedAnchorId: a.id,
      floorTransitionStatus: this.mapFloorState(flrSnap),
      candidateFloorId: flrSnap.candidateFloorId,
      mapMatchingStatus: "inside_walkable",
      timestampMs,
    };
    this.emit();
    return { ok: true, reason: res.estimate.reason };
  }

  /** Explicitly confirm a floor change (e.g. user tapped "I am on Floor 2"). */
  confirmUserFloor(floorId: string, timestampMs = Date.now()): boolean {
    const flr = this.getFloor(floorId);
    if (!flr) return false;
    if (!this.floorEngine.confirmByUser(floorId, timestampMs)) return false;
    const flrSnap = this.floorEngine.getSnapshot();
    this.estimate = {
      ...this.estimate,
      floorId: flrSnap.confirmedFloorId,
      zM: flr.elevation_m,
      floorTransitionStatus: this.mapFloorState(flrSnap),
      candidateFloorId: null,
      timestampMs,
    };
    this.emit();
    return true;
  }

  /** Update heading (deg CW from Facility +Y) from fused sensors / CP-2. */
  updateHeading(
    headingDeg: number,
    uncertaintyDeg = 18,
    reference: "facility" | "true_north" | "relative" = "facility",
    timestampMs = Date.now()
  ): void {
    if (this.lifecycleState !== "running") return;
    if (!Number.isFinite(headingDeg) || !Number.isFinite(uncertaintyDeg)) return;
    const norm = ((headingDeg % 360) + 360) % 360;
    const safeUncDeg = Math.max(2, Math.min(180, uncertaintyDeg));
    const safeUncRad = (safeUncDeg * Math.PI) / 180;
    const cov = [...this.estimate.covariance3x3] as UnifiedPositionEstimate["covariance3x3"];
    // Keep covariance[2,2] synchronized with the reported heading uncertainty
    cov[8] = safeUncRad * safeUncRad;
    this.estimate = {
      ...this.estimate,
      headingDeg: Number(norm.toFixed(1)),
      headingUncertaintyDeg: Number(safeUncDeg.toFixed(1)),
      headingReference: reference,
      covariance3x3: cov,
      sensorStatus: "active",
      timestampMs,
    };
    this.emit();
  }

  /** Feed one raw accelerometer sample into adaptive PDR + map matching. */
  processAccelSample(ax: number, ay: number, az: number, timestampMs = Date.now()): boolean {
    if (this.lifecycleState !== "running") return false;
    const step = this.pdr.processSample(ax, ay, az, timestampMs);
    if (!step) return false;
    if (this.estimate.x === null || this.estimate.y === null || this.estimate.headingDeg === null) {
      return true;
    }

    const rad = (this.estimate.headingDeg * Math.PI) / 180;
    // Facility frame: 0° = +Y (North), 90° = +X (East)
    const candX = Number((this.estimate.x + Math.sin(rad) * step.strideM).toFixed(3));
    const candY = Number((this.estimate.y + Math.cos(rad) * step.strideM).toFixed(3));

    const floor = this.getFloor(this.estimate.floorId);
    const matched = matchPositionToFloor({
      floor,
      prevX: this.estimate.x,
      prevY: this.estimate.y,
      candidateX: candX,
      candidateY: candY,
    });

    // 3x3 Jacobian covariance propagation for [x, y, heading_rad]:
    // F = [[1, 0, s*cos(h)], [0, 1, -s*sin(h)], [0, 0, 1]]
    // Captures heading uncertainty leaking directly into (x, y) cross-covariance!
    const [p00, p01, p02, p10, p11, p12, p20, p21, p22] = this.estimate.covariance3x3;
    const f02 = step.strideM * Math.cos(rad);
    const f12 = -step.strideM * Math.sin(rad);
    const growth = this.pdr.getUncertaintyGrowthM(step.strideM, step.confidence);
    const qPos = growth * growth;
    const qHdg = Math.pow((2.0 * Math.PI) / 180, 2); // ~2° gyro drift per step

    // FP = F * P
    const fp00 = p00 + f02 * p20;
    const fp01 = p01 + f02 * p21;
    const fp02 = p02 + f02 * p22;
    const fp10 = p10 + f12 * p20;
    const fp11 = p11 + f12 * p21;
    const fp12 = p12 + f12 * p22;

    // P_next = FP * F^T + Q (symmetrized to guard against floating-point drift)
    const n00 = Math.min(625, Math.max(0, fp00 + fp02 * f02 + qPos));
    const n11 = Math.min(625, Math.max(0, fp11 + fp12 * f12 + qPos));
    const n22 = Math.min(Math.PI * Math.PI, Math.max(0, p22 + qHdg));
    const n01 = 0.5 * ((fp01 + fp02 * f12) + (fp10 + fp12 * f02));
    const n02 = 0.5 * (fp02 + (p20 + p22 * f02));
    const n12 = 0.5 * (fp12 + (p21 + p22 * f12));

    const nextUnc = Number(Math.min(25, Math.sqrt(Math.max(n00, n11))).toFixed(2));
    const nextHdgUncDeg = Number(Math.min(180, (Math.sqrt(n22) * 180) / Math.PI).toFixed(1));

    this.estimate = {
      ...this.estimate,
      rawX: matched.rawX,
      rawY: matched.rawY,
      x: matched.x,
      y: matched.y,
      positionUncertaintyM: nextUnc,
      headingUncertaintyDeg: nextHdgUncDeg,
      covariance3x3: [n00, n01, n02, n01, n11, n12, n02, n12, n22],
      confidence: Number(Math.max(0.2, Math.min(0.95, 1 / (1 + nextUnc * 0.12))).toFixed(2)),
      source: "pdr_fused",
      positioningMode: "qr_pdr",
      sourceContributions: { qrWeight: 0.35, pdrWeight: 0.65, vioWeight: 0, roomSignWeight: 0 },
      sensorStatus: "active",
      mapMatchingStatus: matched.status,
      timestampMs,
    };
    this.emit();
    return true;
  }

  /**
   * Soft visual calibration from room-number plaques spotted in camera OCR.
   * - Cross-floor signs NEVER silently flip floors — they raise a confirmation candidate.
   * - Landmark-only matches (unverified sign or missing camera pose) NEVER overwrite (x, y)
   *   and NEVER artificially shrink position uncertainty.
   * - Verified, posed metric sign matches fuse via inverse-variance weighting.
   */
  applyRoomSignOcr(
    rawOcrText: string,
    ocrConfidence = 0.72,
    timestampMs = Date.now(),
    hasValidCameraPose = false
  ): {
    matchedCodes: string[];
    crossFloorCandidateId: string | null;
    appliedMetricUpdate: boolean;
  } {
    const matches = matchRoomSignsFromOcr({
      facility: this.facility,
      rawOcrText,
      currentFloorId: this.estimate.floorId,
      expectedBundleVersionId: this.facility.version_id,
      hasValidCameraPose,
      ocrConfidence,
    });
    if (matches.length === 0) {
      return { matchedCodes: [], crossFloorCandidateId: null, appliedMetricUpdate: false };
    }

    const cross = matches.find((m) => m.crossFloorMismatch);
    if (cross) {
      const flrSnap = this.floorEngine.applyOcrFloorEvidence(
        cross.floorId,
        cross.ambiguousMatches > 1,
        timestampMs
      );
      this.estimate = {
        ...this.estimate,
        floorTransitionStatus: this.mapFloorState(flrSnap),
        candidateFloorId: flrSnap.candidateFloorId,
        visualTrackingStatus: "tracking",
        timestampMs,
      };
      this.emit();
      return {
        matchedCodes: matches.map((m) => m.normalizedCode),
        crossFloorCandidateId: cross.floorId,
        appliedMetricUpdate: false,
      };
    }

    const best = matches[0];
    // Strict geometric guard: landmark-only observations never fabricate exact coordinates
    if (best.observationKind !== "metric_sign_pose" || best.x === null || best.y === null) {
      this.estimate = {
        ...this.estimate,
        visualTrackingStatus: "tracking",
        timestampMs,
      };
      this.emit();
      return {
        matchedCodes: matches.map((m) => m.normalizedCode),
        crossFloorCandidateId: null,
        appliedMetricUpdate: false,
      };
    }

    // Inverse-variance fusion between prior position estimate and verified metric sign pose
    const priorSigma = Math.max(0.5, this.estimate.positionUncertaintyM);
    const obsSigma = Math.max(1.5, 4.0 * (1 - best.confidence) + 1.5);
    const priorInvVar = 1 / (priorSigma * priorSigma);
    const obsInvVar = 1 / (obsSigma * obsSigma);
    const fusedVar = 1 / (priorInvVar + obsInvVar);
    const wObs = obsInvVar / (priorInvVar + obsInvVar);

    const nextX =
      this.estimate.x === null
        ? best.x
        : Number((this.estimate.x * (1 - wObs) + best.x * wObs).toFixed(3));
    const nextY =
      this.estimate.y === null
        ? best.y
        : Number((this.estimate.y * (1 - wObs) + best.y * wObs).toFixed(3));

    this.estimate = {
      ...this.estimate,
      floorId: best.floorId,
      rawX: best.x,
      rawY: best.y,
      x: nextX,
      y: nextY,
      zM: best.zM,
      positionUncertaintyM: Number(Math.sqrt(fusedVar).toFixed(2)),
      confidence: Number(Math.max(this.estimate.confidence, best.confidence).toFixed(2)),
      positioningMode: "room_sign_assisted",
      sourceContributions: {
        qrWeight: Number(((1 - wObs) * 0.4).toFixed(2)),
        pdrWeight: Number(((1 - wObs) * 0.6).toFixed(2)),
        vioWeight: 0,
        roomSignWeight: Number(wObs.toFixed(2)),
      },
      visualTrackingStatus: "tracking",
      mapMatchingStatus: "inside_walkable",
      timestampMs,
    };
    this.emit();
    return {
      matchedCodes: matches.map((m) => m.normalizedCode),
      crossFloorCandidateId: null,
      appliedMetricUpdate: true,
    };
  }

  ingestObstacle(obs: ObstacleObservation) {
    return this.obstacles.ingest(obs);
  }

  getConfirmedObstacles(nowMs = Date.now()) {
    if (!this.estimate.floorId) return [];
    return this.obstacles.getConfirmed(this.estimate.floorId, nowMs);
  }

  setSensorStatus(status: SensorStatus, timestampMs = Date.now()): void {
    this.estimate = { ...this.estimate, sensorStatus: status, timestampMs };
    this.emit();
  }

  setVisualStatus(status: VisualTrackingStatus, timestampMs = Date.now()): void {
    this.estimate = { ...this.estimate, visualTrackingStatus: status, timestampMs };
    this.emit();
  }
}
