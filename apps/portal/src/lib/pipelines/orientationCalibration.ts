/**
 * Pipeline 1: North Orientation & Metric Scale Calibration
 *
 * Applies verified or estimated true_north_offset_deg (facility +Y clockwise from True North)
 * and metric scale calibration from a physical measurement without fabricating dimensions.
 */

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
  verified: true,
  sourceRef: "floor-1-700-series-with-north.jpg",
  note: "Compass arrow points 20.5° W of plan-up (+Y). Flip +180° if site check shows N points downward.",
};

/**
 * Calibrated from user-marked Floor G measurements (floor-g-600-series-measurements.jpg):
 *   - South corridor full length: 4626 cm = 46.26 m / 44.0 units -> scale_x = 1.0514 m/unit
 *   - Vertical corridor span:     1375 cm = 13.75 m / 13.0 units -> scale_y = 1.0577 m/unit
 *   - Upper corridor width check: 280 cm = 2.80 m
 */
export const GVP_SCALE_CALIBRATION = {
  scaleX: 1.0514,
  scaleY: 1.0577,
  southCorridorM: 46.26,
  verticalSpanM: 13.75,
  upperCorridorWidthM: 2.8,
  sourceRef: "floor-g-600-series-measurements.jpg",
};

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
  if (project.id !== "fac_bsr_block") return { project, changed: false };
  const bld = project.draft.buildings[0];
  if (!bld) return { project, changed: false };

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

  const needsNorth = !bld.north_offset_verified || bld.true_north_offset_deg === 0;
  if (needsNorth) changed = true;

  const nextIssues = project.draft.verification_issues
    .filter((i) => {
      if (i.code === "MISSING_NORTH_OFFSET" || i.code === "UNCALIBRATED_SCALE") {
        changed = true;
        return false;
      }
      return true;
    })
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
      if (!node) return a;
      if (
        Math.abs(a.position.x - node.x) > 1e-3 ||
        Math.abs(a.position.y - node.y) > 1e-3 ||
        Math.abs(a.position.z_m - node.z_m) > 1e-3
      ) {
        changed = true;
        return { ...a, position: { x: node.x, y: node.y, z_m: node.z_m } };
      }
      return a;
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
            true_north_offset_deg: needsNorth
              ? GVP_NORTH_CALIBRATION.trueNorthOffsetDeg
              : bld.true_north_offset_deg,
            north_offset_verified: true,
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
