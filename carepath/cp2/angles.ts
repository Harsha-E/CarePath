/**
 * Angle normalization and frame-safe heading helpers.
 * Reuses CP-0 contract helpers (trueHeadingToFacility, visitorHeadingFromQrAnchor) without forking.
 */

import {
  trueHeadingToFacility,
  visitorHeadingFromQrAnchor,
} from "../../contracts/ts/index.ts";
import type { HeadingFrame } from "./types.ts";

export const RAD_TO_DEG = 180 / Math.PI;
export const DEG_TO_RAD = Math.PI / 180;

/** Normalize angle into [0, 360). */
export function norm360(deg: number): number {
  const wrapped = ((deg % 360) + 360) % 360;
  return wrapped === 360 ? 0 : wrapped;
}

/** Shortest signed angle delta (target - current) in [-180, 180). */
export function wrapDeltaDeg(targetDeg: number, currentDeg: number): number {
  return ((targetDeg - currentDeg + 540) % 360) - 180;
}

/** Clamp value to [min, max]. */
export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Smooth Hermite interpolation over [edge0, edge1]. */
export function smoothstep(edge0: number, edge1: number, x: number): number {
  const u = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return u * u * (3 - 2 * u);
}

/** Convert magnetic heading (CW from Magnetic North) to True North using East-positive declination. */
export function magneticToTrueHeading(magneticDeg: number, declinationDeg: number): number {
  return norm360(magneticDeg + declinationDeg);
}

/** Convert True North heading to Facility +Y heading using canonical CP-0 helper. */
export function convertTrueToFacilityHeading(
  trueNorthDeg: number,
  trueNorthOffsetDeg: number
): number {
  return norm360(trueHeadingToFacility(trueNorthDeg, trueNorthOffsetDeg));
}

/** Convert verified QR anchor wall-normal facing direction to expected visitor heading. */
export function convertQrFacingToVisitorHeading(facingHeadingDeg: number): number {
  return norm360(visitorHeadingFromQrAnchor(facingHeadingDeg));
}

/** Map CP-2 internal HeadingFrame to CP-0 PositionEstimate.heading_reference. */
export function toContractHeadingReference(
  frame: HeadingFrame
): "facility" | "true_north" | "relative" {
  if (frame === "facility") return "facility";
  if (frame === "true_north") return "true_north";
  return "relative";
}
