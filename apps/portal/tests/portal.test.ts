import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type {
  FacilityModel,
  NavigationGraph,
  QrAnchorCollection,
} from "../../../contracts/ts/index.ts";
import {
  canTransition,
  isTerminalState,
  validateUploadedFileMeta,
} from "../src/lib/jobStateMachine.ts";
import { validateFacilityForPublish } from "../src/lib/publishValidator.ts";
import { computeRoute } from "../src/lib/router.ts";
import { createCollegeBuildingProject, GVP_LAYOUT_REV } from "../src/lib/collegeBuilding.ts";
import { upgradeLegacyGvpProject } from "../src/lib/pipelines/orientationCalibration.ts";
import { pointInRing } from "../src/lib/arch3d/placementEngine.ts";
import {
  facilityMetersToGps,
  gpsToFacilityMeters,
} from "../src/lib/pipelines/coordinateTransform.ts";
import {
  deserializeProjectFromFirestore,
  FIRESTORE_MAX_DOC_BYTES,
  serializeProjectForFirestore,
} from "../src/lib/firestoreCodec.ts";
import type { HospitalProject } from "../src/lib/types.ts";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const validDir = path.join(ROOT, "fixtures/mock-hospital/valid");
const facility = JSON.parse(fs.readFileSync(path.join(validDir, "facility.json"), "utf-8")) as FacilityModel;
const navGraph = JSON.parse(fs.readFileSync(path.join(validDir, "nav_graph.json"), "utf-8")) as NavigationGraph;
const qrAnchors = JSON.parse(fs.readFileSync(path.join(validDir, "qr_anchors.json"), "utf-8")) as QrAnchorCollection;

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`PASS: ${name}`);
}

test("State machine allows happy path and blocks illegal transitions", () => {
  assert.equal(canTransition("uploaded", "validating"), true);
  assert.equal(canTransition("validating", "queued"), true);
  assert.equal(canTransition("queued", "parsing"), true);
  assert.equal(canTransition("parsing", "extracting_geometry"), true);
  assert.equal(canTransition("extracting_geometry", "generating_model"), true);
  assert.equal(canTransition("generating_model", "completed"), true);
  assert.equal(canTransition("completed", "queued"), false);
  assert.equal(canTransition("validation_failed", "queued"), false);
  assert.equal(isTerminalState("completed"), true);
  assert.equal(isTerminalState("parsing"), false);
});

test("File validator accepts DXF/SVG/PDF/PNG/JPG and rejects .dwg & scripted SVG", () => {
  assert.equal(validateUploadedFileMeta("floor1.dxf", 1024).detectedFormat, "dxf");
  assert.equal(validateUploadedFileMeta("floor1.svg", 1024, "<svg><rect/></svg>").ok, true);
  assert.equal(validateUploadedFileMeta("floor1.pdf", 1024).detectedFormat, "pdf_vector");
  assert.equal(validateUploadedFileMeta("scan.png", 1024).detectedFormat, "png");
  assert.equal(validateUploadedFileMeta("cad.dwg", 1024).error?.code, "UNSUPPORTED_FORMAT");
  assert.equal(
    validateUploadedFileMeta("bad.svg", 1024, "<svg><script>alert(1)</script></svg>").error?.code,
    "UNSAFE_SVG_CONTENT"
  );
  assert.equal(validateUploadedFileMeta("empty.dxf", 0).error?.code, "EMPTY_FILE");
});

test("Publish validator passes valid canonical fixture", () => {
  const res = validateFacilityForPublish(facility.tenant_id, facility, navGraph, qrAnchors);
  assert.equal(res.isValid, true, `Unexpected blockers: ${res.blockers.join("; ")}`);
  assert.equal(res.connectedComponents, 1);
});

test("Publish validator fails closed on tenant mismatch, unverified transform, disconnected graph, and bad QR", () => {
  assert.equal(
    validateFacilityForPublish("tnt_other", facility, navGraph, qrAnchors).isValid,
    false
  );

  const uncal = structuredClone(facility);
  uncal.buildings[0].floors[0].transform.calibration_verified = false;
  assert.equal(validateFacilityForPublish(facility.tenant_id, uncal, navGraph, qrAnchors).isValid, false);

  const disc = structuredClone(navGraph);
  disc.edges = disc.edges.filter((e) => e.id !== "ed_f0_2");
  const discRes = validateFacilityForPublish(facility.tenant_id, facility, disc, qrAnchors);
  assert.equal(discRes.isValid, false);
  assert.ok(discRes.connectedComponents >= 2);

  const badQr = structuredClone(qrAnchors);
  badQr.anchors[0].verified = false;
  assert.equal(validateFacilityForPublish(facility.tenant_id, facility, navGraph, badQr).isValid, false);

  const unverifiedEdge = structuredClone(navGraph);
  unverifiedEdge.edges[0].verified = false;
  assert.equal(validateFacilityForPublish(facility.tenant_id, facility, unverifiedEdge, qrAnchors).isValid, false);
});

test("A* router finds step-free multi-floor route via Elevator Bank A and handles reverse direction", () => {
  const route = computeRoute(navGraph, "nd_f0_ent", "nd_f1_cardio", { stepFreeOnly: true });
  assert.equal(route.found, true);
  assert.equal(route.stepFree, true);
  assert.equal(route.wheelchairAccessible, true);
  assert.equal(route.stretcherAccessible, true);
  assert.equal(route.allVerified, true);
  assert.equal(route.floorChanges, 1);
  assert.ok(route.nodeIds.includes("nd_f0_elev_a"));
  assert.ok(!route.nodeIds.includes("nd_f0_stair_a"));

  // Reverse route must flag reversed=true and never reuse forward-only templates.
  const rev = computeRoute(navGraph, "nd_f1_cardio", "nd_f0_ent", { stepFreeOnly: true });
  assert.equal(rev.found, true);
  assert.ok(rev.steps.every((s) => s.reversed));
});

test("A* router refuses unverified edges and cross-floor walk edges", () => {
  const unv = structuredClone(navGraph);
  unv.edges.find((e) => e.id === "ed_vc_elev_a")!.verified = false;
  const blocked = computeRoute(unv, "nd_f0_ent", "nd_f1_cardio", { stepFreeOnly: true });
  assert.equal(blocked.found, false);

  const crossWalk = structuredClone(navGraph);
  const elev = crossWalk.edges.find((e) => e.id === "ed_vc_elev_a")!;
  elev.mode = "walk";
  const bad = computeRoute(crossWalk, "nd_f0_ent", "nd_f1_cardio", { stepFreeOnly: true });
  assert.equal(bad.found, false);
});

test("A* router returns not found when elevator is removed under step-free mode", () => {
  const noElev: NavigationGraph = structuredClone(navGraph);
  noElev.edges = noElev.edges.filter((e) => e.id !== "ed_vc_elev_a");
  const stepFree = computeRoute(noElev, "nd_f0_ent", "nd_f1_cardio", { stepFreeOnly: true });
  assert.equal(stepFree.found, false);
  const standard = computeRoute(noElev, "nd_f0_ent", "nd_f1_cardio", { stepFreeOnly: false });
  assert.equal(standard.found, true);
  assert.equal(standard.stepFree, false);
});

function assertNoNestedArrays(value: unknown, trail = "$"): void {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assert.equal(
        Array.isArray(value[i]),
        false,
        `Nested array found at ${trail}[${i}]`
      );
      assertNoNestedArrays(value[i], `${trail}[${i}]`);
    }
    return;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      assertNoNestedArrays(v, `${trail}.${k}`);
    }
  }
}

test("Firestore codec eliminates nested arrays and round-trips HospitalProject cleanly", () => {
  const sampleProject: HospitalProject = {
    id: facility.facility_id,
    tenant_id: facility.tenant_id,
    name: facility.name,
    address: "Test Campus",
    created_at: "2026-12-22T00:00:00Z",
    updated_at: "2026-12-22T00:00:00Z",
    draft: structuredClone(facility),
    nav_graph_draft: structuredClone(navGraph),
    qr_anchors_draft: structuredClone(qrAnchors),
    jobs: [],
    published: [],
    history: [
      { id: "h_1", timestamp: "2026-12-22T00:00:00Z", actor: "admin", summary: "Seeded" },
    ],
  };

  // Inject a polygon hole to ensure 3D nested rings round-trip intact.
  sampleProject.draft.buildings[0].floors[0].spaces[0].holes = [
    [[1, 1], [2, 1], [2, 2], [1, 2], [1, 1]],
  ];

  const encoded = serializeProjectForFirestore(sampleProject);
  assert.equal(encoded.ok, true);
  if (!encoded.ok) return;

  assertNoNestedArrays(encoded.data);
  assert.equal(encoded.data.id, sampleProject.id);
  assert.equal(encoded.data.tenant_id, sampleProject.tenant_id);

  const decoded = deserializeProjectFromFirestore(
    encoded.data as unknown as Record<string, unknown>
  );
  assert.deepEqual(decoded, sampleProject);

  // History is capped at 100 entries so audit logs can never blow past Firestore's 1 MiB limit.
  const hugeHistory = structuredClone(sampleProject);
  hugeHistory.history = Array.from({ length: 150 }, (_, i) => ({
    id: `h_${i}`,
    timestamp: "2026-12-22T00:00:00Z",
    actor: "admin",
    summary: `edit ${i}`,
  }));
  const capped = serializeProjectForFirestore(hugeHistory);
  assert.equal(capped.ok, true);
  if (capped.ok) assert.equal(capped.data.history.length, 100);

  // Oversized uncompressed draft still fails cleanly instead of throwing inside setDoc.
  const huge = structuredClone(sampleProject);
  huge.name = "x".repeat(FIRESTORE_MAX_DOC_BYTES + 1024);
  const tooBig = serializeProjectForFirestore(huge);
  assert.equal(tooBig.ok, false);
});

test("GVP campus carries on-site calibrated GPS & altitude (34m G / 42m F2) and round-trips entrance exactly", () => {
  const gvp = createCollegeBuildingProject("tnt_gvp", "Test");
  const bld = gvp.draft.buildings[0];
  assert.ok(bld.geo_reference, "GVP building must carry Rushikonda geo_reference");
  // Center of Main Entrance (28.0, 3.0) must match on-site measurement 17.777650, 83.375300
  const entGps = facilityMetersToGps(28.0, 3.0, bld.geo_reference, bld.true_north_offset_deg);
  assert.ok(Math.abs(entGps.lat - 17.77765) < 1e-5, `Expected entrance lat ~17.77765, got ${entGps.lat}`);
  assert.ok(Math.abs(entGps.lng - 83.3753) < 1e-5, `Expected entrance lng ~83.37530, got ${entGps.lng}`);
  // Floor elevations match 34m G / 38m F1 / 42m F2 (4.0m floor-to-floor rise)
  assert.equal(bld.floors[0].elevation_m, 0);
  assert.equal(bld.floors[1].elevation_m, 4.0);
  assert.equal(bld.floors[2].elevation_m, 8.0);

  const gps = facilityMetersToGps(30.75, 12.5, bld.geo_reference, bld.true_north_offset_deg);
  const back = gpsToFacilityMeters(gps.lat, gps.lng, bld.geo_reference, bld.true_north_offset_deg);
  assert.ok(Math.abs(back.x - 30.75) < 0.25, `Expected ~30.75, got ${back.x}`);
  assert.ok(Math.abs(back.y - 12.5) < 0.25, `Expected ~12.5, got ${back.y}`);
});

test("GVP 3-floor layout has flush exterior shells, zero courtyard/wall-crossing corridor edges, and realistic 601->602 route", () => {
  const gvp = createCollegeBuildingProject("tnt_gvp", "Verifier");
  const floors = gvp.draft.buildings[0].floors;
  assert.equal(floors.length, 3);

  // 1. Verify every room's center & inward-inset corners lie strictly inside its floor's extLoop (zero sliced rooms!)
  for (const flr of floors) {
    const extWall = flr.walls.find((w) => w.is_exterior);
    assert.ok(extWall, `Missing exterior wall on ${flr.id}`);
    assert.equal(extWall.provenance.source_layer, GVP_LAYOUT_REV);
    for (const sp of flr.spaces) {
      const ring = sp.polygon[0];
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const [x, y] of ring) {
        minX = Math.min(minX, x); minY = Math.min(minY, y);
        maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
      }
      const eps = 0.05;
      const pts: Array<[number, number]> = [
        [(minX + maxX) / 2, (minY + maxY) / 2],
        [minX + eps, minY + eps],
        [maxX - eps, minY + eps],
        [maxX - eps, maxY - eps],
        [minX + eps, maxY - eps],
      ];
      for (const pt of pts) {
        assert.equal(
          pointInRing(pt, extWall.centerline),
          true,
          `Space ${sp.id} (${sp.name}) on ${flr.floor_label} extends OUTSIDE exterior wall at (${pt[0]}, ${pt[1]})`
        );
      }
    }
  }

  // 2. Verify 601 Auditorium -> 602 CE-HOD routes directly around the SW corridor corner (~13 m, NOT 47.7 m!)
  const r601to602 = computeRoute(gvp.nav_graph_draft, "nd_sp_601", "nd_sp_602", {
    stepFreeOnly: true,
    allowUnverified: true,
  });
  assert.equal(r601to602.found, true, "Route 601 -> 602 must exist");
  assert.ok(
    r601to602.totalDistanceM < 15.5,
    `601 -> 602 must be a direct ~13m hallway turn, got ${r601to602.totalDistanceM}m`
  );
  for (const n of r601to602.nodes) {
    assert.ok(n.x <= 16.0, `601 -> 602 detoured east to x=${n.x} instead of local SW corner`);
  }

  // 3. Verify EVERY corridor-to-corridor / doorway-to-corridor walk edge stays out of room & courtyard interiors!
  const nodeMap = new Map(gvp.nav_graph_draft.nodes.map((n) => [n.id, n]));
  for (const flr of floors) {
    const nonCorridorBoxes = flr.spaces
      .filter((s) => s.type !== "corridor")
      .map((s) => {
        const ring = s.polygon[0];
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const [x, y] of ring) {
          minX = Math.min(minX, x); minY = Math.min(minY, y);
          maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
        }
        return { id: s.id, name: s.name, type: s.type, minX, minY, maxX, maxY };
      });

    for (const edge of gvp.nav_graph_draft.edges) {
      if (edge.mode !== "walk") continue;
      const a = nodeMap.get(edge.from_node_id)!;
      const b = nodeMap.get(edge.to_node_id)!;
      if (a.floor_id !== flr.id || b.floor_id !== flr.id) continue;
      // Only room_centroid <-> doorway edges are allowed inside their own room; stair_landing inside its own stairwell.
      const allowedSpaceIds = new Set<string>();
      if (a.kind === "room_centroid" || a.kind === "stair_landing") {
        if (a.space_id) allowedSpaceIds.add(a.space_id);
      }
      if (b.kind === "room_centroid" || b.kind === "stair_landing") {
        if (b.space_id) allowedSpaceIds.add(b.space_id);
      }

      // Sample 25 interior points along segment (a -> b)
      for (let k = 1; k < 25; k++) {
        const t = k / 25;
        const px = a.x + (b.x - a.x) * t;
        const py = a.y + (b.y - a.y) * t;
        for (const box of nonCorridorBoxes) {
          if (allowedSpaceIds.has(box.id)) continue;
          const insideStrict =
            px > box.minX + 0.08 &&
            px < box.maxX - 0.08 &&
            py > box.minY + 0.08 &&
            py < box.maxY - 0.08;
          assert.equal(
            insideStrict,
            false,
            `Edge ${edge.id} (${a.x},${a.y})->(${b.x},${b.y}) cuts through ${box.name} [${box.minX},${box.minY},${box.maxX},${box.maxY}] on Floor ${flr.floor_label}`
          );
        }
      }
    }
  }

  // 4. Verify EVERY room_centroid across all 3 floors is reachable from Main Entrance (GVP-G-ENT)!
  const roomNodes = gvp.nav_graph_draft.nodes.filter((n) => n.kind === "room_centroid");
  assert.ok(roomNodes.length >= 60, `Expected full ~65 GVP rooms across 3 floors, got ${roomNodes.length}`);
  for (const rn of roomNodes) {
    const route = computeRoute(gvp.nav_graph_draft, "nd_flr_bsr_06_spine", rn.id, {
      stepFreeOnly: false,
      allowUnverified: true,
    });
    assert.equal(route.found, true, `Room ${rn.label ?? rn.id} (${rn.floor_id}) unreachable from GVP-G-ENT`);
  }

  // 5. Verify legacy star-spoke GVP snapshots auto-upgrade cleanly via upgradeLegacyGvpProject
  const legacy = structuredClone(gvp);
  legacy.draft.buildings[0].floors[0].walls[0].provenance.source_layer = "signboard_photo";
  legacy.draft.buildings[0].floors[0].spaces[0].accessibility.verified = true;
  const upgraded = upgradeLegacyGvpProject(legacy);
  assert.equal(upgraded.changed, true);
  assert.equal(
    upgraded.project.draft.buildings[0].floors[0].walls[0].provenance.source_layer,
    GVP_LAYOUT_REV
  );
  assert.equal(
    upgraded.project.draft.buildings[0].floors[0].spaces[0].accessibility.verified,
    true
  );
});

console.log(`\nALL ${passed} PORTAL SECURITY, PUBLISH & ROUTING TESTS PASSED.`);
