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

  // Oversized payload fails cleanly instead of throwing inside setDoc.
  const huge = structuredClone(sampleProject);
  huge.history = Array.from({ length: 12000 }, (_, i) => ({
    id: `h_${i}`,
    timestamp: "2026-12-22T00:00:00Z",
    actor: "admin",
    summary: "x".repeat(Math.ceil(FIRESTORE_MAX_DOC_BYTES / 10000)),
  }));
  const tooBig = serializeProjectForFirestore(huge);
  assert.equal(tooBig.ok, false);
});

console.log(`\nALL ${passed} PORTAL SECURITY, PUBLISH & ROUTING TESTS PASSED.`);
