/**
 * Floor Transition State Machine
 *
 * Guarantees CarePath never flips floors from distance or stair-detection alone.
 * A floor change is only confirmed by:
 *   1. A verified QR anchor scan on the target floor, OR
 *   2. Explicit user confirmation (e.g. tapping "I'm on Floor 2"), OR
 *   3. Strong barometer pressure/altitude delta sustained across multiple samples.
 */

import type { FloorTransitionStatus } from "./types.ts";

export interface FloorTransitionState {
  currentFloorId: string | null;
  candidateFloorId: string | null;
  status: FloorTransitionStatus;
  reason: string;
  updatedAtMs: number;
}

export class FloorTransitionMachine {
  private currentFloorId: string | null = null;
  private candidateFloorId: string | null = null;
  private status: FloorTransitionStatus = "stable";
  private reason = "initialized";
  private updatedAtMs = 0;
  private baroCandidateHits = 0;

  constructor(initialFloorId: string | null = null) {
    this.currentFloorId = initialFloorId;
  }

  /** Authoritative reset from a verified QR anchor scan. */
  confirmByQr(floorId: string, timestampMs: number): FloorTransitionState {
    this.currentFloorId = floorId;
    this.candidateFloorId = null;
    this.status = "confirmed";
    this.reason = "qr_anchor_confirmed";
    this.updatedAtMs = timestampMs;
    this.baroCandidateHits = 0;
    return this.getState();
  }

  /** Authoritative confirmation explicitly tapped by the user. */
  confirmByUser(floorId: string, timestampMs: number): FloorTransitionState {
    this.currentFloorId = floorId;
    this.candidateFloorId = null;
    this.status = "confirmed";
    this.reason = "user_confirmed";
    this.updatedAtMs = timestampMs;
    this.baroCandidateHits = 0;
    return this.getState();
  }

  /**
   * Soft evidence from visual room-sign OCR or seeing a staircase.
   * NEVER changes `currentFloorId` automatically — only raises a candidate
   * asking for user/QR confirmation.
   */
  proposeCandidate(
    floorId: string,
    reason: "visual_stair_detected" | "room_sign_other_floor" | "barometer_delta",
    timestampMs: number
  ): FloorTransitionState {
    if (!this.currentFloorId || floorId === this.currentFloorId) {
      return this.getState();
    }
    this.candidateFloorId = floorId;
    this.reason = reason;
    this.updatedAtMs = timestampMs;

    if (reason === "barometer_delta") {
      this.baroCandidateHits += 1;
      if (this.baroCandidateHits >= 3) {
        this.status = "awaiting_confirmation";
      } else {
        this.status = "candidate";
      }
    } else {
      this.status = "awaiting_confirmation";
    }
    return this.getState();
  }

  rejectCandidate(timestampMs: number): FloorTransitionState {
    this.candidateFloorId = null;
    this.status = "stable";
    this.reason = "candidate_rejected";
    this.updatedAtMs = timestampMs;
    this.baroCandidateHits = 0;
    return this.getState();
  }

  getState(): FloorTransitionState {
    return {
      currentFloorId: this.currentFloorId,
      candidateFloorId: this.candidateFloorId,
      status: this.status,
      reason: this.reason,
      updatedAtMs: this.updatedAtMs,
    };
  }
}
