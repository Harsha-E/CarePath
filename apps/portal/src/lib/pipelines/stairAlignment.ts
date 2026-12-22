/**
 * Pipeline 2: Stair-Core Multi-Floor Auto-Alignment
 *
 * Aligns a newly added upper floor (e.g. Floor 3) onto an existing lower floor's
 * vertical stair cores using 2D rigid Kabsch/centroid registration without
 * distorting room proportions.
 */

import type { Floor, NavNode } from "../../../../../contracts/ts/index.ts";

export interface StairAnchorPoint {
  spaceId: string;
  name: string;
  x: number;
  y: number;
}

export interface StairAlignmentResult {
  matchedPairs: number;
  tx: number;
  ty: number;
  rotationDeg: number;
  residualM: number;
  aligned: boolean;
}

export function extractStairCores(floor: Floor, navNodes: NavNode[]): StairAnchorPoint[] {
  const stairs = floor.spaces.filter((s) => s.type === "stairwell");
  return stairs.map((s) => {
    const node = navNodes.find((n) => n.floor_id === floor.id && n.space_id === s.id);
    return {
      spaceId: s.id,
      name: s.name,
      x: node ? node.x : s.label_point[0],
      y: node ? node.y : s.label_point[1],
    };
  });
}

function normalizeStairKey(name: string): string {
  const low = name.toLowerCase();
  if (low.includes("west") && low.includes("court")) return "west_courtyard";
  if (low.includes("east") && low.includes("court")) return "east_courtyard";
  if (low.includes("nw") || low.includes("north west") || low.includes("boys")) return "nw";
  return low.replace(/[^a-z0-9]/g, "");
}

/**
 * Computes rigid translation (tx, ty) + rotationDeg so target stair cores
 * stack directly atop reference stair cores.
 */
export function computeStairCoreAlignment(
  referenceFloor: Floor,
  targetFloor: Floor,
  navNodes: NavNode[]
): StairAlignmentResult {
  const refCores = extractStairCores(referenceFloor, navNodes);
  const tgtCores = extractStairCores(targetFloor, navNodes);
  const pairs: Array<{ ref: StairAnchorPoint; tgt: StairAnchorPoint }> = [];

  for (const r of refCores) {
    const key = normalizeStairKey(r.name);
    const match = tgtCores.find((t) => normalizeStairKey(t.name) === key);
    if (match) pairs.push({ ref: r, tgt: match });
  }

  if (pairs.length === 0) {
    return { matchedPairs: 0, tx: 0, ty: 0, rotationDeg: 0, residualM: 0, aligned: false };
  }

  const meanRefX = pairs.reduce((s, p) => s + p.ref.x, 0) / pairs.length;
  const meanRefY = pairs.reduce((s, p) => s + p.ref.y, 0) / pairs.length;
  const meanTgtX = pairs.reduce((s, p) => s + p.tgt.x, 0) / pairs.length;
  const meanTgtY = pairs.reduce((s, p) => s + p.tgt.y, 0) / pairs.length;

  let rotationRad = 0;
  if (pairs.length >= 2) {
    let sinSum = 0;
    let cosSum = 0;
    for (const p of pairs) {
      const rx = p.ref.x - meanRefX;
      const ry = p.ref.y - meanRefY;
      const tx = p.tgt.x - meanTgtX;
      const ty = p.tgt.y - meanTgtY;
      cosSum += tx * rx + ty * ry;
      sinSum += tx * ry - ty * rx;
    }
    rotationRad = Math.atan2(sinSum, cosSum);
  }

  const cos = Math.cos(rotationRad);
  const sin = Math.sin(rotationRad);
  const tx = Number((meanRefX - (cos * meanTgtX - sin * meanTgtY)).toFixed(3));
  const ty = Number((meanRefY - (sin * meanTgtX + cos * meanTgtY)).toFixed(3));

  let errSq = 0;
  for (const p of pairs) {
    const px = cos * p.tgt.x - sin * p.tgt.y + tx;
    const py = sin * p.tgt.x + cos * p.tgt.y + ty;
    errSq += (px - p.ref.x) ** 2 + (py - p.ref.y) ** 2;
  }
  const residualM = Number(Math.sqrt(errSq / pairs.length).toFixed(3));

  return {
    matchedPairs: pairs.length,
    tx,
    ty,
    rotationDeg: Number(((rotationRad * 180) / Math.PI).toFixed(2)),
    residualM,
    aligned: true,
  };
}
