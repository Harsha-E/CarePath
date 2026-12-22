/**
 * Architectural 3D mesh builders derived strictly from canonical Floor geometry:
 * - Polygon-derived floor slabs (preserving irregular perimeters and courtyard holes)
 * - Walls with physically carved door/opening gaps (never overlapping solid walls)
 * - Exterior window bays with sills, mullions, frames, and transmissive glass
 * - Actual staircase risers/treads and glazed elevator shafts with rails & doors
 */

import * as THREE from "three";
import { facilityToThree, type Floor, type Space } from "../../../../../contracts/ts/index.ts";
import type { HospitalMaterialSet } from "../pbrMaterials.ts";
import { computeExteriorWindowBays, splitWallSegmentForOpenings } from "./wallMath.ts";

/** Build a Three.js Shape from a canonical outer ring and optional courtyard holes. */
export function buildSpaceShape(space: Space): THREE.Shape | null {
  const outer = space.polygon[0];
  if (!outer || outer.length < 3) return null;

  const shape = new THREE.Shape();
  outer.forEach(([px, py], i) => {
    if (i === 0) shape.moveTo(px, py);
    else shape.lineTo(px, py);
  });

  if (space.holes) {
    for (const holeRing of space.holes) {
      if (holeRing.length < 3) continue;
      const holePath = new THREE.Path();
      holeRing.forEach(([hx, hy], i) => {
        if (i === 0) holePath.moveTo(hx, hy);
        else holePath.lineTo(hx, hy);
      });
      shape.holes.push(holePath);
    }
  }
  return shape;
}

/**
 * Build a true architectural floor slab from the union bounding envelope of the
 * floor's spaces, preserving actual space shapes rather than assuming a box.
 */
export function buildFloorSlabsGroup(
  floor: Floor,
  elev: number,
  mats: HospitalMaterialSet
): THREE.Group {
  const group = new THREE.Group();
  const slabThickness = 0.24;

  if (floor.spaces.length === 0) {
    const w = Math.max(4, floor.bounds_m.max_x - floor.bounds_m.min_x);
    const h = Math.max(4, floor.bounds_m.max_y - floor.bounds_m.min_y);
    const cx = (floor.bounds_m.min_x + floor.bounds_m.max_x) / 2;
    const cy = (floor.bounds_m.min_y + floor.bounds_m.max_y) / 2;
    const [sx, sy, sz] = facilityToThree(cx, cy, elev - slabThickness / 2);
    const fallback = new THREE.Mesh(new THREE.BoxGeometry(w + 0.6, slabThickness, h + 0.6), mats.floorSlab);
    fallback.position.set(sx, sy, sz);
    fallback.receiveShadow = true;
    fallback.castShadow = true;
    group.add(fallback);
    return group;
  }

  for (const space of floor.spaces) {
    if (space.type === "outdoor") continue;
    const shape = buildSpaceShape(space);
    if (!shape) continue;
    const geom = new THREE.ExtrudeGeometry(shape, {
      depth: slabThickness,
      bevelEnabled: true,
      bevelThickness: 0.025,
      bevelSize: 0.12,
      bevelSegments: 2,
    });
    geom.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(geom, mats.floorSlab);
    mesh.position.y = elev - slabThickness;
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    group.add(mesh);
  }

  return group;
}

/**
 * Build a solid wall box with baseboard, clinical wainscot dado band, and cutaway cap.
 */
function addSolidWallPiece(
  parent: THREE.Group,
  spanLen: number,
  centerAlong: number,
  bottomY: number,
  topY: number,
  thickness: number,
  isExterior: boolean,
  mats: HospitalMaterialSet,
  wallId: string,
  floorId: string,
  includeBaseboard = true,
  includeCap = true
) {
  const height = topY - bottomY;
  if (spanLen < 0.04 || height < 0.04) return;

  const body = new THREE.Mesh(
    new THREE.BoxGeometry(spanLen, height, thickness),
    isExterior ? mats.exteriorWall : mats.interiorWall
  );
  body.position.set(centerAlong, bottomY + height / 2, 0);
  body.castShadow = true;
  body.receiveShadow = true;
  body.userData = {
    selectKind: "wall",
    entityId: wallId,
    floorId,
    dimensions: `${spanLen.toFixed(2)} × ${height.toFixed(2)} × ${thickness.toFixed(2)} m`,
    meta: isExterior ? "Exterior architectural wall" : "Interior partition wall",
  };
  parent.add(body);

  if (includeBaseboard && bottomY < 0.05) {
    const bb = new THREE.Mesh(
      new THREE.BoxGeometry(spanLen + 0.01, 0.14, thickness + 0.026),
      mats.baseboard
    );
    bb.position.set(centerAlong, 0.07, 0);
    parent.add(bb);

    const wHeight = Math.min(0.84, Math.max(0, height - 0.18));
    if (wHeight > 0.12) {
      const dado = new THREE.Mesh(
        new THREE.BoxGeometry(spanLen + 0.008, wHeight, thickness + 0.016),
        mats.wainscot
      );
      dado.position.set(centerAlong, 0.14 + wHeight / 2, 0);
      dado.receiveShadow = true;
      parent.add(dado);
    }
  }

  if (includeCap) {
    const cap = new THREE.Mesh(
      new THREE.BoxGeometry(spanLen + 0.018, 0.08, thickness + 0.022),
      mats.wallCap
    );
    cap.position.set(centerAlong, topY + 0.04, 0);
    cap.receiveShadow = true;
    parent.add(cap);
  }
}

/** Build an exterior window bay with sill, frame, center mullion, and glass panel. */
function addWindowBay(
  parent: THREE.Group,
  startDist: number,
  endDist: number,
  sillY: number,
  headY: number,
  thickness: number,
  mats: HospitalMaterialSet
) {
  const width = endDist - startDist;
  const height = headY - sillY;
  const center = (startDist + endDist) / 2;

  const sill = new THREE.Mesh(
    new THREE.BoxGeometry(width + 0.12, 0.06, thickness + 0.12),
    mats.windowSill
  );
  sill.position.set(center, sillY - 0.02, 0);
  sill.castShadow = true;
  parent.add(sill);

  const glass = new THREE.Mesh(
    new THREE.BoxGeometry(width - 0.08, height - 0.08, 0.04),
    mats.windowGlass
  );
  glass.position.set(center, sillY + height / 2, 0);
  parent.add(glass);

  // Frame perimeter + center mullion
  const frameDepth = thickness * 0.72;
  const topBar = new THREE.Mesh(new THREE.BoxGeometry(width, 0.06, frameDepth), mats.windowFrame);
  topBar.position.set(center, headY - 0.03, 0);
  parent.add(topBar);

  const botBar = new THREE.Mesh(new THREE.BoxGeometry(width, 0.05, frameDepth), mats.windowFrame);
  botBar.position.set(center, sillY + 0.025, 0);
  parent.add(botBar);

  for (const x of [startDist + 0.03, center, endDist - 0.03]) {
    const mullion = new THREE.Mesh(new THREE.BoxGeometry(0.055, height, frameDepth), mats.windowFrame);
    mullion.position.set(x, sillY + height / 2, 0);
    parent.add(mullion);
  }
}

/**
 * Build all walls on a floor with carved openings and optional exterior windows.
 */
export function buildFloorWallsGroup(
  floor: Floor,
  elev: number,
  wallHeight: number,
  showWindows: boolean,
  mats: HospitalMaterialSet
): THREE.Group {
  const group = new THREE.Group();

  for (const wall of floor.walls) {
    const effectiveH = Math.min(wallHeight, Math.max(1.8, wall.height_m || wallHeight));

    for (let i = 0; i < wall.centerline.length - 1; i++) {
      const [x1, y1] = wall.centerline[i];
      const [x2, y2] = wall.centerline[i + 1];
      const segLen = Math.hypot(x2 - x1, y2 - y1);
      if (segLen < 0.05) continue;

      const angle = Math.atan2(y2 - y1, x2 - x1);
      const [sx, sy, sz] = facilityToThree(x1, y1, elev);

      const segGroup = new THREE.Group();
      segGroup.position.set(sx, sy, sz);
      segGroup.rotation.y = angle;

      const split = splitWallSegmentForOpenings(
        wall.id,
        x1,
        y1,
        x2,
        y2,
        wall.thickness_m,
        floor.openings,
        Math.min(2.12, effectiveH - 0.1)
      );

      for (const span of split.spans) {
        const spanLen = span.endDistM - span.startDistM;
        const centerAlong = (span.startDistM + span.endDistM) / 2;

        if (span.kind === "opening") {
          // Only render the lintel header above the carved opening gap!
          const headerBottom = span.openingHeightM ?? Math.min(2.12, effectiveH - 0.1);
          if (effectiveH - headerBottom > 0.08) {
            addSolidWallPiece(
              segGroup,
              spanLen,
              centerAlong,
              headerBottom,
              effectiveH,
              wall.thickness_m,
              wall.is_exterior,
              mats,
              wall.id,
              floor.id,
              false,
              true
            );
          }
          continue;
        }

        const bays = showWindows
          ? computeExteriorWindowBays(spanLen, effectiveH, wall.is_exterior)
          : [];

        if (bays.length === 0) {
          addSolidWallPiece(
            segGroup,
            spanLen,
            centerAlong,
            0,
            effectiveH,
            wall.thickness_m,
            wall.is_exterior,
            mats,
            wall.id,
            floor.id
          );
        } else {
          let cursor = 0;
          for (const bay of bays) {
            const localStart = bay.startDistM;
            const localEnd = bay.endDistM;
            if (localStart - cursor > 0.04) {
              addSolidWallPiece(
                segGroup,
                localStart - cursor,
                span.startDistM + (cursor + localStart) / 2,
                0,
                effectiveH,
                wall.thickness_m,
                true,
                mats,
                wall.id,
                floor.id
              );
            }
            // Lower sill wall
            addSolidWallPiece(
              segGroup,
              localEnd - localStart,
              span.startDistM + (localStart + localEnd) / 2,
              0,
              bay.sillHeightM,
              wall.thickness_m,
              true,
              mats,
              wall.id,
              floor.id,
              true,
              false
            );
            // Upper lintel wall
            addSolidWallPiece(
              segGroup,
              localEnd - localStart,
              span.startDistM + (localStart + localEnd) / 2,
              bay.headHeightM,
              effectiveH,
              wall.thickness_m,
              true,
              mats,
              wall.id,
              floor.id,
              false,
              true
            );
            addWindowBay(
              segGroup,
              span.startDistM + localStart,
              span.startDistM + localEnd,
              bay.sillHeightM,
              bay.headHeightM,
              wall.thickness_m,
              mats
            );
            cursor = localEnd;
          }
          if (spanLen - cursor > 0.04) {
            addSolidWallPiece(
              segGroup,
              spanLen - cursor,
              span.startDistM + (cursor + spanLen) / 2,
              0,
              effectiveH,
              wall.thickness_m,
              true,
              mats,
              wall.id,
              floor.id
            );
          }
        }
      }

      group.add(segGroup);
    }
  }

  return group;
}

/** Build a procedural architectural staircase inside a stairwell polygon. */
export function buildStaircaseInSpace(
  space: Space,
  elev: number,
  riseM: number,
  mats: HospitalMaterialSet
): THREE.Group | null {
  const outer = space.polygon[0];
  if (!outer || outer.length < 3) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of outer) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  const w = Math.max(1.2, maxX - minX - 0.3);
  const d = Math.max(1.8, maxY - minY - 0.3);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const [sx, sy, sz] = facilityToThree(cx, cy, elev);

  const g = new THREE.Group();
  g.position.set(sx, sy, sz);

  const steps = Math.max(8, Math.min(14, Math.round(riseM / 0.2)));
  const stepH = Math.min(riseM, 2.8) / steps;
  const stepD = d / steps;
  const flightW = Math.min(1.6, w * 0.86);

  for (let i = 0; i < steps; i++) {
    const tread = new THREE.Mesh(
      new THREE.BoxGeometry(flightW, stepH * (i + 1), stepD * 0.96),
      mats.stairConcrete
    );
    tread.position.set(0, (stepH * (i + 1)) / 2, -d / 2 + stepD * (i + 0.5));
    tread.castShadow = true;
    tread.receiveShadow = true;
    g.add(tread);
  }

  // Handrail posts
  for (const side of [-1, 1]) {
    const rail = new THREE.Mesh(
      new THREE.BoxGeometry(0.05, 0.05, Math.hypot(d, Math.min(riseM, 2.8))),
      mats.stainlessSteel
    );
    rail.position.set((side * flightW) / 2, Math.min(riseM, 2.8) / 2 + 0.86, 0);
    rail.rotation.x = Math.atan2(Math.min(riseM, 2.8), d);
    g.add(rail);
  }

  return g;
}

/** Build a glazed elevator shaft with structural mullions and cab floor. */
export function buildElevatorShaftInSpace(
  space: Space,
  elev: number,
  shaftHeight: number,
  mats: HospitalMaterialSet
): THREE.Group | null {
  const outer = space.polygon[0];
  if (!outer || outer.length < 3) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of outer) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  const w = Math.max(1.4, maxX - minX - 0.16);
  const d = Math.max(1.4, maxY - minY - 0.16);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const [sx, sy, sz] = facilityToThree(cx, cy, elev);

  const g = new THREE.Group();
  g.position.set(sx, sy, sz);

  const glass = new THREE.Mesh(new THREE.BoxGeometry(w, shaftHeight, d), mats.shaftGlass);
  glass.position.y = shaftHeight / 2;
  g.add(glass);

  // Corner steel columns
  for (const sxSign of [-1, 1]) {
    for (const szSign of [-1, 1]) {
      const col = new THREE.Mesh(new THREE.BoxGeometry(0.11, shaftHeight + 0.08, 0.11), mats.doorFrame);
      col.position.set((sxSign * w) / 2, shaftHeight / 2, (szSign * d) / 2);
      col.castShadow = true;
      g.add(col);
    }
  }

  // Elevator cab indicator base inside shaft
  const cab = new THREE.Mesh(new THREE.BoxGeometry(w * 0.78, 0.2, d * 0.78), mats.furnitureMetal);
  cab.position.y = 0.22;
  g.add(cab);

  // Front landing sliding door frame
  const door = new THREE.Mesh(new THREE.BoxGeometry(Math.min(1.1, w * 0.62), 2.04, 0.08), mats.stainlessSteel);
  door.position.set(0, 1.02, d / 2 + 0.01);
  g.add(door);

  return g;
}
