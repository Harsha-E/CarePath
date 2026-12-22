/**
 * CarePath — Server-Side Hospital Project Migration Script (Firebase Admin SDK)
 *
 * Safely migrates the canonical 2-floor hospital project into an authorized
 * destination Firebase Auth account (e.g., hospital@gov.in) WITHOUT client-side
 * tenant_id tampering, hardcoded credentials, or silent overwrites.
 *
 * Prerequisites (owner-supplied, NEVER committed):
 *   1. Install Admin SDK: npm --prefix apps/portal install --save-dev firebase-admin
 *   2. Set GOOGLE_APPLICATION_CREDENTIALS=/path/to/carepath-67e3a-service-account.json
 *
 * Usage:
 *   Dry-run (default, read-only validation):
 *     node --experimental-strip-types scripts/migrate_hospital_project.mjs \
 *       --dest-email hospital@gov.in \
 *       --source-fixture fixtures/mock-hospital/valid
 *
 *   Execute (atomic write + audit log + rollback snapshot):
 *     node --experimental-strip-types scripts/migrate_hospital_project.mjs \
 *       --dest-email hospital@gov.in \
 *       --source-fixture fixtures/mock-hospital/valid \
 *       --execute
 */

import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { serializeProjectForFirestore } from "../apps/portal/src/lib/firestoreCodec.ts";

const portalRequire = createRequire(new URL("../apps/portal/package.json", import.meta.url));

function argValue(flag) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

const destEmail = argValue("--dest-email");
const sourceFixtureDir = argValue("--source-fixture") ?? "fixtures/mock-hospital/valid";
const sourceTenant = argValue("--source-tenant");
const sourceProjectId = argValue("--project-id");
const execute = process.argv.includes("--execute");

if (!destEmail || !destEmail.includes("@")) {
  console.error("ERROR: --dest-email <email> is required.");
  process.exit(1);
}

const useAdc = process.argv.includes("--use-adc");
if (!process.env.GOOGLE_APPLICATION_CREDENTIALS && !useAdc) {
  console.error(
    "BLOCKED: Set GOOGLE_APPLICATION_CREDENTIALS or pass --use-adc (after `gcloud auth application-default login`)."
  );
  process.exit(2);
}

function sha256Hex(str) {
  return crypto.createHash("sha256").update(str, "utf8").digest("hex");
}

function loadSchemaValidators() {
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  addFormats(ajv);
  ajv.addSchema(JSON.parse(fs.readFileSync("contracts/v1/common.schema.json", "utf8")));
  return {
    facility: ajv.compile(JSON.parse(fs.readFileSync("contracts/v1/facility.schema.json", "utf8"))),
    navGraph: ajv.compile(JSON.parse(fs.readFileSync("contracts/v1/nav_graph.schema.json", "utf8"))),
    qrAnchors: ajv.compile(JSON.parse(fs.readFileSync("contracts/v1/qr_anchors.schema.json", "utf8"))),
  };
}

function loadFixtureProject(dir, destTenantId) {
  const facility = JSON.parse(fs.readFileSync(path.join(dir, "facility.json"), "utf8"));
  const navGraph = JSON.parse(fs.readFileSync(path.join(dir, "nav_graph.json"), "utf8"));
  const qrAnchors = JSON.parse(fs.readFileSync(path.join(dir, "qr_anchors.json"), "utf8"));
  const now = new Date().toISOString();

  facility.tenant_id = destTenantId;
  facility.status = "draft";
  facility.version_id = "ver_0001_draft";
  facility.updated_at = now;
  navGraph.version_id = facility.version_id;
  qrAnchors.version_id = facility.version_id;

  return {
    id: facility.facility_id,
    tenant_id: destTenantId,
    name: facility.name,
    address: "Imported from canonical fixture",
    created_at: now,
    updated_at: now,
    draft: facility,
    nav_graph_draft: navGraph,
    qr_anchors_draft: qrAnchors,
    jobs: [],
    published: [],
    history: [
      {
        id: `mig_${Date.now()}`,
        timestamp: now,
        actor: "admin-sdk-migration",
        summary: `Migrated 2-floor hospital project from ${dir} into ${destTenantId}.`,
      },
    ],
  };
}

async function main() {
  const { initializeApp, applicationDefault } = portalRequire("firebase-admin/app");
  const { getAuth } = portalRequire("firebase-admin/auth");
  const { getFirestore } = portalRequire("firebase-admin/firestore");

  const app = initializeApp({
    credential: applicationDefault(),
    projectId: "carepath-67e3a",
  });
  const auth = getAuth(app);
  const db = getFirestore(app);

  // 1. Validate destination account exists in Firebase Auth
  const destUser = await auth.getUserByEmail(destEmail);
  const destTenantId = destUser.customClaims?.tenant_id || `tnt_${destUser.uid.slice(0, 12)}`;
  console.log(`DESTINATION: email=${destUser.email} uid=${destUser.uid} tenant=${destTenantId}`);

  // 2. Load source project (fixture or existing Firestore tenant)
  let sourceRef = null;
  let project;
  if (sourceTenant && sourceProjectId) {
    sourceRef = db.doc(`tenants/${sourceTenant}/projects/${sourceProjectId}`);
    const snap = await sourceRef.get();
    if (!snap.exists) {
      throw new Error(`Source project not found: tenants/${sourceTenant}/projects/${sourceProjectId}`);
    }
    const raw = snap.data();
    project = {
      id: raw.id,
      tenant_id: destTenantId,
      name: raw.name,
      address: raw.address,
      created_at: raw.created_at,
      updated_at: new Date().toISOString(),
      draft: { ...JSON.parse(raw.draft_json), tenant_id: destTenantId },
      nav_graph_draft: JSON.parse(raw.nav_graph_draft_json),
      qr_anchors_draft: JSON.parse(raw.qr_anchors_draft_json),
      jobs: JSON.parse(raw.jobs_json || "[]"),
      published: JSON.parse(raw.published_json || "[]"),
      history: [
        ...(raw.history || []),
        {
          id: `mig_${Date.now()}`,
          timestamp: new Date().toISOString(),
          actor: "admin-sdk-migration",
          summary: `Ownership migrated from ${sourceTenant} to ${destTenantId}.`,
        },
      ],
    };
  } else {
    project = loadFixtureProject(sourceFixtureDir, destTenantId);
  }

  // 3. Validate canonical CP-0 schemas BEFORE any write
  const validators = loadSchemaValidators();
  if (!validators.facility(project.draft)) {
    throw new Error(`Facility schema validation failed: ${JSON.stringify(validators.facility.errors)}`);
  }
  if (!validators.navGraph(project.nav_graph_draft)) {
    throw new Error(`NavGraph schema validation failed: ${JSON.stringify(validators.navGraph.errors)}`);
  }
  if (!validators.qrAnchors(project.qr_anchors_draft)) {
    throw new Error(`QrAnchors schema validation failed: ${JSON.stringify(validators.qrAnchors.errors)}`);
  }

  // 4. Encode flat Firestore envelope & compute integrity digest
  const encoded = serializeProjectForFirestore(project);
  if (!encoded.ok) {
    throw new Error(`Serialization failed: ${encoded.error}`);
  }
  const envelopeDigest = sha256Hex(JSON.stringify(encoded.data));

  const destRef = db.doc(`tenants/${destTenantId}/projects/${project.id}`);
  const existingDest = await destRef.get();
  if (existingDest.exists) {
    throw new Error(`Refusing to overwrite existing destination project: ${destRef.path}`);
  }

  console.log(
    `VALIDATED: id=${project.id} floors=${project.draft.buildings[0].floors.length} ` +
      `spaces=${project.draft.buildings[0].floors.reduce((a, f) => a + f.spaces.length, 0)} ` +
      `sha256=${envelopeDigest}`
  );

  if (!execute) {
    console.log("DRY RUN COMPLETE: No Firestore writes performed. Re-run with --execute to migrate.");
    return;
  }

  // 5. Write rollback snapshot locally before mutating Firestore
  const backupPath = path.join(
    ".migration_backups",
    `${project.id}_${Date.now()}.json`
  );
  fs.mkdirSync(path.dirname(backupPath), { recursive: true });
  fs.writeFileSync(backupPath, JSON.stringify(encoded.data, null, 2), "utf8");
  console.log(`ROLLBACK_SNAPSHOT: ${backupPath}`);

  // 6. Atomic write: destination project + user doc + member doc + immutable audit log
  const auditRef = db.collection("migration_audit_logs").doc();
  await db.runTransaction(async (tx) => {
    tx.set(destRef, encoded.data);
    tx.set(
      db.doc(`tenants/${destTenantId}/members/${destUser.uid}`),
      {
        uid: destUser.uid,
        email: destUser.email,
        role: "admin",
        assigned_at: new Date().toISOString(),
        assigned_by: "admin-sdk-migration",
      },
      { merge: true }
    );
    tx.set(
      db.doc(`users/${destUser.uid}`),
      {
        tenant_id: destTenantId,
        role: "admin",
        hospital_name: project.name,
        email: destUser.email,
        created_at: new Date().toISOString(),
      },
      { merge: true }
    );
    tx.set(auditRef, {
      action: "PROJECT_MIGRATION",
      source: sourceRef ? sourceRef.path : sourceFixtureDir,
      destination: destRef.path,
      dest_uid: destUser.uid,
      dest_email: destUser.email,
      sha256: envelopeDigest,
      executed_at: new Date().toISOString(),
      rollback_snapshot: backupPath,
    });
  });

  console.log(`MIGRATION_COMMITTED: ${destRef.path} audit=${auditRef.id}`);
}

main().catch((err) => {
  console.error("MIGRATION_FAILED:", err?.message || err);
  process.exit(1);
});
