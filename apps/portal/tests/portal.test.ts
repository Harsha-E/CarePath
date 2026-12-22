import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { NavigationGraph } from "../../../contracts/ts/index.ts";
import {
  canTransition,
  isTerminalState,
  validateUploadedFileMeta,
} from "../src/lib/jobStateMachine.ts";
import { computeRoute } from "../src/lib/router.ts";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const navGraph = JSON.parse(
  fs.readFileSync(path.join(ROOT, "fixtures/mock-hospital/valid/nav_graph.json"), "utf-8")
) as NavigationGraph;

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

test("A* router finds step-free multi-floor route via Elevator Bank A", () => {
  const route = computeRoute(navGraph, "nd_f0_ent", "nd_f1_cardio", { stepFreeOnly: true });
  assert.equal(route.found, true);
  assert.equal(route.stepFree, true);
  assert.equal(route.floorChanges, 1);
  assert.ok(route.nodeIds.includes("nd_f0_elev_a"));
  assert.ok(route.nodeIds.includes("nd_f1_elev_a"));
  assert.ok(!route.nodeIds.includes("nd_f0_stair_a"));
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

console.log(`\nALL ${passed} PORTAL TESTS PASSED.`);
