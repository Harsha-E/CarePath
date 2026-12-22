/**
 * LocalStorage-backed adapter implementing clean Auth, Project, and Publish service contracts.
 * Swap cleanly for HTTP API adapters once teammate backend URLs are connected.
 */

import type {
  BundleManifest,
  FacilityModel,
  SearchIndex,
} from "../../../../contracts/ts/index.ts";
import { sha256HexBrowser } from "./jobStateMachine.ts";
import { validateFacilityForPublish } from "./publishValidator.ts";
import { createDemoHospitalProject } from "./sampleHospital.ts";
import type { AuthUser, HospitalProject, PublishedSnapshot } from "./types.ts";

const USER_KEY = "carepath_portal_user_v1";
const PROJECTS_KEY = "carepath_portal_projects_v1";

export function loadStoredUser(): AuthUser | null {
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? (JSON.parse(raw) as AuthUser) : null;
  } catch {
    return null;
  }
}

export function saveStoredUser(user: AuthUser | null): void {
  if (!user) localStorage.removeItem(USER_KEY);
  else localStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function loadStoredProjects(tenantId: string): HospitalProject[] {
  try {
    const raw = localStorage.getItem(PROJECTS_KEY);
    const all = raw ? (JSON.parse(raw) as HospitalProject[]) : [];
    return all.filter((p) => p.tenant_id === tenantId);
  } catch {
    return [];
  }
}

export function saveStoredProjects(tenantId: string, projects: HospitalProject[]): void {
  try {
    const raw = localStorage.getItem(PROJECTS_KEY);
    const all = raw ? (JSON.parse(raw) as HospitalProject[]) : [];
    const others = all.filter((p) => p.tenant_id !== tenantId);
    localStorage.setItem(PROJECTS_KEY, JSON.stringify([...others, ...projects]));
  } catch {
    // Ignore storage quota errors in local preview mode.
  }
}

export function createEmptyProject(
  tenantId: string,
  name: string,
  address: string,
  actorName: string
): HospitalProject {
  const now = new Date().toISOString();
  const suffix = Math.random().toString(36).slice(2, 8);
  const facId = `fac_${suffix}`;
  const bldId = `bld_${suffix}`;
  const flrId = `flr_${suffix}_00`;

  const draft: FacilityModel = {
    schema_version: "1.0.0",
    tenant_id: tenantId,
    facility_id: facId,
    version_id: "ver_0001_draft",
    status: "draft",
    name,
    updated_at: now,
    provenance_sources: [],
    departments: [
      { id: "dep_general", name: "General Medicine", color_hex: "#0f766e" },
      { id: "dep_emergency", name: "Emergency", color_hex: "#dc2626" },
    ],
    buildings: [
      {
        id: bldId,
        name: "Main Building",
        true_north_offset_deg: 0,
        north_offset_verified: false,
        geo_reference: null,
        floors: [
          {
            id: flrId,
            floor_index: 0,
            floor_label: "G",
            elevation_m: 0,
            floor_to_floor_height_m: 4.0,
            bounds_m: { min_x: 0, min_y: 0, max_x: 24, max_y: 14 },
            transform: {
              source_units: "unknown",
              scale_x: 1,
              scale_y: 1,
              rotation_deg: 0,
              translate_x: 0,
              translate_y: 0,
              calibration_method: "uncalibrated",
              calibration_verified: false,
            },
            walls: [],
            spaces: [],
            openings: [],
            pois: [],
          },
        ],
      },
    ],
    vertical_connectors: [],
    verification_issues: [
      {
        id: `iss_init_${flrId}`,
        severity: "blocking",
        code: "UNCALIBRATED_SCALE",
        floor_id: flrId,
        entity_ref: { kind: "floor", id: flrId },
        location: [12, 7],
        message: "Upload a floor plan and calibrate scale before publishing.",
      },
    ],
  };

  return {
    id: facId,
    tenant_id: tenantId,
    name,
    address,
    created_at: now,
    updated_at: now,
    draft,
    nav_graph_draft: {
      schema_version: "1.0.0",
      facility_id: facId,
      version_id: "ver_0001_draft",
      validation: {
        is_valid: false,
        blocking_errors: 1,
        warnings: 0,
        connected_components: 1,
        validated_at: now,
      },
      nodes: [
        {
          id: `nd_${suffix}_ent`,
          building_id: bldId,
          floor_id: flrId,
          x: 12,
          y: 2,
          z_m: 0,
          kind: "entrance",
          space_id: null,
          label: "Main Entrance",
          verified: false,
        },
      ],
      edges: [],
    },
    qr_anchors_draft: {
      schema_version: "1.0.0",
      facility_id: facId,
      version_id: "ver_0001_draft",
      anchors: [],
    },
    jobs: [],
    published: [],
    history: [
      {
        id: `hist_${Date.now()}`,
        timestamp: now,
        actor: actorName,
        summary: `Created project "${name}".`,
      },
    ],
  };
}

export function getPublishBlockers(project: HospitalProject): string[] {
  return validateFacilityForPublish(
    project.tenant_id,
    project.draft,
    project.nav_graph_draft,
    project.qr_anchors_draft
  ).blockers;
}

export async function publishProjectSnapshot(
  project: HospitalProject,
  actorName: string
): Promise<PublishedSnapshot> {
  const now = new Date().toISOString();
  const report = validateFacilityForPublish(
    project.tenant_id,
    project.draft,
    project.nav_graph_draft,
    project.qr_anchors_draft,
    now
  );
  if (!report.isValid) {
    throw new Error(`Publish gate blocked (${report.blockers.length} error(s)): ${report.blockers[0]}`);
  }

  const nextNum = project.published.length + 1;
  const versionId = `ver_${String(nextNum).padStart(4, "0")}`;

  const facility: FacilityModel = {
    ...structuredClone(project.draft),
    version_id: versionId,
    status: "published",
    updated_at: now,
  };
  // Preserve the EXACT independently computed validation summary — never force is_valid=true.
  const navGraph = {
    ...structuredClone(project.nav_graph_draft),
    version_id: versionId,
    validation: report.navValidation,
  };
  const origin =
    typeof window !== "undefined" && window.location?.origin
      ? window.location.origin
      : "https://care-path.pages.dev";

  const qrAnchors = {
    ...structuredClone(project.qr_anchors_draft),
    facility_id: facility.facility_id,
    version_id: versionId,
    anchors: project.qr_anchors_draft.anchors.map((a) => ({
      ...structuredClone(a),
      qr_url: `${origin}/?visit=1&fac=${encodeURIComponent(facility.facility_id)}&anchor=${encodeURIComponent(a.short_code)}&ver=${encodeURIComponent(versionId)}`,
      qr_payload: {
        ...a.qr_payload,
        fac: facility.facility_id,
        ver: versionId,
        qra: a.id,
      },
    })),
  };
  const searchIndex: SearchIndex = {
    schema_version: "1.0.0",
    facility_id: facility.facility_id,
    version_id: versionId,
    entries: facility.buildings.flatMap((b) =>
      b.floors.flatMap((f) =>
        f.pois
          .filter((p) => p.searchable)
          .map((p) => ({
            id: p.id,
            label: p.name,
            keywords: [p.name.toLowerCase(), p.category],
            floor_id: f.id,
            floor_label: f.floor_label,
            nav_node_id: p.nav_node_id,
          }))
      )
    ),
  };

  const encoder = new TextEncoder();
  const hashJson = async (obj: unknown) => {
    const bytes = encoder.encode(JSON.stringify(obj, null, 2));
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    return {
      sha256: await sha256HexBrowser(buf),
      size_bytes: bytes.byteLength,
    };
  };

  const [fHash, nHash, qHash, sHash] = await Promise.all([
    hashJson(facility),
    hashJson(navGraph),
    hashJson(qrAnchors),
    hashJson(searchIndex),
  ]);

  const manifest: BundleManifest = {
    schema_version: "1.0.0",
    tenant_id: project.tenant_id,
    facility_id: facility.facility_id,
    version_id: versionId,
    published_at: now,
    min_client_version: "1.0.0",
    files: {
      facility: { path: "facility.json", ...fHash },
      nav_graph: { path: "nav_graph.json", ...nHash },
      qr_anchors: { path: "qr_anchors.json", ...qHash },
      search_index: { path: "search_index.json", ...sHash },
    },
  };

  return {
    version_id: versionId,
    published_at: now,
    published_by: actorName,
    manifest,
    facility,
    nav_graph: navGraph,
    qr_anchors: qrAnchors,
    search_index: searchIndex,
    share_url: `${origin}/?visit=1&fac=${encodeURIComponent(facility.facility_id)}&ver=${encodeURIComponent(versionId)}`,
  };
}

export { createDemoHospitalProject };
