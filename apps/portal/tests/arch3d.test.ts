import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { FacilityModel, Opening, Space } from "../../../contracts/ts/index.ts";
import { FURNITURE_CATALOG_LIST } from "../src/lib/arch3d/catalogMeta.ts";
import { classifyFloorSpaces, classifySpace } from "../src/lib/arch3d/roomClassifier.ts";
import {
  assetAabb,
  generateFloorFurniture,
  pointInSpace,
  rectsOverlap,
} from "../src/lib/arch3d/placementEngine.ts";
import { computeExteriorWindowBays, splitWallSegmentForOpenings } from "../src/lib/arch3d/wallMath.ts";
import { validateFacilityScene } from "../src/lib/arch3d/sceneValidator.ts";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const validDir = path.join(ROOT, "fixtures/mock-hospital/valid");
const facility = JSON.parse(
  fs.readFileSync(path.join(validDir, "facility.json"), "utf-8")
) as FacilityModel;

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`PASS: ${name}`);
}

const makeSpace = (overrides: Partial<Space>): Space => ({
  id: "spc_test",
  name: "Test Room",
  type: "room",
  polygon: [[[0, 0], [6, 0], [6, 5], [0, 5], [0, 0]]],
  holes: [],
  label_point: [3, 2.5],
  is_navigable: true,
  accessibility: { wheelchair_accessible: true, stretcher_accessible: true, verified: true },
  provenance: { source: "manual", confidence: 1, status: "verified" },
  ...overrides,
});

test("Catalog contains rich patient, medical, public, bathroom, and environmental assets with valid dimensions", () => {
  assert.ok(FURNITURE_CATALOG_LIST.length >= 38);
  const ids = new Set<string>();
  for (const item of FURNITURE_CATALOG_LIST) {
    assert.equal(ids.has(item.id), false, `Duplicate catalog ID: ${item.id}`);
    ids.add(item.id);
    assert.ok(item.widthM > 0 && item.depthM > 0 && item.heightM > 0);
  }
});

test("Semantic room classifier distinguishes ICU, ward, pharmacy, restroom, consultation, and flags generic rooms", () => {
  assert.equal(classifySpace(makeSpace({ name: "ICU Unit 1" })).category, "icu");
  assert.equal(classifySpace(makeSpace({ name: "General Ward A" })).category, "general_ward");
  assert.equal(classifySpace(makeSpace({ name: "Ground Floor Pharmacy" })).category, "pharmacy");
  assert.equal(classifySpace(makeSpace({ name: "Cardiology OPD 101" })).category, "consultation_room");
  assert.equal(classifySpace(makeSpace({ name: "Public Restroom" })).category, "public_restroom");
  assert.equal(classifySpace(makeSpace({ name: "Nursing Station 2" })).category, "nursing_station");
  const generic = classifySpace(makeSpace({ name: "Room 204" }));
  assert.equal(generic.category, "generic_room");
  assert.equal(generic.needsReview, true);
});

test("Wall opening carving physically splits solid walls instead of overlaying doors", () => {
  const openings: Opening[] = [
    {
      id: "opn_1",
      wall_id: "w_1",
      kind: "door",
      center: [5, 0],
      width_m: 1.2,
      angle_deg: 0,
      connects_space_ids: ["a", "b"],
      is_automatic: false,
      is_locked: false,
      staff_only: false,
      accessibility: { wheelchair_accessible: true, stretcher_accessible: true, verified: true },
      provenance: { source: "manual", confidence: 1, status: "verified" },
    },
  ];
  const res = splitWallSegmentForOpenings("w_1", 0, 0, 10, 0, 0.2, openings, 2.1);
  assert.deepEqual(res.matchedOpeningIds, ["opn_1"]);
  assert.equal(res.spans.length, 3);
  assert.equal(res.spans[0].kind, "solid");
  assert.equal(res.spans[1].kind, "opening");
  assert.equal(res.spans[2].kind, "solid");
  assert.ok(Math.abs(res.spans[1].endDistM - res.spans[1].startDistM - 1.2) < 0.01);
});

test("Exterior window bays distribute across entire exterior facade including compact rooms", () => {
  assert.equal(computeExteriorWindowBays(2.2, 2.75, true).length, 1);
  assert.equal(computeExteriorWindowBays(8, 2.75, true).length >= 2, true);
  // A 40 m facade must NOT stop at 4 centered windows — rooms at both ends need glazing.
  assert.ok(computeExteriorWindowBays(40, 2.75, true).length >= 10);
  assert.equal(computeExteriorWindowBays(8, 2.75, false).length, 0);
  assert.equal(computeExteriorWindowBays(1.4, 2.75, true).length, 0);
});

test("pointInSpace respects interior courtyard holes", () => {
  const courtyard = makeSpace({
    polygon: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]],
    holes: [[[3, 3], [7, 3], [7, 7], [3, 7], [3, 3]]],
  });
  assert.equal(pointInSpace([1.5, 1.5], courtyard), true);
  assert.equal(pointInSpace([5, 5], courtyard), false);
});

test("Furniture placement is deterministic, room-specific, and collision-free on mock hospital", () => {
  const floor = facility.buildings[0].floors[0];
  const cls = classifyFloorSpaces(floor.spaces);
  const run1 = generateFloorFurniture(floor, cls);
  const run2 = generateFloorFurniture(floor, cls);
  assert.deepEqual(run1.assets, run2.assets);
  assert.ok(run1.assets.length > 0);

  // Check no floor-level asset overlaps another placed asset.
  const floorAssets = run1.assets.filter((a) => a.zOffsetM === 0);
  for (let i = 0; i < floorAssets.length; i++) {
    const boxA = assetAabb(floorAssets[i]);
    for (let j = i + 1; j < floorAssets.length; j++) {
      assert.equal(
        rectsOverlap(boxA, assetAabb(floorAssets[j]), -0.02),
        false,
        `Collision between ${floorAssets[i].id} and ${floorAssets[j].id}`
      );
    }
  }
});

test("Small rooms skip oversized furniture with a warning instead of forcing intersections", () => {
  const tinyFloor = {
    ...facility.buildings[0].floors[0],
    openings: [],
    spaces: [
      makeSpace({
        id: "tiny_icu",
        name: "Tiny ICU",
        polygon: [[[0, 0], [1.4, 0], [1.4, 1.4], [0, 1.4], [0, 0]]],
      }),
    ],
  };
  const cls = classifyFloorSpaces(tinyFloor.spaces);
  const res = generateFloorFurniture(tinyFloor, cls);
  assert.equal(
    res.assets.some((a) => a.assetId === "adjustable_bed"),
    false
  );
  assert.equal(
    res.issues.some((i) => i.code === "ROOM_TOO_SMALL_FOR_ASSET"),
    true
  );
});

test("Scene validator flags zero errors on canonical mock hospital", () => {
  const allAssets = [];
  const allPlacementIssues = [];
  for (const bld of facility.buildings) {
    for (const floor of bld.floors) {
      const cls = classifyFloorSpaces(floor.spaces);
      const res = generateFloorFurniture(floor, cls);
      allAssets.push(...res.assets);
      allPlacementIssues.push(...res.issues);
    }
  }
  const issues = validateFacilityScene(facility, allAssets, allPlacementIssues);
  const errors = issues.filter((i) => i.severity === "error");
  assert.equal(errors.length, 0, `Unexpected scene errors: ${errors.map((e) => e.message).join("; ")}`);
});

console.log(`\nALL ${passed} ADVANCED 2.5D ENGINE TESTS PASSED.`);
