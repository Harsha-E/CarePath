/**
 * Pure architectural geometry math for wall-opening carving and exterior window bays.
 * Ensures doors and openings create genuine physical wall gaps instead of overlapping solid walls.
 */

import type { Opening, Wall } from "../../../../../contracts/ts/index.ts";
import type { WallSegmentSpan } from "./types.ts";

export interface SplitWallResult {
  spans: WallSegmentSpan[];
  matchedOpeningIds: string[];
}

/**
 * Project openings onto a wall centerline segment (x1,y1)->(x2,y2) and split it
 * into solid and opening spans so the opening is physically carved out of the wall.
 */
export function splitWallSegmentForOpenings(
  wallId: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  wallThicknessM: number,
  openings: Opening[],
  defaultOpeningHeightM = 2.12
): SplitWallResult {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 0.05) return { spans: [], matchedOpeningIds: [] };

  const ux = dx / len;
  const uy = dy / len;
  const snapTol = Math.max(0.42, wallThicknessM * 2.2);

  const intervals: Array<{ start: number; end: number; openingId: string; heightM: number }> = [];
  const matchedOpeningIds: string[] = [];

  for (const opn of openings) {
    // Explicit wall_id match always allowed within generous tolerance; otherwise require tight proximity + alignment.
    const explicitMatch = opn.wall_id != null && opn.wall_id === wallId;
    const ox = opn.center[0] - x1;
    const oy = opn.center[1] - y1;
    const along = ox * ux + oy * uy;
    const perp = Math.abs(-ox * uy + oy * ux);

    if (perp > (explicitMatch ? snapTol * 1.5 : snapTol)) continue;
    if (along < -opn.width_m * 0.4 || along > len + opn.width_m * 0.4) continue;

    const halfW = Math.max(0.3, opn.width_m / 2);
    const start = Math.max(0, along - halfW);
    const end = Math.min(len, along + halfW);
    if (end - start < 0.25) continue;

    intervals.push({
      start,
      end,
      openingId: opn.id,
      heightM: defaultOpeningHeightM,
    });
    matchedOpeningIds.push(opn.id);
  }

  if (intervals.length === 0) {
    return {
      spans: [{ startDistM: 0, endDistM: len, kind: "solid" }],
      matchedOpeningIds: [],
    };
  }

  intervals.sort((a, b) => a.start - b.start);

  const spans: WallSegmentSpan[] = [];
  let cursor = 0;

  for (const iv of intervals) {
    const start = Math.max(cursor, iv.start);
    if (start - cursor > 0.04) {
      spans.push({ startDistM: cursor, endDistM: start, kind: "solid" });
    }
    if (iv.end > start + 0.04) {
      spans.push({
        startDistM: start,
        endDistM: iv.end,
        kind: "opening",
        openingId: iv.openingId,
        openingHeightM: iv.heightM,
      });
      cursor = iv.end;
    }
  }

  if (len - cursor > 0.04) {
    spans.push({ startDistM: cursor, endDistM: len, kind: "solid" });
  }

  return { spans, matchedOpeningIds };
}

export interface WindowBay {
  startDistM: number;
  endDistM: number;
  sillHeightM: number;
  headHeightM: number;
}

/**
 * Compute evenly spaced architectural window bays along an exterior solid wall span.
 * Marked as presentation glazing — never modifies canonical CAD/nav contracts.
 */
export function computeExteriorWindowBays(
  spanLenM: number,
  wallHeightM: number,
  isExterior: boolean
): WindowBay[] {
  if (!isExterior || spanLenM < 2.0 || wallHeightM < 1.8) return [];
  const sillHeightM = 0.82;
  const headHeightM = Math.min(wallHeightM - 0.24, 2.18);
  if (headHeightM - sillHeightM < 0.65) return [];

  const edgeMargin = 0.55;
  const usableLen = spanLenM - edgeMargin * 2;
  if (usableLen < 0.85) return [];

  const gap = 0.85;
  const targetBay = 1.85;
  // Distribute windows across the entire exterior facade instead of capping at 4 in the middle.
  const bayCount = Math.min(
    28,
    Math.max(1, Math.floor((usableLen + gap) / (targetBay + gap)))
  );
  const bayWidth = Math.min(2.1, (usableLen - (bayCount - 1) * gap) / bayCount);
  if (bayWidth < 0.85) return [];

  const totalSpan = bayCount * bayWidth + (bayCount - 1) * gap;
  let cursor = (spanLenM - totalSpan) / 2;
  const bays: WindowBay[] = [];
  for (let i = 0; i < bayCount; i++) {
    bays.push({
      startDistM: cursor,
      endDistM: cursor + bayWidth,
      sillHeightM,
      headHeightM,
    });
    cursor += bayWidth + gap;
  }
  return bays;
}

export function isWallExterior(wall: Wall): boolean {
  return Boolean(wall.is_exterior);
}
