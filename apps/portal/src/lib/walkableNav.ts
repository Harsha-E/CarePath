/**
 * Walkable free-space grid & obstacle-avoiding A* pathfinder for 2.5D indoor floors.
 *
 * Separates walkable corridors/open areas from blocked rooms, courtyards, and walls.
 * Inspired by open-source grid A* + string-pulling (PathFinding.js / Recast corridor clearance):
 * - 8-directional A* with strict no-corner-cutting across blocked cells.
 * - Optional wall clearance cost so paths hug corridor centerlines instead of walls.
 * - Line-of-sight string-pulling that only simplifies segments staying 100% in walkable space.
 */

import type { Floor, Point2D, Space } from "../../../../contracts/ts/index.ts";

export interface WalkableGrid {
  minX: number;
  minY: number;
  resolutionM: number;
  cols: number;
  rows: number;
  /** 1 = walkable, 0 = blocked (room interior, courtyard, wall, out of bounds) */
  walkable: Uint8Array;
  /** Extra traversal penalty (0 = clear center, >0 = near wall) */
  wallPenalty: Float32Array;
}

const WALKABLE_SPACE_TYPES = new Set<Space["type"]>(["corridor", "lobby", "waiting"]);

function pointInRing(x: number, y: number, ring: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersect =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInSpace(x: number, y: number, space: Space): boolean {
  const outer = space.polygon[0];
  if (!outer || outer.length < 3) return false;
  if (!pointInRing(x, y, outer)) return false;
  if (space.holes) {
    for (const hole of space.holes) {
      if (hole.length >= 3 && pointInRing(x, y, hole)) return false;
    }
  }
  return true;
}

function distToSegmentSq(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq < 1e-12) {
    const dx = px - ax;
    const dy = py - ay;
    return dx * dx + dy * dy;
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
  const cx = ax + t * abx;
  const cy = ay + t * aby;
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy;
}

export function gridIndex(grid: WalkableGrid, cx: number, cy: number): number {
  return cy * grid.cols + cx;
}

export function worldToGrid(grid: WalkableGrid, p: Point2D): [number, number] {
  const cx = Math.max(0, Math.min(grid.cols - 1, Math.floor((p[0] - grid.minX) / grid.resolutionM)));
  const cy = Math.max(0, Math.min(grid.rows - 1, Math.floor((p[1] - grid.minY) / grid.resolutionM)));
  return [cx, cy];
}

export function gridToWorld(grid: WalkableGrid, cx: number, cy: number): Point2D {
  return [
    Number((grid.minX + (cx + 0.5) * grid.resolutionM).toFixed(3)),
    Number((grid.minY + (cy + 0.5) * grid.resolutionM).toFixed(3)),
  ];
}

export function isCellWalkable(grid: WalkableGrid, cx: number, cy: number): boolean {
  if (cx < 0 || cy < 0 || cx >= grid.cols || cy >= grid.rows) return false;
  return grid.walkable[gridIndex(grid, cx, cy)] === 1;
}

/**
 * Build a walkable-vs-blocked occupancy grid for a floor.
 * Any non-corridor space (rooms, courtyards, restricted, restrooms, service, stairwells)
 * is marked BLOCKED so corridor routes strictly stay inside open walkable hallways.
 */
export function buildWalkableGrid(
  floor: Floor,
  resolutionM = 0.5,
  blockedSpaceIds?: Set<string>
): WalkableGrid {
  const { min_x, min_y, max_x, max_y } = floor.bounds_m;
  const cols = Math.max(1, Math.ceil((max_x - min_x) / resolutionM));
  const rows = Math.max(1, Math.ceil((max_y - min_y) / resolutionM));
  const walkable = new Uint8Array(cols * rows);
  const wallPenalty = new Float32Array(cols * rows);

  // Separate corridor/walkable bounds from blocked rooms/courtyards
  const blockedSpaces = floor.spaces.filter((sp) => {
    if (blockedSpaceIds?.has(sp.id)) return true;
    // Keep explicit corridor spaces walkable; block rooms, courtyards, labs, offices, stairs, service, restrooms
    return sp.type !== "corridor" && !WALKABLE_SPACE_TYPES.has(sp.type);
  });
  // Also block lobby/waiting rooms that are enclosed rooms (e.g. 601 Auditorium, 721 Conference Hall)
  const enclosedLobbies = floor.spaces.filter(
    (sp) =>
      (sp.type === "lobby" || sp.type === "waiting") &&
      floor.openings.some((o) => o.connects_space_ids.includes(sp.id))
  );
  const allBlocked = [...blockedSpaces, ...enclosedLobbies];

  // Corridor envelope: union of corridor polygons (fallback to full floor bounds if none)
  const corridors = floor.spaces.filter((sp) => sp.type === "corridor");

  for (let cy = 0; cy < rows; cy++) {
    const wy = min_y + (cy + 0.5) * resolutionM;
    for (let cx = 0; cx < cols; cx++) {
      const wx = min_x + (cx + 0.5) * resolutionM;
      const idx = cy * cols + cx;

      // Default walkable if inside building floor bounds and not inside any blocked room/courtyard
      const insideFloor = wx >= min_x + 0.15 && wx <= max_x - 0.15 && wy >= min_y + 0.15 && wy <= max_y - 0.15;
      if (!insideFloor) continue;

      let blocked = false;
      for (const sp of allBlocked) {
        if (pointInSpace(wx, wy, sp)) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;

      // Prefer cells inside explicit corridors if corridors are defined
      if (corridors.length > 0) {
        const inCorr = corridors.some((c) => pointInSpace(wx, wy, c));
        walkable[idx] = 1;
        if (!inCorr) {
          // Still walkable (e.g., side passage between rooms), slightly penalized vs main corridor
          wallPenalty[idx] = 0.35;
        }
      } else {
        walkable[idx] = 1;
      }
    }
  }

  // Mark explicit walls as blocked (small radius so narrow doorways aren't swallowed)
  for (const wall of floor.walls) {
    if (wall.centerline.length < 2) continue;
    const rad = Math.max(0.18, wall.thickness_m * 0.5);
    const radSq = rad * rad;
    for (let s = 0; s < wall.centerline.length - 1; s++) {
      const [ax, ay] = wall.centerline[s];
      const [bx, by] = wall.centerline[s + 1];
      const segMinX = Math.max(0, Math.floor((Math.min(ax, bx) - rad - min_x) / resolutionM));
      const segMaxX = Math.min(cols - 1, Math.ceil((Math.max(ax, bx) + rad - min_x) / resolutionM));
      const segMinY = Math.max(0, Math.floor((Math.min(ay, by) - rad - min_y) / resolutionM));
      const segMaxY = Math.min(rows - 1, Math.ceil((Math.max(ay, by) + rad - min_y) / resolutionM));
      for (let cy = segMinY; cy <= segMaxY; cy++) {
        const wy = min_y + (cy + 0.5) * resolutionM;
        for (let cx = segMinX; cx <= segMaxX; cx++) {
          const wx = min_x + (cx + 0.5) * resolutionM;
          if (distToSegmentSq(wx, wy, ax, ay, bx, by) <= radSq) {
            walkable[cy * cols + cx] = 0;
          }
        }
      }
    }
  }

  // Carve doorway openings so doors are always reachable portals
  for (const op of floor.openings) {
    const [dx, dy] = op.center;
    const carveR = Math.max(0.65, op.width_m * 0.55);
    const cMinX = Math.max(0, Math.floor((dx - carveR - min_x) / resolutionM));
    const cMaxX = Math.min(cols - 1, Math.ceil((dx + carveR - min_x) / resolutionM));
    const cMinY = Math.max(0, Math.floor((dy - carveR - min_y) / resolutionM));
    const cMaxY = Math.min(rows - 1, Math.ceil((dy + carveR - min_y) / resolutionM));
    for (let cy = cMinY; cy <= cMaxY; cy++) {
      for (let cx = cMinX; cx <= cMaxX; cx++) {
        walkable[cy * cols + cx] = 1;
      }
    }
  }

  // Add subtle wall-clearance penalty so A* naturally prefers the middle of corridors
  const grid: WalkableGrid = { minX: min_x, minY: min_y, resolutionM, cols, rows, walkable, wallPenalty };
  for (let cy = 1; cy < rows - 1; cy++) {
    for (let cx = 1; cx < cols - 1; cx++) {
      const idx = cy * cols + cx;
      if (walkable[idx] !== 1) continue;
      let nearBlocked = false;
      for (let dy = -1; dy <= 1 && !nearBlocked; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (walkable[(cy + dy) * cols + (cx + dx)] === 0) {
            nearBlocked = true;
            break;
          }
        }
      }
      if (nearBlocked) wallPenalty[idx] += 0.25;
    }
  }

  return grid;
}

/**
 * Find the nearest walkable cell to a world point (BFS ring search).
 */
export function snapToNearestWalkable(grid: WalkableGrid, p: Point2D, maxRadiusCells = 8): [number, number] | null {
  const [sx, sy] = worldToGrid(grid, p);
  if (isCellWalkable(grid, sx, sy)) return [sx, sy];

  for (let r = 1; r <= maxRadiusCells; r++) {
    let best: [number, number] | null = null;
    let bestDist = Infinity;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
        const cx = sx + dx;
        const cy = sy + dy;
        if (!isCellWalkable(grid, cx, cy)) continue;
        const d = dx * dx + dy * dy;
        if (d < bestDist) {
          bestDist = d;
          best = [cx, cy];
        }
      }
    }
    if (best) return best;
  }
  return null;
}

/**
 * Check if a straight line between two world points stays 100% inside walkable space.
 */
export function hasWalkableLineOfSight(grid: WalkableGrid, a: Point2D, b: Point2D): boolean {
  const dist = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const step = Math.max(0.15, grid.resolutionM * 0.45);
  const steps = Math.max(1, Math.ceil(dist / step));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = a[0] + (b[0] - a[0]) * t;
    const y = a[1] + (b[1] - a[1]) * t;
    const [cx, cy] = worldToGrid(grid, [x, y]);
    if (!isCellWalkable(grid, cx, cy)) return false;
  }
  return true;
}

/**
 * Simplify a dense grid path using greedy line-of-sight string-pulling.
 * Never removes a bend if the shortcut would touch a blocked cell/wall.
 */
export function smoothWalkablePath(grid: WalkableGrid, pts: Point2D[]): Point2D[] {
  if (pts.length <= 2) return pts;
  const out: Point2D[] = [pts[0]];
  let i = 0;
  while (i < pts.length - 1) {
    let furthest = i + 1;
    for (let j = pts.length - 1; j > i + 1; j--) {
      if (hasWalkableLineOfSight(grid, pts[i], pts[j])) {
        furthest = j;
        break;
      }
    }
    out.push(pts[furthest]);
    i = furthest;
  }
  return out;
}

const DIRS: ReadonlyArray<readonly [number, number, number]> = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, Math.SQRT2],
  [1, -1, Math.SQRT2],
  [-1, 1, Math.SQRT2],
  [-1, -1, Math.SQRT2],
];

/**
 * Run 8-directional A* strictly across walkable corridor cells (no diagonal corner cutting).
 * Returns a smoothed polyline of world coordinates [start, ..., goal], or null if unreachable.
 */
export function findWalkablePath2D(
  grid: WalkableGrid,
  startWorld: Point2D,
  goalWorld: Point2D
): Point2D[] | null {
  const startCell = snapToNearestWalkable(grid, startWorld);
  const goalCell = snapToNearestWalkable(grid, goalWorld);
  if (!startCell || !goalCell) return null;

  const [sx, sy] = startCell;
  const [gx, gy] = goalCell;
  if (sx === gx && sy === gy) {
    return [startWorld, goalWorld];
  }

  const total = grid.cols * grid.rows;
  const gScore = new Float32Array(total).fill(Infinity);
  const fScore = new Float32Array(total).fill(Infinity);
  const cameFrom = new Int32Array(total).fill(-1);
  const closed = new Uint8Array(total);
  const inOpen = new Uint8Array(total);
  const openList: number[] = [];

  const startIdx = gridIndex(grid, sx, sy);
  const goalIdx = gridIndex(grid, gx, gy);

  const octile = (cx: number, cy: number): number => {
    const dx = Math.abs(gx - cx);
    const dy = Math.abs(gy - cy);
    return Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy);
  };

  gScore[startIdx] = 0;
  fScore[startIdx] = octile(sx, sy);
  openList.push(startIdx);
  inOpen[startIdx] = 1;

  while (openList.length > 0) {
    // Pop lowest fScore (small indoor grid ~8k cells → simple linear scan is <1ms)
    let bestPos = 0;
    let current = openList[0];
    let bestF = fScore[current];
    for (let i = 1; i < openList.length; i++) {
      const idx = openList[i];
      if (fScore[idx] < bestF) {
        bestF = fScore[idx];
        current = idx;
        bestPos = i;
      }
    }

    if (current === goalIdx) {
      const raw: Point2D[] = [];
      let cur = current;
      while (cur !== -1) {
        const cx = cur % grid.cols;
        const cy = Math.floor(cur / grid.cols);
        raw.push(gridToWorld(grid, cx, cy));
        cur = cameFrom[cur];
      }
      raw.reverse();
      // Only snap endpoints to exact world coords when the step stays 100% in walkable space
      if (raw.length > 1 && hasWalkableLineOfSight(grid, startWorld, raw[1])) {
        raw[0] = startWorld;
      }
      if (raw.length > 1 && hasWalkableLineOfSight(grid, raw[raw.length - 2], goalWorld)) {
        raw[raw.length - 1] = goalWorld;
      }
      return smoothWalkablePath(grid, raw);
    }

    openList[bestPos] = openList[openList.length - 1];
    openList.pop();
    inOpen[current] = 0;
    closed[current] = 1;

    const cx = current % grid.cols;
    const cy = Math.floor(current / grid.cols);

    for (const [dx, dy, cost] of DIRS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (!isCellWalkable(grid, nx, ny)) continue;
      // Strict no-corner-cutting: diagonal move requires both cardinal neighbors to be walkable
      if (dx !== 0 && dy !== 0) {
        if (!isCellWalkable(grid, cx + dx, cy) || !isCellWalkable(grid, cx, cy + dy)) {
          continue;
        }
      }
      const nIdx = gridIndex(grid, nx, ny);
      if (closed[nIdx]) continue;

      const tentativeG = gScore[current] + cost + grid.wallPenalty[nIdx];
      if (tentativeG < gScore[nIdx]) {
        cameFrom[nIdx] = current;
        gScore[nIdx] = tentativeG;
        fScore[nIdx] = tentativeG + octile(nx, ny);
        if (!inOpen[nIdx]) {
          openList.push(nIdx);
          inOpen[nIdx] = 1;
        }
      }
    }
  }

  return null;
}

export function polylineLengthM(pts: Point2D[]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) {
    len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }
  return Number(len.toFixed(2));
}
