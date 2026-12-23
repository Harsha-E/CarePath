/**
 * Floor-Plan-Aware Map Matcher & Walkable Constraint Filter
 *
 * Inspired by map-aided Particle Filter wall-rejection constraints in APF_PDR
 * and Inside-mApp: prevents estimated positions from jumping through walls into
 * non-walkable regions or unrelated corridors.
 *
 * Safety guarantees:
 * - Distinguishes raw estimate vs map-matched position.
 * - Rejects impossible wall-crossing teleports (> maxStepJumpM without QR reset).
 * - Never blindly snaps a user to a far corridor just because it is closest.
 */

import type { Floor, Point2D, Space } from "../../../../../contracts/ts/index.ts";
import type { MapMatchingStatus } from "./types.ts";

export interface MapMatchResult {
  rawX: number;
  rawY: number;
  x: number;
  y: number;
  status: MapMatchingStatus;
  rejectedReason: string | null;
}

const WALKABLE_TYPES = new Set<Space["type"]>(["corridor", "lobby", "waiting", "stairwell", "ramp", "elevator_shaft"]);

function pointInRing(x: number, y: number, ring: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInSpace(x: number, y: number, sp: Space): boolean {
  const outer = sp.polygon[0];
  if (!outer || outer.length < 3) return false;
  if (!pointInRing(x, y, outer)) return false;
  if (sp.holes) {
    for (const h of sp.holes) {
      if (h.length >= 3 && pointInRing(x, y, h)) return false;
    }
  }
  return true;
}

function closestPointOnSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): Point2D {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq < 1e-12) return [ax, ay];
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
  return [ax + t * abx, ay + t * aby];
}

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const [cx, cy] = closestPointOnSegment(px, py, ax, ay, bx, by);
  return Math.hypot(px - cx, py - cy);
}

/** Check if a straight movement segment crosses any solid floor wall away from a doorway opening. */
function segmentCrossesWall(floor: Floor, a: Point2D, b: Point2D): boolean {
  const [x1, y1] = a;
  const [x2, y2] = b;
  const orient = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) =>
    (qy - py) * (rx - qx) - (qx - px) * (ry - qy);
  const segsIntersect = (p1: Point2D, p2: Point2D, q1: Point2D, q2: Point2D): boolean => {
    const o1 = orient(p1[0], p1[1], p2[0], p2[1], q1[0], q1[1]);
    const o2 = orient(p1[0], p1[1], p2[0], p2[1], q2[0], q2[1]);
    const o3 = orient(q1[0], q1[1], q2[0], q2[1], p1[0], p1[1]);
    const o4 = orient(q1[0], q1[1], q2[0], q2[1], p2[0], p2[1]);
    return o1 * o2 < 0 && o3 * o4 < 0;
  };

  for (const wall of floor.walls) {
    for (let i = 0; i < wall.centerline.length - 1; i++) {
      const w1 = wall.centerline[i];
      const w2 = wall.centerline[i + 1];
      if (!segsIntersect([x1, y1], [x2, y2], w1, w2)) continue;
      // Allow crossing only if an explicit doorway opening lies close to the move segment
      const nearDoor = floor.openings.some(
        (op) => distToSegment(op.center[0], op.center[1], x1, y1, x2, y2) <= Math.max(0.75, op.width_m * 0.65)
      );
      if (!nearDoor) return true;
    }
  }
  return false;
}

/**
 * Constrain a candidate PDR/VIO position against the active floor's geometry.
 */
export function matchPositionToFloor(params: {
  floor: Floor | null;
  prevX: number | null;
  prevY: number | null;
  candidateX: number;
  candidateY: number;
  /** Maximum plausible single-update jump without a QR reset (meters). */
  maxJumpM?: number;
  /** Maximum allowed distance to gently clamp drift back onto a corridor edge (meters). */
  maxSnapDistanceM?: number;
}): MapMatchResult {
  const { floor, prevX, prevY, candidateX, candidateY, maxJumpM = 4.0, maxSnapDistanceM = 1.6 } = params;
  if (!floor) {
    return {
      rawX: candidateX,
      rawY: candidateY,
      x: candidateX,
      y: candidateY,
      status: "unconstrained_no_floor",
      rejectedReason: null,
    };
  }

  // 1. Reject impossible jump or wall-crossing move from previous trusted position
  if (prevX !== null && prevY !== null) {
    const stepDist = Math.hypot(candidateX - prevX, candidateY - prevY);
    if (stepDist > maxJumpM) {
      return {
        rawX: candidateX,
        rawY: candidateY,
        x: prevX,
        y: prevY,
        status: "rejected_wall_jump",
        rejectedReason: `step_exceeds_max_jump_${stepDist.toFixed(2)}m`,
      };
    }
    if (stepDist > 0.25 && segmentCrossesWall(floor, [prevX, prevY], [candidateX, candidateY])) {
      return {
        rawX: candidateX,
        rawY: candidateY,
        x: prevX,
        y: prevY,
        status: "rejected_wall_jump",
        rejectedReason: "wall_intersection_no_doorway",
      };
    }
  }

  // 2. Accept directly if inside any walkable space polygon
  const inWalkable = floor.spaces.some(
    (sp) => sp.is_navigable && WALKABLE_TYPES.has(sp.type) && pointInSpace(candidateX, candidateY, sp)
  );
  if (inWalkable) {
    return {
      rawX: candidateX,
      rawY: candidateY,
      x: candidateX,
      y: candidateY,
      status: "inside_walkable",
      rejectedReason: null,
    };
  }

  // 3. Mild drift correction: clamp onto nearest corridor edge ONLY if within maxSnapDistanceM
  let bestPt: Point2D | null = null;
  let bestDist = Infinity;
  for (const sp of floor.spaces) {
    if (sp.type !== "corridor") continue;
    const outer = sp.polygon[0];
    if (!outer || outer.length < 3) continue;
    for (let i = 0; i < outer.length - 1; i++) {
      const cp = closestPointOnSegment(candidateX, candidateY, outer[i][0], outer[i][1], outer[i + 1][0], outer[i + 1][1]);
      const d = Math.hypot(candidateX - cp[0], candidateY - cp[1]);
      if (d < bestDist) {
        bestDist = d;
        bestPt = cp;
      }
    }
  }

  if (bestPt && bestDist <= maxSnapDistanceM) {
    return {
      rawX: candidateX,
      rawY: candidateY,
      x: Number(bestPt[0].toFixed(3)),
      y: Number(bestPt[1].toFixed(3)),
      status: "clamped_to_corridor",
      rejectedReason: null,
    };
  }

  // Out of bounds / deep inside non-walkable room without crossing through doorway — keep previous trusted point
  if (prevX !== null && prevY !== null) {
    return {
      rawX: candidateX,
      rawY: candidateY,
      x: prevX,
      y: prevY,
      status: "rejected_wall_jump",
      rejectedReason: "outside_walkable_corridor",
    };
  }

  return {
    rawX: candidateX,
    rawY: candidateY,
    x: candidateX,
    y: candidateY,
    status: "inside_walkable",
    rejectedReason: null,
  };
}
