/**
 * Authoritative FloorIdentityEngine (Single Floor Authority owned by PositioningSession)
 *
 * Eliminates arbitrary floor defaults (`floors[0]` / `anchors[0]`) and off-by-one
 * confusion by keying every observation strictly on opaque canonical `floor_id`
 * from the active `FacilityModel`.
 *
 * 7-State Floor Transition Machine:
 *   UNCERTAIN -> CONFIRMED -> TRANSITION_SUSPECTED -> CANDIDATE_FLOOR
 *   -> AWAITING_CONFIRMATION -> CONFIRMED_NEW_FLOOR (or back to CONFIRMED)
 *   Tracking loss transitions active states to RECOVERING without inventing a floor.
 */

import type { FacilityModel, Floor, QrAnchorCollection } from "../../../../../contracts/ts/index.ts";

export type FloorMachineState =
  | "CONFIRMED"
  | "TRANSITION_SUSPECTED"
  | "CANDIDATE_FLOOR"
  | "AWAITING_CONFIRMATION"
  | "CONFIRMED_NEW_FLOOR"
  | "UNCERTAIN"
  | "RECOVERING";

export interface FloorRegistryEntry {
  floorId: string;
  floorIndex: number;
  floorLabel: string;
  /** Physical aliases (e.g. ["G", "Ground", "Ground Floor", "1st Level"]). */
  aliases: string[];
  elevationM: number;
  /** Opaque IDs of floors physically connected via stairs/elevators/ramps. */
  connectedFloorIds: string[];
  /** Anchor IDs registered on this floor. */
  anchorIds: string[];
  facilityId: string;
  versionId: string;
}

export interface FloorEvidenceSnapshot {
  state: FloorMachineState;
  confirmedFloorId: string | null;
  candidateFloorId: string | null;
  confidence: number;
  lastTrustedSource: "none" | "qr_anchor" | "user_confirmed";
  lastTrustedAnchorId: string | null;
  lastTransitionReason: string;
  updatedAtMs: number;
  /** Local barometric pressure baseline (hPa) captured on the confirmed floor. */
  baselinePressureHpa: number | null;
  /** Cumulative relative vertical displacement (m) from barometer/ARCore on current leg. */
  relativeDeltaZM: number;
}

function buildAliases(flr: Floor): string[] {
  const lbl = flr.floor_label.trim();
  const out = new Set<string>([lbl, `Floor ${lbl}`]);
  const lower = lbl.toLowerCase();
  if (lower === "g" || lower === "0") {
    out.add("Ground");
    out.add("Ground Floor");
  } else if (lbl === "1") {
    out.add("First Floor");
  } else if (lbl === "2") {
    out.add("Second Floor");
  } else if (lbl === "3") {
    out.add("Third Floor");
  }
  return Array.from(out);
}

export function buildCanonicalFloorRegistry(
  facility: FacilityModel,
  qrAnchors: QrAnchorCollection
): Map<string, FloorRegistryEntry> {
  const registry = new Map<string, FloorRegistryEntry>();
  const allFloors = facility.buildings.flatMap((b) => b.floors);

  // Build adjacency strictly from explicit `vertical_connectors` (never invent stairs/elevators)
  const adjacency = new Map<string, Set<string>>();
  for (const flr of allFloors) adjacency.set(flr.id, new Set());
  for (const vc of facility.vertical_connectors) {
    if (!vc.operational) continue;
    const stopFloorIds = Array.from(new Set(vc.stops.map((s) => s.floor_id)));
    for (const a of stopFloorIds) {
      for (const b of stopFloorIds) {
        if (a !== b) adjacency.get(a)?.add(b);
      }
    }
  }

  for (const flr of allFloors) {
    registry.set(flr.id, {
      floorId: flr.id,
      floorIndex: flr.floor_index,
      floorLabel: flr.floor_label,
      aliases: buildAliases(flr),
      elevationM: flr.elevation_m,
      connectedFloorIds: Array.from(adjacency.get(flr.id) ?? []),
      anchorIds: qrAnchors.anchors.filter((a) => a.floor_id === flr.id).map((a) => a.id),
      facilityId: facility.facility_id,
      versionId: facility.version_id,
    });
  }
  return registry;
}

/** Standard barometric hypsometric approximation near sea level: ~8.43 m per hPa. */
const METERS_PER_HPA = 8.43;

export class FloorIdentityEngine {
  private readonly facilityId: string;
  private readonly versionId: string;
  private readonly registry: Map<string, FloorRegistryEntry>;

  private state: FloorMachineState = "UNCERTAIN";
  private confirmedFloorId: string | null = null;
  private candidateFloorId: string | null = null;
  private confidence = 0;
  private lastTrustedSource: FloorEvidenceSnapshot["lastTrustedSource"] = "none";
  private lastTrustedAnchorId: string | null = null;
  private lastTransitionReason = "awaiting_trusted_evidence";
  private updatedAtMs = 0;

  private lastQrId: string | null = null;
  private lastQrTs = 0;
  private baselinePressureHpa: number | null = null;
  private relativeDeltaZM = 0;
  private baroHits = 0;
  private arCoreHits = 0;
  private disposed = false;

  constructor(facility: FacilityModel, qrAnchors: QrAnchorCollection) {
    this.facilityId = facility.facility_id;
    this.versionId = facility.version_id;
    this.registry = buildCanonicalFloorRegistry(facility, qrAnchors);
    // Intentionally starts in UNCERTAIN (null floor) — NEVER guesses floors[0]!
  }

  getRegistry(): ReadonlyMap<string, FloorRegistryEntry> {
    return this.registry;
  }

  getEntry(floorId: string | null): FloorRegistryEntry | null {
    return floorId ? (this.registry.get(floorId) ?? null) : null;
  }

  getSnapshot(): FloorEvidenceSnapshot {
    return {
      state: this.state,
      confirmedFloorId: this.confirmedFloorId,
      candidateFloorId: this.candidateFloorId,
      confidence: this.confidence,
      lastTrustedSource: this.lastTrustedSource,
      lastTrustedAnchorId: this.lastTrustedAnchorId,
      lastTransitionReason: this.lastTransitionReason,
      updatedAtMs: this.updatedAtMs,
      baselinePressureHpa: this.baselinePressureHpa,
      relativeDeltaZM: Number(this.relativeDeltaZM.toFixed(2)),
    };
  }

  /**
   * Apply a validated QR anchor observation.
   * Rejects mismatched facility/version, unknown floor IDs, and duplicate scans within 3 s.
   */
  applyQrEvidence(params: {
    facilityId: string;
    versionId: string;
    floorId: string;
    anchorId: string;
    verified: boolean;
    timestampMs: number;
  }): { accepted: boolean; reason: string } {
    if (this.disposed) return { accepted: false, reason: "SESSION_DISPOSED" };
    if (params.facilityId !== this.facilityId) {
      return { accepted: false, reason: "FACILITY_MISMATCH" };
    }
    if (params.versionId !== this.versionId) {
      return { accepted: false, reason: "VERSION_MISMATCH" };
    }
    if (!this.registry.has(params.floorId)) {
      return { accepted: false, reason: "UNKNOWN_FLOOR_ID" };
    }
    if (this.lastQrId === params.anchorId && params.timestampMs - this.lastQrTs < 3000) {
      return { accepted: false, reason: "DUPLICATE_QR_SUPPRESSED" };
    }

    const changedFloor = this.confirmedFloorId !== null && this.confirmedFloorId !== params.floorId;
    this.confirmedFloorId = params.floorId;
    this.candidateFloorId = null;
    this.state = changedFloor ? "CONFIRMED_NEW_FLOOR" : "CONFIRMED";
    this.confidence = params.verified ? 0.95 : 0.55;
    this.lastTrustedSource = "qr_anchor";
    this.lastTrustedAnchorId = params.anchorId;
    this.lastTransitionReason = changedFloor ? "qr_confirmed_new_floor" : "qr_confirmed_floor";
    this.updatedAtMs = params.timestampMs;
    this.lastQrId = params.anchorId;
    this.lastQrTs = params.timestampMs;
    this.baselinePressureHpa = null; // Re-baseline pressure on the newly confirmed floor
    this.relativeDeltaZM = 0;
    this.baroHits = 0;
    this.arCoreHits = 0;
    return { accepted: true, reason: this.lastTransitionReason };
  }

  /**
   * Relative barometric pressure reading (hPa).
   * Never maps raw hPa directly to an absolute floor! Requires an established
   * confirmed floor baseline, temporal persistence (>=3 readings), and a
   * physically connected destination floor.
   */
  applyBarometerSample(pressureHpa: number, timestampMs: number): FloorEvidenceSnapshot {
    if (this.disposed || !Number.isFinite(pressureHpa) || pressureHpa < 300 || pressureHpa > 1100) {
      return this.getSnapshot();
    }
    if (!this.confirmedFloorId) {
      // Cannot infer absolute floor from raw pressure alone
      return this.getSnapshot();
    }
    if (this.baselinePressureHpa === null) {
      this.baselinePressureHpa = pressureHpa;
      return this.getSnapshot();
    }

    // Lower pressure = higher altitude (positive deltaZ)
    const deltaZ = (this.baselinePressureHpa - pressureHpa) * METERS_PER_HPA;
    this.relativeDeltaZM = deltaZ;
    this.updatedAtMs = timestampMs;

    const currentEntry = this.registry.get(this.confirmedFloorId);
    if (!currentEntry) return this.getSnapshot();

    // Ignore minor weather / HVAC pressure fluctuations (< 2.2 m)
    if (Math.abs(deltaZ) < 2.2) {
      this.baroHits = 0;
      if (this.state === "TRANSITION_SUSPECTED" || this.state === "CANDIDATE_FLOOR") {
        this.state = "CONFIRMED";
        this.candidateFloorId = null;
        this.lastTransitionReason = "baro_returned_to_baseline";
      }
      return this.getSnapshot();
    }

    this.baroHits += 1;
    // Pick closest connected floor matching the elevation delta direction
    const targetElev = currentEntry.elevationM + deltaZ;
    let bestFloor: FloorRegistryEntry | null = null;
    let bestDiff = Infinity;
    for (const cid of currentEntry.connectedFloorIds) {
      const cEntry = this.registry.get(cid);
      if (!cEntry) continue;
      if (deltaZ > 0 && cEntry.elevationM <= currentEntry.elevationM) continue;
      if (deltaZ < 0 && cEntry.elevationM >= currentEntry.elevationM) continue;
      const diff = Math.abs(cEntry.elevationM - targetElev);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestFloor = cEntry;
      }
    }

    if (!bestFloor) return this.getSnapshot();

    this.candidateFloorId = bestFloor.floorId;
    if (this.baroHits === 1) {
      this.state = "TRANSITION_SUSPECTED";
      this.lastTransitionReason = "barometer_delta_suspected";
    } else if (this.baroHits === 2) {
      this.state = "CANDIDATE_FLOOR";
      this.lastTransitionReason = "barometer_candidate_floor";
    } else {
      // Never silently overwrite confirmed floor from barometer alone
      this.state = "AWAITING_CONFIRMATION";
      this.lastTransitionReason = "barometer_sustained_delta";
    }
    return this.getSnapshot();
  }

  /**
   * Relative vertical ARCore tracking displacement (meters) since floor baseline.
   * Requires `trackingState === "tracking"`. Loss moves active state to RECOVERING.
   */
  applyArCoreVerticalDelta(params: {
    trackingState: "tracking" | "limited_motion" | "limited_light" | "paused" | "lost" | "unavailable";
    deltaZM: number;
    timestampMs: number;
  }): FloorEvidenceSnapshot {
    if (this.disposed) return this.getSnapshot();
    if (params.trackingState !== "tracking") {
      if (this.confirmedFloorId && (params.trackingState === "lost" || params.trackingState === "paused")) {
        this.state = "RECOVERING";
        this.lastTransitionReason = "arcore_tracking_lost";
        this.updatedAtMs = params.timestampMs;
      }
      return this.getSnapshot();
    }

    if (!this.confirmedFloorId) return this.getSnapshot();
    this.relativeDeltaZM = params.deltaZM;
    this.updatedAtMs = params.timestampMs;

    // Ignore normal phone height / tilt changes (< 2.5 m)
    if (Math.abs(params.deltaZM) < 2.5) {
      this.arCoreHits = 0;
      if (this.state === "RECOVERING") {
        this.state = "CONFIRMED";
        this.lastTransitionReason = "arcore_recovered";
      }
      return this.getSnapshot();
    }

    this.arCoreHits += 1;
    const currentEntry = this.registry.get(this.confirmedFloorId);
    if (!currentEntry) return this.getSnapshot();
    const targetElev = currentEntry.elevationM + params.deltaZM;
    let bestFloor: FloorRegistryEntry | null = null;
    let bestDiff = Infinity;
    for (const cid of currentEntry.connectedFloorIds) {
      const cEntry = this.registry.get(cid);
      if (!cEntry) continue;
      if (params.deltaZM > 0 && cEntry.elevationM <= currentEntry.elevationM) continue;
      if (params.deltaZM < 0 && cEntry.elevationM >= currentEntry.elevationM) continue;
      const diff = Math.abs(cEntry.elevationM - targetElev);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestFloor = cEntry;
      }
    }
    if (!bestFloor) return this.getSnapshot();

    this.candidateFloorId = bestFloor.floorId;
    this.state = this.arCoreHits >= 2 ? "AWAITING_CONFIRMATION" : "TRANSITION_SUSPECTED";
    this.lastTransitionReason = "arcore_vertical_displacement";
    return this.getSnapshot();
  }

  /**
   * Soft OCR landmark observation on another floor.
   * NEVER silently overrides a confirmed floor — raises AWAITING_CONFIRMATION.
   */
  applyOcrFloorEvidence(floorId: string, ambiguous: boolean, timestampMs: number): FloorEvidenceSnapshot {
    if (this.disposed || ambiguous || !this.registry.has(floorId)) {
      return this.getSnapshot();
    }
    if (this.confirmedFloorId === floorId) {
      return this.getSnapshot();
    }
    this.candidateFloorId = floorId;
    this.state = "AWAITING_CONFIRMATION";
    this.lastTransitionReason = "ocr_landmark_other_floor";
    this.updatedAtMs = timestampMs;
    return this.getSnapshot();
  }

  /** Explicit user floor confirmation (recovery path). */
  confirmByUser(floorId: string, timestampMs: number): boolean {
    if (this.disposed || !this.registry.has(floorId)) return false;
    const changed = this.confirmedFloorId !== null && this.confirmedFloorId !== floorId;
    this.confirmedFloorId = floorId;
    this.candidateFloorId = null;
    this.state = changed ? "CONFIRMED_NEW_FLOOR" : "CONFIRMED";
    this.confidence = 0.85;
    this.lastTrustedSource = "user_confirmed";
    this.lastTransitionReason = "user_confirmed_floor";
    this.updatedAtMs = timestampMs;
    this.baselinePressureHpa = null;
    this.relativeDeltaZM = 0;
    this.baroHits = 0;
    this.arCoreHits = 0;
    return true;
  }

  reset(timestampMs = Date.now()): void {
    this.state = "UNCERTAIN";
    this.confirmedFloorId = null;
    this.candidateFloorId = null;
    this.confidence = 0;
    this.lastTrustedSource = "none";
    this.lastTrustedAnchorId = null;
    this.lastTransitionReason = "reset";
    this.updatedAtMs = timestampMs;
    this.lastQrId = null;
    this.lastQrTs = 0;
    this.baselinePressureHpa = null;
    this.relativeDeltaZM = 0;
    this.baroHits = 0;
    this.arCoreHits = 0;
  }

  dispose(): void {
    this.disposed = true;
    this.reset();
  }
}
