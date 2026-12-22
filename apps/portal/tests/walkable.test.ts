/**
 * Verification tests for walkable corridor separation and wall-free indoor routing.
 */

import assert from "node:assert/strict";
import { createCollegeBuildingProject } from "../src/lib/collegeBuilding.ts";
import { computeRoute } from "../src/lib/router.ts";
import { buildWalkableGrid, hasWalkableLineOfSight } from "../src/lib/walkableNav.ts";

const proj = createCollegeBuildingProject("tnt_test", "Tester");

const navGraph = proj.nav_graph_draft;

// 1. Verify 601 Auditorium -> 602 CE-HOD & Faculty Room route no longer detours 47.7m through the building hub
const r601to602 = computeRoute(navGraph, "nd_sp_601", "nd_sp_602", {
  stepFreeOnly: false,
  allowUnverified: true,
});
assert.equal(r601to602.found, true, "Route 601 -> 602 must exist");
assert.ok(
  r601to602.totalDistanceM <= 24,
  `Expected direct orthogonal corridor route <=24m for adjacent rooms 601->602, got ${r601to602.totalDistanceM.toFixed(2)}m`
);
assert.ok(
  r601to602.steps[0].instruction.startsWith("Exit "),
  `Step 1 from starting room 601 must say Exit, got: "${r601to602.steps[0].instruction}"`
);
// Ensure every corridor waypoint along 601->602 lies strictly on the walkable corridor centerline (y=12)
const corrPts = r601to602.nodes.filter((n) => n.kind === "corridor_waypoint");
assert.ok(corrPts.length >= 2, "Route must travel through corridor waypoints");
assert.ok(
  corrPts.every((n) => Math.abs(n.y - 12) < 0.01),
  `Corridor waypoints must stay strictly along walkable centerline y=12`
);
console.log(
  `PASS: 601 -> 602 is ${r601to602.totalDistanceM.toFixed(2)}m (${r601to602.steps.length} steps) — Step 1: "${r601to602.steps[0].instruction}"`
);

// 2. Verify zero corridor-to-corridor edges cross any blocked room/courtyard/wall across all 3 floors
for (const flr of proj.draft.buildings[0].floors) {
  const grid = buildWalkableGrid(flr, 0.5);
  const corrNodes = new Map(
    navGraph.nodes
      .filter((n) => n.floor_id === flr.id && n.kind === "corridor_waypoint")
      .map((n) => [n.id, n])
  );
  let totalCorrEdges = 0;
  let blockedEdges = 0;
  for (const e of navGraph.edges) {
    const a = corrNodes.get(e.from_node_id);
    const b = corrNodes.get(e.to_node_id);
    if (!a || !b) continue;
    totalCorrEdges++;
    if (!hasWalkableLineOfSight(grid, [a.x, a.y], [b.x, b.y])) {
      blockedEdges++;
      console.log(`  BLOCKED [${flr.floor_label}]: ${e.id} (${a.x},${a.y}) -> (${b.x},${b.y})`);
    }
  }
  assert.equal(
    blockedEdges,
    0,
    `Floor ${flr.floor_label} has ${blockedEdges}/${totalCorrEdges} corridor edges crossing blocked cells`
  );

  // 3. Verify all rooms on the floor remain connected via walkable corridors
  const rooms = navGraph.nodes.filter(
    (n) => n.floor_id === flr.id && n.kind === "room_centroid"
  );
  const first = rooms[0];
  const unreachable = rooms.filter(
    (n) =>
      n.id !== first.id &&
      !computeRoute(navGraph, first.id, n.id, {
        stepFreeOnly: false,
        allowUnverified: true,
      }).found
  );
  assert.equal(
    unreachable.length,
    0,
    `Floor ${flr.floor_label} has ${unreachable.length} unreachable room(s): ${unreachable.map((u) => u.label).join(", ")}`
  );
  console.log(
    `PASS: Floor ${flr.floor_label} — ${totalCorrEdges} corridor edges, 0 wall crossings, ${rooms.length}/${rooms.length} rooms reachable`
  );
}

console.log("\nALL WALKABLE CORRIDOR ROUTING TESTS PASSED.");
