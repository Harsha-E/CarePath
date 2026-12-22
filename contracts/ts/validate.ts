import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import {
  applyCoordinateTransform,
  facilityToThree,
  trueHeadingToFacility,
  visitorHeadingFromQrAnchor,
  type BundleManifest,
  type FacilityModel,
  type NavigationGraph,
  type QrAnchorCollection,
  type SearchIndex,
} from "./index.ts";

const ROOT = path.resolve(import.meta.dirname, "../..");
const SCHEMA_DIR = path.join(ROOT, "contracts", "v1");

function loadJson<T>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, "utf-8")) as T;
}

export function createValidator() {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  for (const name of [
    "common.schema.json",
    "facility.schema.json",
    "nav_graph.schema.json",
    "qr_anchors.schema.json",
    "bundle_manifest.schema.json",
    "search_index.schema.json",
    "position_estimate.schema.json",
  ]) {
    ajv.addSchema(loadJson(path.join(SCHEMA_DIR, name)));
  }
  return ajv;
}

function assertUnique(ids: string[], label: string, errors: string[]) {
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) errors.push(`Duplicate ${label} '${id}'`);
    seen.add(id);
  }
}

export function countConnectedComponents(navGraph: NavigationGraph, stepFreeOnly = false): number {
  const adj = new Map<string, string[]>();
  for (const n of navGraph.nodes) adj.set(n.id, []);
  for (const e of navGraph.edges) {
    if (stepFreeOnly && (!e.accessibility.step_free || e.mode === "stairs")) continue;
    if (!adj.has(e.from_node_id) || !adj.has(e.to_node_id)) continue;
    adj.get(e.from_node_id)!.push(e.to_node_id);
    if (e.bidirectional) adj.get(e.to_node_id)!.push(e.from_node_id);
  }
  const visited = new Set<string>();
  let comps = 0;
  for (const n of navGraph.nodes) {
    if (visited.has(n.id)) continue;
    comps++;
    const stack = [n.id];
    visited.add(n.id);
    while (stack.length > 0) {
      const cur = stack.pop()!;
      for (const nxt of adj.get(cur) ?? []) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          stack.push(nxt);
        }
      }
    }
  }
  return comps;
}

export function canReachStepFree(
  navGraph: NavigationGraph,
  startNodeId: string,
  targetNodeId: string
): boolean {
  const adj = new Map<string, string[]>();
  for (const n of navGraph.nodes) adj.set(n.id, []);
  for (const e of navGraph.edges) {
    if (
      !e.accessibility.step_free ||
      !e.accessibility.wheelchair_accessible ||
      e.mode === "stairs" ||
      e.accessibility.staff_only
    ) {
      continue;
    }
    if (!adj.has(e.from_node_id) || !adj.has(e.to_node_id)) continue;
    adj.get(e.from_node_id)!.push(e.to_node_id);
    if (e.bidirectional) adj.get(e.to_node_id)!.push(e.from_node_id);
  }
  const visited = new Set<string>([startNodeId]);
  const queue = [startNodeId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur === targetNodeId) return true;
    for (const nxt of adj.get(cur) ?? []) {
      if (!visited.has(nxt)) {
        visited.add(nxt);
        queue.push(nxt);
      }
    }
  }
  return false;
}

export function validateManifestChecksums(bundleDir: string, manifest: BundleManifest): string[] {
  const errors: string[] = [];
  for (const [key, entry] of Object.entries(manifest.files)) {
    const fullPath = path.join(bundleDir, entry.path);
    if (!fs.existsSync(fullPath)) {
      errors.push(`Manifest file '${key}' missing at '${entry.path}'`);
      continue;
    }
    const buf = fs.readFileSync(fullPath);
    const sha = crypto.createHash("sha256").update(buf).digest("hex");
    if (buf.length !== entry.size_bytes) {
      errors.push(`Manifest '${key}' size mismatch: expected ${entry.size_bytes}, got ${buf.length}`);
    }
    if (sha !== entry.sha256) {
      errors.push(`Manifest '${key}' sha256 mismatch: expected ${entry.sha256}, got ${sha}`);
    }
  }
  return errors;
}

export function validateBundleReferences(
  manifest: BundleManifest,
  facility: FacilityModel,
  navGraph: NavigationGraph,
  qrAnchors: QrAnchorCollection,
  searchIndex: SearchIndex
): string[] {
  const errors: string[] = [];

  if (manifest.tenant_id !== facility.tenant_id) {
    errors.push("tenant_id mismatch between manifest and facility");
  }
  if (
    facility.facility_id !== navGraph.facility_id ||
    facility.facility_id !== qrAnchors.facility_id ||
    facility.facility_id !== searchIndex.facility_id ||
    facility.facility_id !== manifest.facility_id
  ) {
    errors.push("facility_id mismatch across bundle files");
  }
  if (
    facility.version_id !== navGraph.version_id ||
    facility.version_id !== qrAnchors.version_id ||
    facility.version_id !== searchIndex.version_id ||
    facility.version_id !== manifest.version_id
  ) {
    errors.push("version_id mismatch across bundle files");
  }

  const floorById = new Map<string, string>(); // floor_id -> building_id
  const spaceIds = new Set<string>();
  const wallIds = new Set<string>();
  const deptIds = new Set(facility.departments.map((d) => d.id));
  const sourceIds = new Set(facility.provenance_sources.map((s) => s.source_id));

  for (const b of facility.buildings) {
    if (facility.status === "published" && !b.north_offset_verified) {
      errors.push(`Building '${b.id}' north_offset_verified must be true when published`);
    }
    for (const f of b.floors) {
      floorById.set(f.id, b.id);
      if (f.bounds_m.max_x < f.bounds_m.min_x || f.bounds_m.max_y < f.bounds_m.min_y) {
        errors.push(`Floor '${f.id}' has inverted bounds_m`);
      }
      if (facility.status === "published" && !f.transform.calibration_verified) {
        errors.push(`Floor '${f.id}' transform.calibration_verified must be true when published`);
      }
      for (const w of f.walls) wallIds.add(w.id);
      for (const s of f.spaces) {
        spaceIds.add(s.id);
        for (const ring of s.polygon) {
          const [fx, fy] = ring[0];
          const [lx, ly] = ring[ring.length - 1];
          if (fx !== lx || fy !== ly) {
            errors.push(`Space '${s.id}' polygon ring is not closed`);
          }
        }
        if (s.department_id && !deptIds.has(s.department_id)) {
          errors.push(`Space '${s.id}' references unknown department_id '${s.department_id}'`);
        }
        if (s.provenance.source_id && !sourceIds.has(s.provenance.source_id)) {
          errors.push(`Space '${s.id}' references unknown source_id '${s.provenance.source_id}'`);
        }
      }
      for (const o of f.openings) {
        if (o.wall_id && !wallIds.has(o.wall_id)) {
          errors.push(`Opening '${o.id}' references unknown wall_id '${o.wall_id}'`);
        }
        for (const sid of o.connects_space_ids) {
          if (!spaceIds.has(sid)) {
            errors.push(`Opening '${o.id}' connects unknown space_id '${sid}'`);
          }
        }
      }
    }
  }

  assertUnique(navGraph.nodes.map((n) => n.id), "NavNode ID", errors);
  assertUnique(navGraph.edges.map((e) => e.id), "NavEdge ID", errors);
  assertUnique(qrAnchors.anchors.map((a) => a.id), "QrAnchor ID", errors);
  assertUnique(qrAnchors.anchors.map((a) => a.short_code), "QrAnchor short_code", errors);

  const nodeById = new Map(navGraph.nodes.map((n) => [n.id, n]));
  const vcIds = new Set(facility.vertical_connectors.map((vc) => vc.id));

  for (const n of navGraph.nodes) {
    if (!floorById.has(n.floor_id)) {
      errors.push(`NavNode '${n.id}' references unknown floor_id '${n.floor_id}'`);
    } else if (floorById.get(n.floor_id) !== n.building_id) {
      errors.push(`NavNode '${n.id}' building_id mismatch for floor '${n.floor_id}'`);
    }
    if (facility.status === "published" && !n.verified) {
      errors.push(`NavNode '${n.id}' is unverified in published bundle`);
    }
  }

  for (const e of navGraph.edges) {
    if (e.from_node_id === e.to_node_id) {
      errors.push(`NavEdge '${e.id}' is a self-loop`);
    }
    const fromNode = nodeById.get(e.from_node_id);
    const toNode = nodeById.get(e.to_node_id);
    if (!fromNode) {
      errors.push(`NavEdge '${e.id}' references unknown from_node_id '${e.from_node_id}'`);
    }
    if (!toNode) {
      errors.push(`NavEdge '${e.id}' references unknown to_node_id '${e.to_node_id}'`);
    }
    if (fromNode && toNode && fromNode.floor_id !== toNode.floor_id) {
      if (e.mode === "walk") {
        errors.push(`NavEdge '${e.id}' crosses floors using invalid mode 'walk'`);
      }
      if (!e.vertical_connector_id || !vcIds.has(e.vertical_connector_id)) {
        errors.push(`NavEdge '${e.id}' crosses floors without valid vertical_connector_id`);
      }
    }
    if (e.mode === "stairs" && e.accessibility.step_free) {
      errors.push(`NavEdge '${e.id}' has mode 'stairs' but step_free=true`);
    }
    if (facility.status === "published" && !e.verified) {
      errors.push(`NavEdge '${e.id}' is unverified in published bundle`);
    }
  }

  const comps = countConnectedComponents(navGraph);
  if (facility.status === "published") {
    if (!navGraph.validation.is_valid || navGraph.validation.blocking_errors > 0) {
      errors.push("Published nav_graph has validation.is_valid=false or blocking_errors > 0");
    }
    if (comps > 1) {
      errors.push(`Navigation graph is disconnected (${comps} components)`);
    }
    for (const iss of facility.verification_issues) {
      if (iss.severity === "blocking") {
        errors.push(`Published facility has blocking issue '${iss.id}': ${iss.code}`);
      }
    }
  }

  for (const vc of facility.vertical_connectors) {
    if (facility.status === "published" && !vc.verified) {
      errors.push(`VerticalConnector '${vc.id}' is unverified in published bundle`);
    }
    for (const stop of vc.stops) {
      if (!floorById.has(stop.floor_id)) {
        errors.push(`VerticalConnector '${vc.id}' stop references unknown floor_id '${stop.floor_id}'`);
      }
      if (!spaceIds.has(stop.space_id)) {
        errors.push(`VerticalConnector '${vc.id}' stop references unknown space_id '${stop.space_id}'`);
      }
      if (!nodeById.has(stop.nav_node_id)) {
        errors.push(`VerticalConnector '${vc.id}' stop references unknown nav_node_id '${stop.nav_node_id}'`);
      }
    }
  }

  for (const a of qrAnchors.anchors) {
    if (!floorById.has(a.floor_id)) {
      errors.push(`QrAnchor '${a.id}' references unknown floor_id '${a.floor_id}'`);
    }
    const node = nodeById.get(a.nav_node_id);
    if (!node) {
      errors.push(`QrAnchor '${a.id}' references unknown nav_node_id '${a.nav_node_id}'`);
    } else {
      if (node.building_id !== a.building_id || node.floor_id !== a.floor_id) {
        errors.push(`QrAnchor '${a.id}' building/floor mismatch with NavNode '${node.id}'`);
      }
      const eps = 1e-3;
      if (
        Math.abs(a.position.x - node.x) > eps ||
        Math.abs(a.position.y - node.y) > eps ||
        Math.abs(a.position.z_m - node.z_m) > eps
      ) {
        errors.push(`QrAnchor '${a.id}' coordinates do not match NavNode '${node.id}'`);
      }
    }
    if (facility.status === "published" && !a.verified) {
      errors.push(`QrAnchor '${a.id}' is unverified in published bundle`);
    }
  }

  for (const entry of searchIndex.entries) {
    if (!floorById.has(entry.floor_id)) {
      errors.push(`SearchIndex entry '${entry.id}' references unknown floor_id '${entry.floor_id}'`);
    }
    if (!nodeById.has(entry.nav_node_id)) {
      errors.push(`SearchIndex entry '${entry.id}' references unknown nav_node_id '${entry.nav_node_id}'`);
    }
  }

  return errors;
}

function assertClose(actual: number, expected: number, label: string, eps = 1e-6) {
  if (Math.abs(actual - expected) > eps) {
    throw new Error(`Math assertion failed for ${label}: expected ${expected}, got ${actual}`);
  }
}

function runMathTests() {
  // 1. Compass-to-facility headings at 0, 90, 180, 270 for unrotated & rotated floor plans
  for (const h of [0, 90, 180, 270]) {
    assertClose(trueHeadingToFacility(h, 0), h, `unrotated h=${h}`);
  }
  assertClose(trueHeadingToFacility(0, 90), 270, "rotated 90deg, true N");
  assertClose(trueHeadingToFacility(90, 90), 0, "rotated 90deg, true E");
  assertClose(trueHeadingToFacility(180, 90), 90, "rotated 90deg, true S");
  assertClose(trueHeadingToFacility(270, 90), 180, "rotated 90deg, true W");
  assertClose(trueHeadingToFacility(18.5, 18.5), 0, "City General true bearing aligns to +Y");
  assertClose(trueHeadingToFacility(108.5, 18.5), 90, "City General +90 aligns to +X");
  assertClose(trueHeadingToFacility(198.5, 18.5), 180, "City General +180 aligns to -Y");
  assertClose(trueHeadingToFacility(288.5, 18.5), 270, "City General +270 aligns to -X");

  // 2. QR anchor visitor heading reset
  assertClose(visitorHeadingFromQrAnchor(180), 0, "QR facing South -> visitor faces North");
  assertClose(visitorHeadingFromQrAnchor(0), 180, "QR facing North -> visitor faces South");
  assertClose(visitorHeadingFromQrAnchor(90), 270, "QR facing East -> visitor faces West");

  // 3. CoordinateTransform T * R * S * p (non-uniform scale + 90deg CCW rotation + translation)
  const [tx, ty] = applyCoordinateTransform(1000, 2000, {
    source_units: "mm",
    scale_x: 0.001,
    scale_y: 0.002,
    rotation_deg: 90,
    translate_x: 5,
    translate_y: 3,
    calibration_method: "two_point_manual",
    calibration_verified: true,
  });
  // Scaled: (1, 4) -> rotated 90 CCW: (-4, 1) -> translated: (1, 4)
  assertClose(tx, 1, "transform X");
  assertClose(ty, 4, "transform Y");

  // 4. Three.js right-handed Y-up mapping
  const [x3, y3, z3] = facilityToThree(12.5, 8.0, 4.0);
  assertClose(x3, 12.5, "three.x");
  assertClose(y3, 4.0, "three.y");
  assertClose(z3, -8.0, "three.z");

  console.log("PASS math tests: headings (0/90/180/270 + rotated), QR reset, affine transform, Three.js mapping");
}

function runNavGraphNegativeTests(
  manifest: BundleManifest,
  facility: FacilityModel,
  navGraph: NavigationGraph,
  qrAnchors: QrAnchorCollection,
  searchIndex: SearchIndex
) {
  // 1. Disconnected component
  const disconnected: NavigationGraph = structuredClone(navGraph);
  disconnected.edges = disconnected.edges.filter((e) => e.id !== "ed_f0_2");
  const discErrs = validateBundleReferences(manifest, facility, disconnected, qrAnchors, searchIndex);
  if (!discErrs.some((e) => e.includes("disconnected"))) {
    throw new Error("Expected disconnected graph failure");
  }

  // 2. Invalid edge node ref
  const badEdge: NavigationGraph = structuredClone(navGraph);
  badEdge.edges[0].to_node_id = "nd_ghost";
  const badEdgeErrs = validateBundleReferences(manifest, facility, badEdge, qrAnchors, searchIndex);
  if (!badEdgeErrs.some((e) => e.includes("nd_ghost"))) {
    throw new Error("Expected invalid edge node reference failure");
  }

  // 3. Missing vertical connector on cross-floor edge
  const noVc: NavigationGraph = structuredClone(navGraph);
  noVc.edges.find((e) => e.id === "ed_vc_elev_a")!.vertical_connector_id = null;
  const noVcErrs = validateBundleReferences(manifest, facility, noVc, qrAnchors, searchIndex);
  if (!noVcErrs.some((e) => e.includes("vertical_connector_id"))) {
    throw new Error("Expected missing vertical_connector_id failure");
  }

  // 4. Invalid cross-floor walk edge
  const walkCross: NavigationGraph = structuredClone(navGraph);
  walkCross.edges.find((e) => e.id === "ed_vc_elev_a")!.mode = "walk";
  const walkErrs = validateBundleReferences(manifest, facility, walkCross, qrAnchors, searchIndex);
  if (!walkErrs.some((e) => e.includes("invalid mode 'walk'"))) {
    throw new Error("Expected invalid cross-floor walk mode failure");
  }

  // 5. Inaccessible step-free route (disable elevator)
  const noElev: NavigationGraph = structuredClone(navGraph);
  noElev.edges = noElev.edges.filter((e) => e.id !== "ed_vc_elev_a");
  if (canReachStepFree(noElev, "nd_f0_ent", "nd_f1_cardio")) {
    throw new Error("Step-free route should NOT be reachable without elevator");
  }
  if (!canReachStepFree(navGraph, "nd_f0_ent", "nd_f1_cardio")) {
    throw new Error("Step-free route SHOULD be reachable with valid elevator");
  }

  console.log("PASS nav graph tests: disconnected, bad edge, missing VC, cross-floor walk, step-free reachability");
}

function main() {
  const ajv = createValidator();
  const validDir = path.join(ROOT, "fixtures", "mock-hospital", "valid");
  const invalidDir = path.join(ROOT, "fixtures", "mock-hospital", "invalid");

  const manifest = loadJson<BundleManifest>(path.join(validDir, "manifest.json"));
  const facility = loadJson<FacilityModel>(path.join(validDir, "facility.json"));
  const navGraph = loadJson<NavigationGraph>(path.join(validDir, "nav_graph.json"));
  const qrAnchors = loadJson<QrAnchorCollection>(path.join(validDir, "qr_anchors.json"));
  const searchIndex = loadJson<SearchIndex>(path.join(validDir, "search_index.json"));
  const posValid = loadJson(path.join(validDir, "position_estimate_sample.json"));
  const posLost = loadJson(path.join(validDir, "position_estimate_lost.json"));

  const checks: Array<[string, string, unknown]> = [
    ["manifest.json", "https://hospital-platform.local/contracts/v1/bundle_manifest.schema.json", manifest],
    ["facility.json", "https://hospital-platform.local/contracts/v1/facility.schema.json", facility],
    ["nav_graph.json", "https://hospital-platform.local/contracts/v1/nav_graph.schema.json", navGraph],
    ["qr_anchors.json", "https://hospital-platform.local/contracts/v1/qr_anchors.schema.json", qrAnchors],
    ["search_index.json", "https://hospital-platform.local/contracts/v1/search_index.schema.json", searchIndex],
    ["position_estimate_sample.json", "https://hospital-platform.local/contracts/v1/position_estimate.schema.json", posValid],
    ["position_estimate_lost.json", "https://hospital-platform.local/contracts/v1/position_estimate.schema.json", posLost],
  ];

  let failed = false;
  for (const [label, schemaId, data] of checks) {
    const validate = ajv.getSchema(schemaId);
    if (!validate || !validate(data)) {
      console.error(`FAIL schema: ${label}`, validate?.errors);
      failed = true;
    } else {
      console.log(`PASS schema: ${label}`);
    }
  }

  const hashErrors = validateManifestChecksums(validDir, manifest);
  if (hashErrors.length > 0) {
    console.error("FAIL manifest checksums:", hashErrors);
    failed = true;
  } else {
    console.log("PASS manifest integrity: SHA-256 & byte sizes verified");
  }

  const refErrors = validateBundleReferences(manifest, facility, navGraph, qrAnchors, searchIndex);
  if (refErrors.length > 0) {
    console.error("FAIL references:", refErrors);
    failed = true;
  } else {
    console.log("PASS referential integrity & publish gate: valid mock-hospital bundle");
  }

  const brokenQr = loadJson<QrAnchorCollection>(path.join(invalidDir, "broken_qr_node.json"));
  const brokenQrRefs = validateBundleReferences(manifest, facility, navGraph, brokenQr, searchIndex);
  if (brokenQrRefs.length === 0) {
    console.error("FAIL negative test: broken_qr_node.json unexpectedly passed");
    failed = true;
  } else {
    console.log(`PASS negative test: broken_qr_node.json rejected (${brokenQrRefs[0]})`);
  }

  const missingFloor = loadJson(path.join(invalidDir, "missing_floor_id.json"));
  const validatePos = ajv.getSchema("https://hospital-platform.local/contracts/v1/position_estimate.schema.json");
  if (!validatePos || validatePos(missingFloor)) {
    console.error("FAIL negative test: missing_floor_id.json unexpectedly passed");
    failed = true;
  } else {
    console.log("PASS negative test: missing_floor_id.json rejected by schema");
  }

  runMathTests();
  runNavGraphNegativeTests(manifest, facility, navGraph, qrAnchors, searchIndex);

  if (failed) process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
