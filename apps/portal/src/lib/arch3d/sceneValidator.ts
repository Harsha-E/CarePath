/**
 * Dedicated 3D Scene & Furniture Validator.
 * Separates:
 * - geometry errors
 * - furniture placement warnings
 * - visual-quality warnings
 * - human-review requirements
 */

import type { FacilityModel, Floor } from "../../../../../contracts/ts/index.ts";
import { assetAabb, assetInsideSpace, rectsOverlap } from "./placementEngine.ts";
import type { PlacedAsset, SceneValidationIssue } from "./types.ts";

export function validateFloorScene(
  floor: Floor,
  assets: PlacedAsset[],
  placementIssues: SceneValidationIssue[]
): SceneValidationIssue[] {
  const issues: SceneValidationIssue[] = [...placementIssues];
  const spaceMap = new Map(floor.spaces.map((s) => [s.id, s]));

  // Geometry checks
  if (floor.spaces.length === 0) {
    issues.push({
      id: `geom_empty_${floor.id}`,
      severity: "error",
      kind: "geometry",
      code: "MISSING_FLOOR_SPACES",
      message: `Floor "${floor.floor_label}" has no extracted space polygons.`,
      floorId: floor.id,
      entityId: floor.id,
    });
  }

  for (const space of floor.spaces) {
    const ring = space.polygon[0];
    if (!ring || ring.length < 3) {
      issues.push({
        id: `geom_poly_${space.id}`,
        severity: "error",
        kind: "geometry",
        code: "INVALID_SPACE_POLYGON",
        message: `Space "${space.name}" has fewer than 3 perimeter vertices.`,
        floorId: floor.id,
        entityId: space.id,
      });
    }
  }

  // Floor-level furniture checks (skip surface-mounted accessories)
  const floorAssets = assets.filter((a) => a.floorId === floor.id && a.zOffsetM <= 0.05);

  for (const asset of floorAssets) {
    if (asset.widthM <= 0 || asset.depthM <= 0 || asset.heightM <= 0) {
      issues.push({
        id: `dim_${asset.id}`,
        severity: "error",
        kind: "geometry",
        code: "INVALID_ASSET_DIMENSIONS",
        message: `Asset "${asset.label}" has non-positive metric dimensions.`,
        floorId: floor.id,
        entityId: asset.id,
      });
    }

    const space = spaceMap.get(asset.spaceId);
    if (space && !assetInsideSpace(asset.x, asset.y, asset.widthM, asset.depthM, asset.rotationRad, space, 0.0)) {
      issues.push({
        id: `oob_${asset.id}`,
        severity: "warning",
        kind: "placement",
        code: "ASSET_OUTSIDE_ROOM",
        message: `"${asset.label}" extends outside "${space.name}" boundary.`,
        floorId: floor.id,
        entityId: asset.id,
      });
    }

    // Doorway obstruction check
    const aBox = assetAabb(asset);
    for (const opn of floor.openings) {
      const half = Math.max(0.55, opn.width_m * 0.55);
      const doorBox = {
        minX: opn.center[0] - half,
        minY: opn.center[1] - half,
        maxX: opn.center[0] + half,
        maxY: opn.center[1] + half,
      };
      if (rectsOverlap(aBox, doorBox, 0)) {
        issues.push({
          id: `door_blk_${asset.id}_${opn.id}`,
          severity: "warning",
          kind: "placement",
          code: "DOORWAY_OBSTRUCTION",
          message: `"${asset.label}" encroaches on doorway "${opn.id}".`,
          floorId: floor.id,
          entityId: asset.id,
        });
      }
    }
  }

  // Pairwise furniture collision check
  for (let i = 0; i < floorAssets.length; i++) {
    const a = floorAssets[i];
    const boxA = assetAabb(a);
    for (let j = i + 1; j < floorAssets.length; j++) {
      const b = floorAssets[j];
      if (rectsOverlap(boxA, assetAabb(b), -0.02)) {
        issues.push({
          id: `col_${a.id}_${b.id}`,
          severity: "warning",
          kind: "placement",
          code: "ASSET_COLLISION",
          message: `"${a.label}" overlaps with "${b.label}".`,
          floorId: floor.id,
          entityId: a.id,
        });
      }
    }
  }

  return issues;
}

export function validateFacilityScene(
  facility: FacilityModel,
  assets: PlacedAsset[],
  placementIssues: SceneValidationIssue[]
): SceneValidationIssue[] {
  const all: SceneValidationIssue[] = [];
  for (const bld of facility.buildings) {
    for (const floor of bld.floors) {
      const floorPlacement = placementIssues.filter((i) => i.floorId === floor.id);
      all.push(...validateFloorScene(floor, assets, floorPlacement));
    }
  }
  // Visual check: multi-floor vertical connectors
  for (const vc of facility.vertical_connectors) {
    if (vc.stops.length < 2) {
      all.push({
        id: `vc_single_${vc.id}`,
        severity: "info",
        kind: "visual",
        code: "SINGLE_STOP_CONNECTOR",
        message: `Vertical connector "${vc.name}" only lists ${vc.stops.length} stop.`,
        floorId: vc.stops[0]?.floor_id ?? null,
        entityId: vc.id,
      });
    }
  }
  return all;
}
