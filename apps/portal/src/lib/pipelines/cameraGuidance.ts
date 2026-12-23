/**
 * Pipeline 4: Live Camera AR Guidance Math
 *
 * Computes facility-frame bearings, relative turn arrow angles against device
 * compass heading, and step-by-step instructions for camera-based indoor walking.
 */

import type { NavNode } from "../../../../../contracts/ts/index.ts";
import type { ComputedRoute } from "../router.ts";

export interface CameraGuidanceStep {
  stepIndex: number;
  totalSteps: number;
  fromNode: NavNode;
  toNode: NavNode;
  distanceM: number;
  remainingTotalM: number;
  targetBearingDeg: number;
  relativeArrowDeg: number;
  isFloorChange: boolean;
  floorChangeDirection: "up" | "down" | null;
  turnLabel: string;
  instruction: string;
  pairedActionSuppressed: boolean;
}

/** Bearing in degrees CW from facility +Y (North-aligned reference axis). */
export function computeSegmentBearingDeg(from: NavNode, to: NavNode): number {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return 0;
  const rad = Math.atan2(dx, dy);
  return ((rad * 180) / Math.PI + 360) % 360;
}

/** Signed relative angle in [-180, +180]: 0 = straight, +90 = right, -90 = left. */
export function computeRelativeArrowDeg(
  targetBearingDeg: number,
  deviceHeadingDeg: number
): number {
  let diff = ((targetBearingDeg - deviceHeadingDeg + 540) % 360) - 180;
  if (diff === -180) diff = 180;
  return Number(diff.toFixed(1));
}

export function classifyTurnLabel(relativeArrowDeg: number): string {
  const abs = Math.abs(relativeArrowDeg);
  if (abs <= 22) return "Walk Straight";
  if (abs <= 65) return relativeArrowDeg > 0 ? "Bear Right" : "Bear Left";
  if (abs <= 125) return relativeArrowDeg > 0 ? "Turn Right" : "Turn Left";
  return "Turn Around";
}

const CARDINALS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const;
export function bearingToCardinal(deg: number): string {
  const norm = ((deg % 360) + 360) % 360;
  return CARDINALS[Math.round(norm / 45) % 8]!;
}

export function buildCameraGuidanceStep(
  route: ComputedRoute | null,
  stepIndex: number,
  deviceHeadingDeg: number
): CameraGuidanceStep | null {
  if (!route || !route.found || route.nodes.length < 2) return null;
  const totalSteps = route.nodes.length - 1;
  const idx = Math.max(0, Math.min(totalSteps - 1, stepIndex));
  const fromNode = route.nodes[idx]!;
  const toNode = route.nodes[idx + 1]!;
  const stepMeta = route.steps[idx];
  const isFloorChange = fromNode.floor_id !== toNode.floor_id;
  const floorChangeDirection = isFloorChange
    ? toNode.z_m >= fromNode.z_m
      ? "up"
      : "down"
    : null;
  const targetBearingDeg = isFloorChange
    ? deviceHeadingDeg
    : computeSegmentBearingDeg(fromNode, toNode);
  const prevFrom = idx > 0 ? route.nodes[idx - 1] : undefined;
  const prevStepMeta = idx > 0 ? route.steps[idx - 1] : undefined;
  const prevWasFloorChange = Boolean(prevFrom && prevFrom.floor_id !== fromNode.floor_id);
  const rawRelativeArrowDeg = isFloorChange
    ? 0
    : computeRelativeArrowDeg(targetBearingDeg, deviceHeadingDeg);
  // Never instruct a visitor to "Turn Around" immediately after taking stairs/elevator/ramp!
  const suppressPostTransitionTurnaround =
    !isFloorChange && prevWasFloorChange && Math.abs(rawRelativeArrowDeg) > 125;
  const relativeArrowDeg = suppressPostTransitionTurnaround ? 0 : rawRelativeArrowDeg;
  const prevModeLabel =
    prevStepMeta?.mode === "elevator"
      ? "Elevator"
      : prevStepMeta?.mode === "ramp"
        ? "Ramp"
        : prevStepMeta?.mode === "escalator"
          ? "Escalator"
          : "Stairs";
  const distanceM = stepMeta?.distanceM ?? Math.hypot(toNode.x - fromNode.x, toNode.y - fromNode.y);
  const remainingTotalM = route.steps
    .slice(idx)
    .reduce((sum, s) => sum + s.distanceM, 0);

  return {
    stepIndex: idx,
    totalSteps,
    fromNode,
    toNode,
    distanceM: Number(distanceM.toFixed(1)),
    remainingTotalM: Number(remainingTotalM.toFixed(1)),
    targetBearingDeg: Number(targetBearingDeg.toFixed(1)),
    relativeArrowDeg,
    isFloorChange,
    floorChangeDirection,
    turnLabel: isFloorChange
      ? floorChangeDirection === "up"
        ? "Take Stairs UP"
        : "Take Stairs DOWN"
      : suppressPostTransitionTurnaround
        ? `Exit ${prevModeLabel} Forward`
        : classifyTurnLabel(relativeArrowDeg),
    instruction: suppressPostTransitionTurnaround
      ? `Exit the ${prevModeLabel.toLowerCase()} and continue forward toward ${toNode.label ?? "the corridor"}.`
      : (stepMeta?.instruction ??
        (toNode.label ? `Proceed to ${toNode.label}` : `Proceed ${distanceM.toFixed(1)} m`)),
    pairedActionSuppressed: suppressPostTransitionTurnaround,
  };
}
