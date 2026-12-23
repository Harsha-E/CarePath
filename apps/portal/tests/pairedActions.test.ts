import assert from "node:assert/strict";
import { sanitizePairedActions, type RouteStep } from "../src/lib/router.ts";
import { buildCameraGuidanceStep } from "../src/lib/pipelines/cameraGuidance.ts";
import type { NavNode } from "../../../contracts/ts/index.ts";

function makeNode(id: string, floor_id: string, x: number, y: number, z_m: number, label = id): NavNode {
  return {
    id,
    building_id: "bld_1",
    floor_id,
    x,
    y,
    z_m,
    kind: "corridor_waypoint",
    space_id: null,
    label,
    verified: true,
  };
}

function makeStep(
  edgeId: string,
  fromNode: NavNode,
  toNode: NavNode,
  mode: RouteStep["mode"],
  instruction: string,
  distanceM = 3.6
): RouteStep {
  return {
    edgeId,
    fromNode,
    toNode,
    distanceM,
    estimatedTimeS: 4,
    mode,
    instruction,
    floorId: toNode.floor_id,
    reversed: false,
  };
}

const f0 = makeNode("n_f0", "flr_0", 10, 10, 0, "Ground Stair");
const f1 = makeNode("n_f1", "flr_1", 10, 10, 3.6, "First Stair");
const f1South = makeNode("n_f1_s", "flr_1", 10, 0, 3.6, "First Corridor");
const f1South2 = makeNode("n_f1_s2", "flr_1", 10, -6, 3.6, "Room 716");

// 1. Router drops immediate stairs UP -> stairs DOWN backtracking
const backtracked = sanitizePairedActions([
  makeStep("e_up", f0, f1, "stairs", "Take the stairs up from the Ground Floor to the First Floor."),
  makeStep("e_dn", f1, f0, "stairs", "Take the stairs down from the First Floor to the Ground Floor."),
  makeStep("e_walk", f0, f0, "walk", "Walk along the corridor."),
]);
assert.equal(backtracked.length, 1);
assert.equal(backtracked[0]!.edgeId, "e_walk");
console.log("PASS: Immediate stairs UP -> DOWN oscillation removed");

// 2. Router rewrites "turn around" immediately after stairs UP
const afterStairs = sanitizePairedActions([
  makeStep("e_up", f0, f1, "stairs", "Take the stairs up from the Ground Floor to the First Floor."),
  makeStep("e_rev", f1, f1South, "walk", "Turn around and walk to the corridor."),
]);
assert.equal(afterStairs.length, 2);
assert.ok(!/turn around/i.test(afterStairs[1]!.instruction));
assert.match(afterStairs[1]!.instruction, /Exit the stairs and continue straight ahead/i);
console.log("PASS: Post-stairs 'turn around' rewritten to forward exit instruction");

// 3. Router cancels double "turn around" -> "turn around"
const doubleRev = sanitizePairedActions([
  makeStep("e1", f1, f1South, "walk", "Turn around to corridor.", 2),
  makeStep("e2", f1South, f1South2, "walk", "Turn around to Room 716.", 3),
]);
assert.equal(doubleRev.length, 1);
assert.equal(doubleRev[0]!.distanceM, 5);
assert.equal(doubleRev[0]!.instruction, "Continue straight ahead.");
console.log("PASS: Consecutive 'turn around' pair cancelled to straight ahead");

// 4. Camera AR suppresses "Turn Around" arrow right after stairs UP
const fakeRoute = {
  found: true,
  nodeIds: [f0.id, f1.id, f1South.id],
  nodes: [f0, f1, f1South],
  steps: [
    makeStep("e_up", f0, f1, "stairs", "Take the stairs up."),
    makeStep("e_out", f1, f1South, "walk", "Walk to corridor."),
  ],
  totalDistanceM: 7.2,
  totalTimeS: 8,
  floorChanges: 1,
  stepFree: false,
  wheelchairAccessible: false,
  stretcherAccessible: false,
  allVerified: true,
};

// Device facing North (0 deg), corridor is South (180 deg) right after stairs UP
const stepAfterStairs = buildCameraGuidanceStep(fakeRoute, 1, 0)!;
assert.equal(stepAfterStairs.pairedActionSuppressed, true);
assert.equal(stepAfterStairs.relativeArrowDeg, 0);
assert.equal(stepAfterStairs.turnLabel, "Exit Stairs Forward");
assert.ok(!/turn around/i.test(stepAfterStairs.turnLabel));
console.log("PASS: Camera AR suppresses 180° 'Turn Around' arrow immediately after stairs");

console.log("\nALL 4 PAIRED-ACTION SUPPRESSION TESTS PASSED.");
