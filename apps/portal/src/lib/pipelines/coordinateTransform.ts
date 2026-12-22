/**
 * Pure, Deterministic Coordinate Transformation Engine
 *
 * Transforms immutable `source_geometry` into the canonical facility metric frame
 * (meters, +Y reference axis) so repeated calibrations are strictly IDEMPOTENT
 * and NEVER double-scale geometry.
 *
 * Physical widths (`opening.width_m`) and wall thicknesses (`wall.thickness_m`)
 * are preserved unchanged because they are expressed in real physical metres.
 */

import type {
  CoordinateTransform,
  Floor,
  GeoReference,
  NavEdge,
  NavNode,
  Point2D,
  QrAnchor,
} from "../../../../../contracts/ts/index.ts";
import { computeEntityGeometryHash } from "./verificationContract.ts";

export interface SourceFloorSnapshot {
  bounds_m: Floor["bounds_m"];
  spaces: Array<{ id: string; polygon: Point2D[][]; label_point: Point2D }>;
  walls: Array<{ id: string; centerline: Point2D[] }>;
  openings: Array<{ id: string; center: Point2D }>;
  pois: Array<{ id: string; position: Point2D }>;
  nav_nodes: Array<{ id: string; x: number; y: number }>;
}

export interface TransformFloorOptions {
  /** Rejects anisotropic scaling (>2% X/Y difference) unless explicitly permitted. */
  allowAnisotropic?: boolean;
  /** Default walking speed (m/s) used when recalculating edge estimated_time_s. */
  walkingSpeedMps?: number;
}

export interface TransformFloorResult {
  floor: Floor;
  navNodes: NavNode[];
  navEdges: NavEdge[];
  qrAnchors: QrAnchor[];
  sourceSnapshot: SourceFloorSnapshot;
  geometryHash: string;
  anisotropicWarning: string | null;
}

function round3(n: number): number {
  return Number(n.toFixed(3));
}

export function captureSourceSnapshot(floor: Floor, navNodes: NavNode[]): SourceFloorSnapshot {
  return {
    bounds_m: { ...floor.bounds_m },
    spaces: floor.spaces.map((s) => ({
      id: s.id,
      polygon: s.polygon.map((ring) => ring.map(([x, y]) => [x, y] as Point2D)),
      label_point: [s.label_point[0], s.label_point[1]],
    })),
    walls: floor.walls.map((w) => ({
      id: w.id,
      centerline: w.centerline.map(([x, y]) => [x, y] as Point2D),
    })),
    openings: floor.openings.map((o) => ({
      id: o.id,
      center: [o.center[0], o.center[1]],
    })),
    pois: floor.pois.map((p) => ({
      id: p.id,
      position: [p.position[0], p.position[1]],
    })),
    nav_nodes: navNodes
      .filter((n) => n.floor_id === floor.id)
      .map((n) => ({ id: n.id, x: n.x, y: n.y })),
  };
}

export function applyTransformPoint(pt: Point2D, t: CoordinateTransform): Point2D {
  const rad = (t.rotation_deg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const sx = pt[0] * t.scale_x;
  const sy = pt[1] * t.scale_y;
  return [
    round3(sx * cos - sy * sin + t.translate_x),
    round3(sx * sin + sy * cos + t.translate_y),
  ];
}

export function detectAnisotropicScale(t: CoordinateTransform): string | null {
  const avg = (Math.abs(t.scale_x) + Math.abs(t.scale_y)) / 2;
  if (!(avg > 0)) return "Invalid zero scale factor.";
  const diffRatio = Math.abs(t.scale_x - t.scale_y) / avg;
  if (diffRatio > 0.02) {
    return `Anisotropic scale detected (scale_x=${t.scale_x}, scale_y=${t.scale_y}, diff=${(diffRatio * 100).toFixed(1)}%).`;
  }
  return null;
}

/**
 * Pure, idempotent transform from `sourceSnapshot` into canonical metric coordinates.
 * Always recomputes from `sourceSnapshot` — NEVER from already-transformed coordinates.
 */
export function transformFloorFromSource(
  floor: Floor,
  allNavNodes: NavNode[],
  allNavEdges: NavEdge[],
  allQrAnchors: QrAnchor[],
  nextTransform: CoordinateTransform,
  existingSnapshot?: SourceFloorSnapshot,
  options: TransformFloorOptions = {}
): TransformFloorResult {
  if (!(nextTransform.scale_x > 0) || !(nextTransform.scale_y > 0)) {
    throw new Error("Scale factors must be strictly positive.");
  }

  const anisotropicWarning = detectAnisotropicScale(nextTransform);
  if (anisotropicWarning && !options.allowAnisotropic) {
    throw new Error(`${anisotropicWarning} Set allowAnisotropic: true to apply explicitly.`);
  }

  const sourceSnapshot = existingSnapshot ?? captureSourceSnapshot(floor, allNavNodes);
  const walkSpeed = options.walkingSpeedMps ?? 1.25;

  const srcSpaceMap = new Map(sourceSnapshot.spaces.map((s) => [s.id, s]));
  const srcWallMap = new Map(sourceSnapshot.walls.map((w) => [w.id, w]));
  const srcOpeningMap = new Map(sourceSnapshot.openings.map((o) => [o.id, o]));
  const srcPoiMap = new Map(sourceSnapshot.pois.map((p) => [p.id, p]));
  const srcNodeMap = new Map(sourceSnapshot.nav_nodes.map((n) => [n.id, n]));

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const track = ([x, y]: Point2D) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };

  const spaces = floor.spaces.map((s) => {
    const src = srcSpaceMap.get(s.id);
    if (!src) return s;
    const polygon = src.polygon.map((ring) =>
      ring.map((pt) => {
        const tp = applyTransformPoint(pt, nextTransform);
        track(tp);
        return tp;
      })
    );
    const label_point = applyTransformPoint(src.label_point, nextTransform);
    return { ...s, polygon, label_point };
  });

  // Preserve physical wall thickness_m unchanged!
  const walls = floor.walls.map((w) => {
    const src = srcWallMap.get(w.id);
    if (!src) return w;
    const centerline = src.centerline.map((pt) => {
      const tp = applyTransformPoint(pt, nextTransform);
      track(tp);
      return tp;
    });
    return { ...w, centerline };
  });

  // Preserve physical opening width_m unchanged!
  const openings = floor.openings.map((o) => {
    const src = srcOpeningMap.get(o.id);
    if (!src) return o;
    return { ...o, center: applyTransformPoint(src.center, nextTransform) };
  });

  const pois = floor.pois.map((p) => {
    const src = srcPoiMap.get(p.id);
    if (!src) return p;
    return { ...p, position: applyTransformPoint(src.position, nextTransform) };
  });

  if (!Number.isFinite(minX)) {
    const c1 = applyTransformPoint([sourceSnapshot.bounds_m.min_x, sourceSnapshot.bounds_m.min_y], nextTransform);
    const c2 = applyTransformPoint([sourceSnapshot.bounds_m.max_x, sourceSnapshot.bounds_m.max_y], nextTransform);
    track(c1);
    track(c2);
  }

  const transformedFloor: Floor = {
    ...floor,
    bounds_m: {
      min_x: round3(minX),
      min_y: round3(minY),
      max_x: round3(maxX),
      max_y: round3(maxY),
    },
    transform: { ...nextTransform },
    spaces,
    walls,
    openings,
    pois,
  };

  const navNodes = allNavNodes.map((n) => {
    if (n.floor_id !== floor.id) return n;
    const src = srcNodeMap.get(n.id);
    if (!src) return n;
    const [tx, ty] = applyTransformPoint([src.x, src.y], nextTransform);
    return { ...n, x: tx, y: ty, z_m: floor.elevation_m };
  });

  const nodeById = new Map(navNodes.map((n) => [n.id, n]));
  const navEdges = allNavEdges.map((e) => {
    const a = nodeById.get(e.from_node_id);
    const b = nodeById.get(e.to_node_id);
    if (!a || !b) return e;
    if (a.floor_id !== floor.id && b.floor_id !== floor.id) return e;
    const dist = round3(Math.hypot(b.x - a.x, b.y - a.y, b.z_m - a.z_m));
    const safeDist = Math.max(0.01, dist);
    return {
      ...e,
      distance_m: safeDist,
      estimated_time_s: Math.max(1, Math.round(safeDist / walkSpeed)),
    };
  });

  // Snap QR anchors directly to their transformed nav_node coordinates (0, 0, 0 delta).
  const qrAnchors = allQrAnchors.map((a) => {
    if (a.floor_id !== floor.id) return a;
    const n = nodeById.get(a.nav_node_id);
    if (!n) return a;
    return {
      ...a,
      position: { x: n.x, y: n.y, z_m: n.z_m },
    };
  });

  const geometryHash = computeEntityGeometryHash({
    bounds: transformedFloor.bounds_m,
    spaces: transformedFloor.spaces.map((s) => [s.id, s.polygon]),
    walls: transformedFloor.walls.map((w) => [w.id, w.centerline]),
  });

  return {
    floor: transformedFloor,
    navNodes,
    navEdges,
    qrAnchors,
    sourceSnapshot,
    geometryHash,
    anisotropicWarning,
  };
}

const EARTH_RADIUS_M = 6_371_000;
const METERS_PER_DEG_LAT = 111_132.0;

/** Haversine great-circle distance in meters between two WGS-84 coordinates. */
export function haversineDistanceM(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

/**
 * Convert local facility meters (x, y) into WGS-84 (lat, lng).
 * Canonical convention: Facility +Y is `trueNorthOffsetDeg` clockwise from True North,
 * Facility +X is 90° clockwise from Facility +Y.
 */
export function facilityMetersToGps(
  x: number,
  y: number,
  geoRef: GeoReference,
  trueNorthOffsetDeg = 0
): { lat: number; lng: number } {
  const theta = (trueNorthOffsetDeg * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const eastM = x * cos + y * sin;
  const northM = -x * sin + y * cos;
  const metersPerDegLng =
    111_320.0 * Math.max(0.01, Math.cos((geoRef.origin_lat * Math.PI) / 180));
  return {
    lat: Number((geoRef.origin_lat + northM / METERS_PER_DEG_LAT).toFixed(6)),
    lng: Number((geoRef.origin_lng + eastM / metersPerDegLng).toFixed(6)),
  };
}

/**
 * Convert visitor phone WGS-84 GPS (lat, lng) into local facility meters (x, y).
 */
export function gpsToFacilityMeters(
  lat: number,
  lng: number,
  geoRef: GeoReference,
  trueNorthOffsetDeg = 0
): { x: number; y: number; distanceFromOriginM: number } {
  const metersPerDegLng =
    111_320.0 * Math.max(0.01, Math.cos((geoRef.origin_lat * Math.PI) / 180));
  const northM = (lat - geoRef.origin_lat) * METERS_PER_DEG_LAT;
  const eastM = (lng - geoRef.origin_lng) * metersPerDegLng;
  const theta = (trueNorthOffsetDeg * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const x = round3(eastM * cos - northM * sin);
  const y = round3(eastM * sin + northM * cos);
  return {
    x,
    y,
    distanceFromOriginM: round3(Math.hypot(eastM, northM)),
  };
}

export interface GpsControlPoint {
  lat: number;
  lng: number;
  localX: number;
  localY: number;
}

export interface TwoPointGpsCalibration {
  originLat: number;
  originLng: number;
  trueNorthOffsetDeg: number;
  scaleFactor: number;
  realDistM: number;
  modelDistM: number;
  realBearingDeg: number;
  modelLocalBearingDeg: number;
}

/**
 * Computes exact building origin (local 0,0), true-north offset (CW from True North to +Y),
 * and uniform metric scale factor from two surveyed GPS control points.
 */
export function computeTwoPointGpsCalibration(
  a: GpsControlPoint,
  b: GpsControlPoint
): TwoPointGpsCalibration {
  const metersPerDegLng =
    111_320.0 * Math.max(0.01, Math.cos((a.lat * Math.PI) / 180));
  const dEast = (b.lng - a.lng) * metersPerDegLng;
  const dNorth = (b.lat - a.lat) * METERS_PER_DEG_LAT;
  const realDistM = Math.hypot(dEast, dNorth);
  const realBearingDeg = ((Math.atan2(dEast, dNorth) * 180) / Math.PI + 360) % 360;

  const dx = b.localX - a.localX;
  const dy = b.localY - a.localY;
  const modelDistM = Math.hypot(dx, dy);
  const modelLocalBearingDeg = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;

  const trueNorthOffsetDeg = (realBearingDeg - modelLocalBearingDeg + 360) % 360;
  const scaleFactor = modelDistM > 1e-6 ? realDistM / modelDistM : 1;

  // Back-project local (0, 0) from control point A using calibrated rotation
  const theta = (trueNorthOffsetDeg * Math.PI) / 180;
  const aEast = a.localX * Math.cos(theta) + a.localY * Math.sin(theta);
  const aNorth = -a.localX * Math.sin(theta) + a.localY * Math.cos(theta);
  const originLat = a.lat - aNorth / METERS_PER_DEG_LAT;
  const originLng = a.lng - aEast / metersPerDegLng;

  return {
    originLat: Number(originLat.toFixed(7)),
    originLng: Number(originLng.toFixed(7)),
    trueNorthOffsetDeg: Number(trueNorthOffsetDeg.toFixed(1)),
    scaleFactor: Number(scaleFactor.toFixed(3)),
    realDistM: Number(realDistM.toFixed(2)),
    modelDistM: Number(modelDistM.toFixed(2)),
    realBearingDeg: Number(realBearingDeg.toFixed(1)),
    modelLocalBearingDeg: Number(modelLocalBearingDeg.toFixed(1)),
  };
}
