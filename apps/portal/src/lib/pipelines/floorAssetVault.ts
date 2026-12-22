/**
 * Pipeline 3: Floor Asset Vault & 1-Click Restore
 *
 * Preserves source blueprint references (assets/gvp-college-block/) and lets
 * operators restore any removed GVP floor (G, 1, or 2) with all rooms,
 * openings, navigation nodes, edges, and stair connector stops intact.
 */

import { createCollegeBuildingProject } from "../collegeBuilding.ts";
import type { HospitalProject } from "../types.ts";

export interface SavedBlueprintAsset {
  floorId: string;
  floorLabel: string;
  series: string;
  assetPath: string;
  note: string;
}

export const GVP_SAVED_BLUEPRINT_ASSETS: SavedBlueprintAsset[] = [
  {
    floorId: "flr_bsr_06",
    floorLabel: "G",
    series: "600-series",
    assetPath: "assets/gvp-college-block/floor-g-600-series.jpg",
    note: "Ground floor signboard photo saved in repository.",
  },
  {
    floorId: "flr_bsr_07",
    floorLabel: "1",
    series: "700-series",
    assetPath: "assets/gvp-college-block/floor-1-700-series-with-north.jpg",
    note: "HD First floor signboard photo with True North compass arrow (20.5° W of +Y).",
  },
  {
    floorId: "flr_bsr_08",
    floorLabel: "2",
    series: "800-series",
    assetPath: "assets/gvp-college-block/floor-2-800-series.jpg",
    note: "Second floor signboard photo saved in repository.",
  },
];

export function getMissingGvpFloors(project: HospitalProject): SavedBlueprintAsset[] {
  if (project.id !== "fac_bsr_block") return [];
  const presentIds = new Set(project.draft.buildings.flatMap((b) => b.floors.map((f) => f.id)));
  return GVP_SAVED_BLUEPRINT_ASSETS.filter((a) => !presentIds.has(a.floorId));
}

export function restoreGvpFloorFromVault(
  project: HospitalProject,
  floorId: string,
  actorName: string
): HospitalProject {
  const canonical = createCollegeBuildingProject(project.tenant_id, actorName);
  const srcFloor = canonical.draft.buildings[0]?.floors.find((f) => f.id === floorId);
  if (!srcFloor) return project;

  const bld = project.draft.buildings[0];
  if (bld.floors.some((f) => f.id === floorId)) return project;

  const mergedFloors = [...bld.floors, srcFloor].sort((a, b) => a.elevation_m - b.elevation_m);
  const srcNodes = canonical.nav_graph_draft.nodes.filter((n) => n.floor_id === floorId);
  const existingNodeIds = new Set(project.nav_graph_draft.nodes.map((n) => n.id));
  const mergedNodes = [
    ...project.nav_graph_draft.nodes,
    ...srcNodes.filter((n) => !existingNodeIds.has(n.id)),
  ];
  const mergedNodeIds = new Set(mergedNodes.map((n) => n.id));

  const existingEdgeIds = new Set(project.nav_graph_draft.edges.map((e) => e.id));
  const restoredEdges = canonical.nav_graph_draft.edges.filter(
    (e) =>
      !existingEdgeIds.has(e.id) &&
      mergedNodeIds.has(e.from_node_id) &&
      mergedNodeIds.has(e.to_node_id)
  );

  const srcAnchors = canonical.qr_anchors_draft.anchors.filter((a) => a.floor_id === floorId);
  const existingAnchorIds = new Set(project.qr_anchors_draft.anchors.map((a) => a.id));

  return {
    ...project,
    updated_at: new Date().toISOString(),
    draft: {
      ...project.draft,
      buildings: [{ ...bld, floors: mergedFloors }, ...project.draft.buildings.slice(1)],
    },
    nav_graph_draft: {
      ...project.nav_graph_draft,
      nodes: mergedNodes,
      edges: [...project.nav_graph_draft.edges, ...restoredEdges],
    },
    qr_anchors_draft: {
      ...project.qr_anchors_draft,
      anchors: [
        ...project.qr_anchors_draft.anchors,
        ...srcAnchors.filter((a) => !existingAnchorIds.has(a.id)),
      ],
    },
    history: [
      {
        id: `h_${Date.now()}`,
        timestamp: new Date().toISOString(),
        actor: actorName,
        summary: `Restored Floor ${srcFloor.floor_label} (${srcFloor.spaces.length} spaces) from saved vault asset.`,
      },
      ...project.history,
    ],
  };
}
