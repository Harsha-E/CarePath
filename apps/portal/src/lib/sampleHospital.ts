/**
 * Loads the canonical Phase 0 mock 2-floor hospital fixture as a ready-to-explore demo project.
 */

import facilityJson from "../../../../fixtures/mock-hospital/valid/facility.json";
import navGraphJson from "../../../../fixtures/mock-hospital/valid/nav_graph.json";
import qrAnchorsJson from "../../../../fixtures/mock-hospital/valid/qr_anchors.json";
import type {
  FacilityModel,
  NavigationGraph,
  QrAnchorCollection,
} from "../../../../contracts/ts/index.ts";
import type { HospitalProject } from "./types.ts";

export function createDemoHospitalProject(tenantId: string, actorName: string): HospitalProject {
  const now = new Date().toISOString();
  const facility = structuredClone(facilityJson) as unknown as FacilityModel;
  const navGraph = structuredClone(navGraphJson) as unknown as NavigationGraph;
  const qrAnchors = structuredClone(qrAnchorsJson) as unknown as QrAnchorCollection;

  facility.tenant_id = tenantId;
  facility.status = "draft";
  facility.version_id = "ver_0001_draft";
  facility.name = "King George Hospital, Vizag";
  facility.updated_at = now;

  navGraph.version_id = facility.version_id;
  qrAnchors.version_id = facility.version_id;

  return {
    id: facility.facility_id,
    tenant_id: tenantId,
    name: facility.name,
    address: "100 Medical Center Blvd, Campus A",
    created_at: now,
    updated_at: now,
    draft: facility,
    nav_graph_draft: navGraph,
    qr_anchors_draft: qrAnchors,
    jobs: [
      {
        job_id: "job_demo_g",
        tenant_id: tenantId,
        facility_id: facility.facility_id,
        floor_id: "flr_main_00",
        source_id: "src_f0",
        filename: "main_block_g.dxf",
        size_bytes: 184_320,
        sha256: facility.provenance_sources[0]?.sha256 ?? "0".repeat(64),
        detected_format: "dxf",
        adapter_id: "parser-ezdxf",
        state: "completed",
        stage: "done",
        progress_pct: 100,
        attempt: 1,
        max_attempts: 3,
        created_at: now,
        updated_at: now,
        completed_at: now,
        error: null,
        logs: [
          { timestamp: now, message: "Validated DXF header and SHA-256 checksum." },
          { timestamp: now, message: "Extracted 5 walls, 5 spaces, 1 double door, 2 POIs." },
          { timestamp: now, message: "Built navigation graph (connected_components=1)." },
        ],
      },
      {
        job_id: "job_demo_l1",
        tenant_id: tenantId,
        facility_id: facility.facility_id,
        floor_id: "flr_main_01",
        source_id: "src_f1",
        filename: "main_block_l1.dxf",
        size_bytes: 162_816,
        sha256: facility.provenance_sources[1]?.sha256 ?? "0".repeat(64),
        detected_format: "dxf",
        adapter_id: "parser-ezdxf",
        state: "completed",
        stage: "done",
        progress_pct: 100,
        attempt: 1,
        max_attempts: 3,
        created_at: now,
        updated_at: now,
        completed_at: now,
        error: null,
        logs: [
          { timestamp: now, message: "Validated DXF header and SHA-256 checksum." },
          { timestamp: now, message: "Extracted 5 walls, 4 spaces, 1 door, 1 OPD POI." },
          { timestamp: now, message: "Linked Elevator Bank A & Stairwell A to Ground Floor." },
        ],
      },
    ],
    published: [],
    history: [
      {
        id: `hist_${Date.now()}`,
        timestamp: now,
        actor: actorName,
        summary: "Seeded King George Hospital, Vizag 2-floor canonical fixture (draft).",
      },
    ],
  };
}
