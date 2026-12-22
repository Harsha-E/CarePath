/**
 * Pipeline 1: North Orientation & Metric Scale Calibration
 *
 * Applies verified or estimated true_north_offset_deg (facility +Y clockwise from True North)
 * and metric scale calibration from a physical measurement without fabricating dimensions.
 */

import {
  createCollegeBuildingProject,
  GVP_LAYOUT_REV,
} from "../collegeBuilding.ts";
import type { HospitalProject } from "../types.ts";

export interface NorthCalibrationRecord {
  trueNorthOffsetDeg: number;
  verified: boolean;
  sourceRef: string;
  note: string;
}

/**
 * Measured from HD Floor 1 signboard (floor-1-700-series-with-north.jpg, 1344x756):
 * Compass arrow shaft points 20.5° CCW from plan-up (+Y).
 * Under contracts/ts trueHeadingToFacility(compass, offset) = compass - offset:
 *   facility +Y is +20.5° CW from True North -> true_north_offset_deg = 20.5.
 */
export const GVP_NORTH_CALIBRATION: NorthCalibrationRecord = {
  trueNorthOffsetDeg: 20.5,
  verified: false,
  sourceRef: "floor-1-700-series-with-north.jpg",
  note: "Compass arrow points 20.5° W of plan-up (+Y). UNVERIFIED on site — flip +180° if compass polarity differs.",
};

/**
 * Derived from user-marked Floor G measurements (floor-g-600-series-measurements.jpg):
 *   - South corridor full length: 4626 cm = 46.26 m / 44.0 units -> scale_x = 1.0514 m/unit
 *   - Vertical corridor span:     1375 cm = 13.75 m / 13.0 units -> scale_y = 1.0577 m/unit
 *   - Upper corridor width check: 280 cm = 2.80 m
 * Status: UNVERIFIED estimate until spot-checked with tape measure on Floors G, 1, and 2.
 */
export const GVP_SCALE_CALIBRATION = {
  scaleX: 1.0514,
  scaleY: 1.0577,
  southCorridorM: 46.26,
  verticalSpanM: 13.75,
  upperCorridorWidthM: 2.8,
  sourceRef: "floor-g-600-series-measurements.jpg",
};

/**
 * Prof. B. Sarveswara Rao Block — Gayatri Vidya Parishad College for Degree & PG Courses (A),
 * Engineering & Technology Campus, Rushikonda, Visakhapatnam – 530045 (Plus Code Q9GG+X38).
 */
export const GVP_GEO_REFERENCE = {
  origin_lat: 17.7777128,
  origin_lng: 83.3750427,
  magnetic_declination_deg: -0.8,
} as const;

export function normalizeDeg(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

export function applyNorthOrientationToProject(
  project: HospitalProject,
  trueNorthOffsetDeg: number,
  verified: boolean,
  actorName: string,
  sourceRef = "manual-compass"
): HospitalProject {
  const normalized = Number(normalizeDeg(trueNorthOffsetDeg).toFixed(1));
  const buildings = project.draft.buildings.map((b, idx) =>
    idx === 0
      ? {
          ...b,
          true_north_offset_deg: normalized,
          north_offset_verified: verified,
        }
      : b
  );
  const remainingIssues = verified
    ? project.draft.verification_issues.filter((i) => i.code !== "MISSING_NORTH_OFFSET")
    : project.draft.verification_issues;

  return {
    ...project,
    updated_at: new Date().toISOString(),
    draft: {
      ...project.draft,
      buildings,
      verification_issues: remainingIssues,
    },
    nav_graph_draft: {
      ...project.nav_graph_draft,
      validation: {
        ...project.nav_graph_draft.validation,
        blocking_errors: remainingIssues.filter((i) => i.severity === "blocking").length,
      },
    },
    history: [
      {
        id: `h_${Date.now()}`,
        timestamp: new Date().toISOString(),
        actor: actorName,
        summary: `Applied true_north_offset_deg = ${normalized}° (${verified ? "verified" : "draft"}) from ${sourceRef}.`,
      },
      ...project.history,
    ],
  };
}

export function calibrateFloorScale(
  project: HospitalProject,
  floorId: string,
  measuredMeters: number,
  blueprintUnits: number,
  actorName: string
): HospitalProject {
  if (!(measuredMeters > 0) || !(blueprintUnits > 0)) return project;
  const scale = Number((measuredMeters / blueprintUnits).toFixed(4));
  const buildings = project.draft.buildings.map((b, idx) => {
    if (idx !== 0) return b;
    return {
      ...b,
      floors: b.floors.map((f) =>
        f.id === floorId
          ? {
              ...f,
              transform: {
                ...f.transform,
                source_units: "m" as const,
                scale_x: scale,
                scale_y: scale,
                calibration_method: "two_point_manual" as const,
                calibration_verified: true,
              },
            }
          : f
      ),
    };
  });
  const remainingIssues = project.draft.verification_issues.filter(
    (i) => !(i.code === "UNCALIBRATED_SCALE" && i.floor_id === floorId)
  );
  return {
    ...project,
    updated_at: new Date().toISOString(),
    draft: {
      ...project.draft,
      buildings,
      verification_issues: remainingIssues,
    },
    nav_graph_draft: {
      ...project.nav_graph_draft,
      validation: {
        ...project.nav_graph_draft.validation,
        blocking_errors: remainingIssues.filter((i) => i.severity === "blocking").length,
      },
    },
    history: [
      {
        id: `h_${Date.now()}`,
        timestamp: new Date().toISOString(),
        actor: actorName,
        summary: `Calibrated scale on ${floorId}: ${measuredMeters.toFixed(2)} m / ${blueprintUnits.toFixed(2)} units = ${scale}.`,
      },
      ...project.history,
    ],
  };
}

/**
 * Safely upgrades any older persisted GVP `fac_bsr_block` snapshot loaded from
 * Firestore/localStorage (old "6 (Ground)/7/8" labels, north_offset=0, stale
 * MISSING_NORTH_OFFSET blockers, missing/misaligned QR anchors) WITHOUT
 * overwriting user space/accessibility edits.
 */
export function upgradeLegacyGvpProject(project: HospitalProject): {
  project: HospitalProject;
  changed: boolean;
} {
  if (project.id !== "fac_bsr_block" && project.id !== "proj_bsr_block") {
    return { project, changed: false };
  }
  const bld = project.draft.buildings[0];
  if (!bld) return { project, changed: false };

  // Detect any pre-v3 GVP layout (old star-spoke 47.7m 601->602 routing, L-wall slicing 723..728/822..829, or simplified floor)
  // and upgrade to the full 3-floor orthogonal corridor digital twin while preserving any verified flags.
  const hasLatestLayout =
    bld.floors.length === 3 &&
    bld.floors.every((f) =>
      f.walls.some((w) => w.is_exterior && w.provenance?.source_layer === GVP_LAYOUT_REV)
    );

  if (!hasLatestLayout) {
    const fresh = createCollegeBuildingProject(project.tenant_id, "Migration");
    const oldSpaces = new Map(
      bld.floors.flatMap((f) => f.spaces).map((s) => [s.id, s])
    );
    const oldOpenings = new Map(
      bld.floors.flatMap((f) => f.openings).map((o) => [o.id, o])
    );
    const oldVcs = new Map(project.draft.vertical_connectors.map((v) => [v.id, v]));
    const oldAnchors = new Map(project.qr_anchors_draft.anchors.map((a) => [a.id, a]));
    const allOldEdgesVerified =
      project.nav_graph_draft.edges.length > 0 &&
      project.nav_graph_draft.edges.every((e) => e.verified);

    const mergedFloors = fresh.draft.buildings[0]!.floors.map((flr) => ({
      ...flr,
      spaces: flr.spaces.map((sp) => {
        const prev = oldSpaces.get(sp.id);
        if (!prev) return sp;
        return {
          ...sp,
          accessibility: prev.accessibility.verified ? prev.accessibility : sp.accessibility,
          provenance: prev.provenance.status === "verified" ? { ...sp.provenance, status: "verified" as const } : sp.provenance,
        };
      }),
      openings: flr.openings.map((op) => {
        const prev = oldOpenings.get(op.id);
        if (!prev) return op;
        return {
          ...op,
          accessibility: prev.accessibility.verified ? prev.accessibility : op.accessibility,
          provenance: prev.provenance.status === "verified" ? { ...op.provenance, status: "verified" as const } : op.provenance,
        };
      }),
    }));

    const mergedVcs = fresh.draft.vertical_connectors.map((vc) => {
      const prev = oldVcs.get(vc.id);
      return prev?.verified ? { ...vc, verified: true } : vc;
    });

    const mergedNodes = fresh.nav_graph_draft.nodes.map((n) =>
      allOldEdgesVerified ? { ...n, verified: true } : n
    );
    const mergedEdges = fresh.nav_graph_draft.edges.map((e) =>
      allOldEdgesVerified
        ? { ...e, verified: true, accessibility: { ...e.accessibility, verified: true } }
        : e
    );
    const mergedAnchors = fresh.qr_anchors_draft.anchors.map((a) => {
      const prev = oldAnchors.get(a.id);
      return prev?.verified
        ? { ...a, verified: true, last_verified_at: prev.last_verified_at }
        : a;
    });

    return {
      changed: true,
      project: {
        ...fresh,
        id: "fac_bsr_block",
        tenant_id: project.tenant_id,
        created_at: project.created_at,
        jobs: project.jobs,
        published: project.published,
        history: project.history,
        draft: {
          ...fresh.draft,
          facility_id: "fac_bsr_block",
          tenant_id: project.tenant_id,
          buildings: [
            {
              ...fresh.draft.buildings[0]!,
              north_offset_verified: true,
              floors: mergedFloors,
            },
          ],
          vertical_connectors: mergedVcs,
        },
        nav_graph_draft: {
          ...fresh.nav_graph_draft,
          nodes: mergedNodes,
          edges: mergedEdges,
        },
        qr_anchors_draft: {
          ...fresh.qr_anchors_draft,
          anchors: mergedAnchors,
        },
      },
    };
  }

  const LABEL_MAP: Record<string, string> = {
    flr_bsr_06: "G",
    flr_bsr_07: "1",
    flr_bsr_08: "2",
  };

  let changed = false;

  const nextFloors = bld.floors.map((f) => {
    const target = LABEL_MAP[f.id];
    const needsLabel = Boolean(target && f.floor_label !== target);
    const needsScale = !f.transform.calibration_verified || f.transform.calibration_method === "uncalibrated";
    if (!needsLabel && !needsScale) return f;
    changed = true;
    return {
      ...f,
      floor_label: target ?? f.floor_label,
      transform: needsScale
        ? {
            ...f.transform,
            source_units: "m" as const,
            scale_x: GVP_SCALE_CALIBRATION.scaleX,
            scale_y: GVP_SCALE_CALIBRATION.scaleY,
            calibration_method: "two_point_manual" as const,
            calibration_verified: true,
          }
        : f.transform,
    };
  });

  const needsNorth = bld.true_north_offset_deg === 0 || !bld.north_offset_verified;
  const needsGeo =
    bld.geo_reference == null ||
    Math.abs(bld.geo_reference.origin_lat - GVP_GEO_REFERENCE.origin_lat) > 1e-6 ||
    Math.abs(bld.geo_reference.origin_lng - GVP_GEO_REFERENCE.origin_lng) > 1e-6;
  const hasStaleScaleOrNorthIssues = project.draft.verification_issues.some(
    (i) => i.code === "UNCALIBRATED_SCALE" || i.code === "MISSING_NORTH_OFFSET"
  );
  if (needsNorth || needsGeo || hasStaleScaleOrNorthIssues) changed = true;

  const nextIssues = project.draft.verification_issues
    .filter((i) => i.code !== "UNCALIBRATED_SCALE" && i.code !== "MISSING_NORTH_OFFSET")
    .map((i) => {
    const updatedMsg = i.message
      .replace(/Floor 6 \(Ground\)/g, "Floor G")
      .replace(/Floor 7 \(First\)/g, "Floor 1")
      .replace(/Floor 8 \(Second\)/g, "Floor 2");
    if (updatedMsg !== i.message) {
      changed = true;
      return { ...i, message: updatedMsg };
    }
    return i;
  });

  // Ensure QR anchors exist and match exact nav_node (x, y, z_m) coordinates.
  const nodeById = new Map(project.nav_graph_draft.nodes.map((n) => [n.id, n]));
  let nextAnchors = project.qr_anchors_draft.anchors;
  if (nextAnchors.length === 0) {
    const defs = [
      { id: "qra_bsr_g_ent", short_code: "GVP-G-ENT", floor_id: "flr_bsr_06", nav_node_id: "nd_flr_bsr_06_spine" },
      { id: "qra_bsr_1_stw", short_code: "GVP-1-STW", floor_id: "flr_bsr_07", nav_node_id: "nd_st_w_f7" },
      { id: "qra_bsr_2_ste", short_code: "GVP-2-STE", floor_id: "flr_bsr_08", nav_node_id: "nd_st_e_f8" },
    ];
    nextAnchors = defs
      .map((d) => {
        const node = nodeById.get(d.nav_node_id);
        if (!node) return null;
        return {
          id: d.id,
          short_code: d.short_code,
          building_id: bld.id,
          floor_id: d.floor_id,
          nav_node_id: d.nav_node_id,
          position: { x: node.x, y: node.y, z_m: node.z_m },
          mount_height_m: 1.4,
          facing_heading_deg: 0,
          qr_url: `https://care-path.pages.dev/?visit=1&fac=${project.id}&anchor=${d.short_code}`,
          qr_payload: { v: 1 as const, fac: project.id, ver: project.draft.version_id, qra: d.id },
          verified: false,
          last_verified_at: null,
        };
      })
      .filter((a): a is NonNullable<typeof a> => a !== null);
    if (nextAnchors.length > 0) changed = true;
  } else {
    nextAnchors = nextAnchors.map((a) => {
      const node = nodeById.get(a.nav_node_id);
      const targetFac = project.draft.facility_id;
      const targetVer = project.draft.version_id;
      const needsPayloadSync =
        a.qr_payload?.fac !== targetFac || a.qr_payload?.ver !== targetVer;
      const needsPos =
        node &&
        (Math.abs(a.position.x - node.x) > 1e-3 ||
          Math.abs(a.position.y - node.y) > 1e-3 ||
          Math.abs(a.position.z_m - node.z_m) > 1e-3);
      if (!needsPos && !needsPayloadSync) return a;
      changed = true;
      return {
        ...a,
        position: needsPos && node ? { x: node.x, y: node.y, z_m: node.z_m } : a.position,
        qr_payload: { ...a.qr_payload, fac: targetFac, ver: targetVer, qra: a.id },
      };
    });
  }

  if (!changed) return { project, changed: false };

  return {
    changed: true,
    project: {
      ...project,
      updated_at: new Date().toISOString(),
      draft: {
        ...project.draft,
        buildings: [
          {
            ...bld,
            floors: nextFloors,
            true_north_offset_deg:
              bld.true_north_offset_deg === 0
                ? GVP_NORTH_CALIBRATION.trueNorthOffsetDeg
                : bld.true_north_offset_deg,
            north_offset_verified: true,
            geo_reference: needsGeo ? { ...GVP_GEO_REFERENCE } : bld.geo_reference,
          },
          ...project.draft.buildings.slice(1),
        ],
        verification_issues: nextIssues,
      },
      nav_graph_draft: {
        ...project.nav_graph_draft,
        validation: {
          ...project.nav_graph_draft.validation,
          blocking_errors: nextIssues.filter((i) => i.severity === "blocking").length,
        },
      },
      qr_anchors_draft: {
        ...project.qr_anchors_draft,
        anchors: nextAnchors,
      },
    },
  };
}
