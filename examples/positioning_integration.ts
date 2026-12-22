/**
 * Minimal Independent Positioning Client Integration Example
 * Demonstrates:
 *  1. Loading & verifying the published mock hospital bundle manifest (SHA-256 + sizes).
 *  2. Resolving a scanned QR anchor (`qra_001`) into an initial visitor pose & heading.
 *  3. Placing a `PositionEstimate` into the facility frame and Three.js Y-up coordinates.
 *  4. Handling a floor transition safely without inventing coordinates.
 */

import fs from "node:fs";
import path from "node:path";
import {
  facilityToThree,
  visitorHeadingFromQrAnchor,
  type BundleManifest,
  type FacilityModel,
  type PositionEstimate,
  type QrAnchorCollection,
} from "../contracts/ts/index.ts";
import { validateManifestChecksums } from "../contracts/ts/validate.ts";

const BUNDLE_DIR = path.resolve(import.meta.dirname, "../fixtures/mock-hospital/valid");

const manifest: BundleManifest = JSON.parse(
  fs.readFileSync(path.join(BUNDLE_DIR, "manifest.json"), "utf-8")
);
const checksumErrors = validateManifestChecksums(BUNDLE_DIR, manifest);
if (checksumErrors.length > 0) {
  throw new Error(`Bundle integrity check failed: ${checksumErrors.join("; ")}`);
}

const facility: FacilityModel = JSON.parse(
  fs.readFileSync(path.join(BUNDLE_DIR, manifest.files.facility.path), "utf-8")
);
const qrAnchors: QrAnchorCollection = JSON.parse(
  fs.readFileSync(path.join(BUNDLE_DIR, manifest.files.qr_anchors.path), "utf-8")
);

function placeEstimateOnMap(est: PositionEstimate) {
  if (est.status === "lost" || est.floor_id === null || est.x === null || est.y === null) {
    console.log(`[seq ${est.sequence}] status=${est.status} -> hide marker (no fake coords)`);
    return;
  }
  const building = facility.buildings.find((b) => b.id === est.building_id);
  const floor = building?.floors.find((f) => f.id === est.floor_id);
  if (!building || !floor) {
    console.log(`[seq ${est.sequence}] Unknown building/floor reference`);
    return;
  }
  const [tx, ty, tz] = facilityToThree(est.x, est.y, floor.elevation_m);
  console.log(
    `[seq ${est.sequence}] status=${est.status} floor=${floor.floor_label} (${floor.id}) ` +
      `facility=(${est.x.toFixed(2)}, ${est.y.toFixed(2)}) hdg=${est.heading_deg}° ` +
      `three=(${tx.toFixed(2)}, ${ty.toFixed(2)}, ${tz.toFixed(2)})`
  );
}

// 1. Visitor scans QR sticker MB-G-ENT (qra_001) facing South wall normal (180°)
const anchor = qrAnchors.anchors.find((a) => a.id === "qra_001")!;
const qrEstimate: PositionEstimate = {
  schema_version: "1.0.0",
  facility_id: manifest.facility_id,
  version_id: manifest.version_id,
  building_id: anchor.building_id,
  floor_id: anchor.floor_id,
  target_floor_id: null,
  x: anchor.position.x,
  y: anchor.position.y,
  z_m: anchor.position.z_m,
  heading_deg: visitorHeadingFromQrAnchor(anchor.facing_heading_deg),
  heading_reference: "facility",
  accuracy_radius_m: 0.35,
  heading_accuracy_deg: 5.0,
  confidence: 0.98,
  source: "qr_anchor",
  last_anchor_id: anchor.id,
  sequence: 1,
  timestamp_ms: Date.now(),
  status: "tracking",
};

// 2. Visitor walks north 5.5m into Main Lobby via PDR
const pdrEstimate: PositionEstimate = {
  ...qrEstimate,
  y: 6.0,
  source: "pdr_fused",
  accuracy_radius_m: 0.9,
  confidence: 0.91,
  sequence: 2,
  timestamp_ms: Date.now() + 5000,
};

// 3. Visitor enters Elevator Bank A (no fake coordinates during transition)
const transitionEstimate: PositionEstimate = {
  ...pdrEstimate,
  building_id: null,
  floor_id: null,
  target_floor_id: "flr_main_01",
  x: null,
  y: null,
  z_m: null,
  heading_deg: null,
  heading_accuracy_deg: null,
  confidence: 0.5,
  sequence: 3,
  timestamp_ms: Date.now() + 18000,
  status: "floor_transition",
};

placeEstimateOnMap(qrEstimate);
placeEstimateOnMap(pdrEstimate);
placeEstimateOnMap(transitionEstimate);
