/**
 * Single authoritative, fail-closed facility validation pipeline.
 * Used by BOTH the UI Publish Gate and publishProjectSnapshot().
 * Never fabricates is_valid=true or blocking_errors=0.
 */

import type {
  FacilityModel,
  NavigationGraph,
  QrAnchorCollection,
} from "../../../../contracts/ts/index.ts";

export interface ValidationReport {
  isValid: boolean;
  blockers: string[];
  warnings: string[];
  connectedComponents: number;
  navValidation: NavigationGraph["validation"];
}

export function countNavComponents(navGraph: NavigationGraph, verifiedOnly: boolean): number {
  const adj = new Map<string, string[]>();
  for (const n of navGraph.nodes) {
    if (verifiedOnly && !n.verified) continue;
    adj.set(n.id, []);
  }
  for (const e of navGraph.edges) {
    if (verifiedOnly && !e.verified) continue;
    if (!adj.has(e.from_node_id) || !adj.has(e.to_node_id)) continue;
    adj.get(e.from_node_id)!.push(e.to_node_id);
    if (e.bidirectional) {
      adj.get(e.to_node_id)!.push(e.from_node_id);
    }
  }

  const visited = new Set<string>();
  let components = 0;
  for (const id of adj.keys()) {
    if (visited.has(id)) continue;
    components++;
    const stack = [id];
    visited.add(id);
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
  return Math.max(1, components);
}

export function validateFacilityForPublish(
  tenantId: string,
  facility: FacilityModel,
  navGraph: NavigationGraph,
  qrAnchors: QrAnchorCollection,
  nowIso: string = new Date().toISOString()
): ValidationReport {
  const blockers: string[] = [];
  const warnings: string[] = [];

  // 1. Cross-file identity coherence
  if (facility.tenant_id !== tenantId) {
    blockers.push("Tenant ID mismatch between active tenant and facility model.");
  }
  if (
    facility.facility_id !== navGraph.facility_id ||
    facility.facility_id !== qrAnchors.facility_id
  ) {
    blockers.push("facility_id mismatch across facility, nav_graph, and qr_anchors.");
  }
  if (facility.buildings.length === 0) {
    blockers.push("Facility must contain at least one building.");
  }

  // 2. Unresolved blocking verification issues
  for (const iss of facility.verification_issues) {
    if (iss.severity === "blocking") {
      blockers.push(`[${iss.code}] ${iss.message}`);
    } else if (iss.severity === "warning") {
      warnings.push(`[${iss.code}] ${iss.message}`);
    }
  }

  // 3. Buildings, floors, transforms, walls, spaces, openings
  const floorToBuilding = new Map<string, string>();
  const spaceIds = new Set<string>();
  const wallIds = new Set<string>();
  let totalGeometry = 0;

  for (const b of facility.buildings) {
    if (!b.north_offset_verified) {
      warnings.push(`Building '${b.name}' true_north_offset_deg is unverified (compass fusion will stay blocked).`);
    }
    for (const f of b.floors) {
      floorToBuilding.set(f.id, b.id);
      if (f.bounds_m.max_x <= f.bounds_m.min_x || f.bounds_m.max_y <= f.bounds_m.min_y) {
        blockers.push(`Floor '${f.floor_label}' has invalid bounds_m.`);
      }
      if (!f.transform.calibration_verified) {
        blockers.push(`Floor '${f.floor_label}' coordinate transform is unverified.`);
      }
      if (
        !Number.isFinite(f.transform.scale_x) ||
        f.transform.scale_x <= 0 ||
        !Number.isFinite(f.transform.scale_y) ||
        f.transform.scale_y <= 0
      ) {
        blockers.push(`Floor '${f.floor_label}' has invalid non-positive transform scale.`);
      }

      for (const w of f.walls) {
        totalGeometry++;
        wallIds.add(w.id);
        if (w.centerline.length < 2) {
          blockers.push(`Wall '${w.id}' has fewer than 2 centerline points.`);
        }
        for (const [wx, wy] of w.centerline) {
          if (!Number.isFinite(wx) || !Number.isFinite(wy)) {
            blockers.push(`Wall '${w.id}' contains non-finite coordinates.`);
            break;
          }
        }
      }

      for (const s of f.spaces) {
        totalGeometry++;
        spaceIds.add(s.id);
        const outer = s.polygon[0];
        if (!outer || outer.length < 4) {
          blockers.push(`Space '${s.name}' has an invalid polygon (< 4 vertices).`);
        } else {
          const [fx, fy] = outer[0];
          const [lx, ly] = outer[outer.length - 1];
          if (fx !== lx || fy !== ly) {
            blockers.push(`Space '${s.name}' polygon ring is not closed.`);
          }
          if (outer.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) {
            blockers.push(`Space '${s.name}' contains non-finite coordinates.`);
          }
        }
        if (!s.accessibility.verified) {
          blockers.push(`Space '${s.name}' accessibility attributes are unverified.`);
        }
      }

      for (const o of f.openings) {
        if (o.wall_id && !wallIds.has(o.wall_id)) {
          blockers.push(`Opening '${o.id}' references unknown wall_id '${o.wall_id}'.`);
        }
        for (const sid of o.connects_space_ids) {
          if (!spaceIds.has(sid)) {
            blockers.push(`Opening '${o.id}' references unknown space_id '${sid}'.`);
          }
        }
        if (o.provenance.status !== "verified") {
          blockers.push(`Opening '${o.id}' is not verified.`);
        }
        if (!o.accessibility.verified) {
          blockers.push(`Opening '${o.id}' accessibility is not verified.`);
        }
      }
    }
  }

  if (totalGeometry === 0) {
    blockers.push("At least one floor must contain valid walls or spaces.");
  }

  // 4. Navigation graph integrity & connectivity
  if (navGraph.nodes.length === 0) {
    blockers.push("Navigation graph must contain at least one node.");
  }

  const nodeById = new Map<string, (typeof navGraph.nodes)[number]>();
  for (const n of navGraph.nodes) {
    if (nodeById.has(n.id)) {
      blockers.push(`Duplicate NavNode ID '${n.id}'.`);
      continue;
    }
    nodeById.set(n.id, n);
    const bld = floorToBuilding.get(n.floor_id);
    if (!bld) {
      blockers.push(`NavNode '${n.id}' references unknown floor_id '${n.floor_id}'.`);
    } else if (bld !== n.building_id) {
      blockers.push(`NavNode '${n.id}' building_id mismatch for floor '${n.floor_id}'.`);
    }
    if (!n.verified) {
      blockers.push(`NavNode '${n.id}' is unverified.`);
    }
  }

  const vcIds = new Set(facility.vertical_connectors.map((vc) => vc.id));
  const edgeIds = new Set<string>();
  for (const e of navGraph.edges) {
    if (edgeIds.has(e.id)) {
      blockers.push(`Duplicate NavEdge ID '${e.id}'.`);
      continue;
    }
    edgeIds.add(e.id);
    if (e.from_node_id === e.to_node_id) {
      blockers.push(`NavEdge '${e.id}' is a self-loop.`);
    }
    const fn = nodeById.get(e.from_node_id);
    const tn = nodeById.get(e.to_node_id);
    if (!fn) blockers.push(`NavEdge '${e.id}' references unknown from_node_id '${e.from_node_id}'.`);
    if (!tn) blockers.push(`NavEdge '${e.id}' references unknown to_node_id '${e.to_node_id}'.`);
    if (!Number.isFinite(e.distance_m) || e.distance_m <= 0) {
      blockers.push(`NavEdge '${e.id}' must have positive finite distance_m.`);
    }
    if (fn && tn && fn.floor_id !== tn.floor_id) {
      if (e.mode === "walk") {
        blockers.push(`NavEdge '${e.id}' crosses floors using invalid mode 'walk'.`);
      }
      if (!e.vertical_connector_id || !vcIds.has(e.vertical_connector_id)) {
        blockers.push(`NavEdge '${e.id}' crosses floors without valid vertical_connector_id.`);
      }
    }
    if (e.mode === "stairs" && e.accessibility.step_free) {
      blockers.push(`NavEdge '${e.id}' has mode 'stairs' with step_free=true.`);
    }
    if (!e.verified) {
      blockers.push(`NavEdge '${e.id}' is unverified.`);
    }
    if (!e.accessibility.verified) {
      blockers.push(`NavEdge '${e.id}' accessibility is unverified.`);
    }
  }

  // 5. Vertical connectors
  for (const vc of facility.vertical_connectors) {
    if (!vc.verified) {
      blockers.push(`VerticalConnector '${vc.name}' is unverified.`);
    }
    if (vc.stops.length < 2) {
      blockers.push(`VerticalConnector '${vc.name}' must connect at least 2 floors.`);
    }
    for (const stop of vc.stops) {
      if (!floorToBuilding.has(stop.floor_id)) {
        blockers.push(`VerticalConnector '${vc.name}' references unknown floor_id '${stop.floor_id}'.`);
      }
      if (!spaceIds.has(stop.space_id)) {
        blockers.push(`VerticalConnector '${vc.name}' references unknown space_id '${stop.space_id}'.`);
      }
      if (!nodeById.has(stop.nav_node_id)) {
        blockers.push(`VerticalConnector '${vc.name}' references unknown nav_node_id '${stop.nav_node_id}'.`);
      }
    }
  }

  // 6. Verified connectivity over verified nodes & edges
  const connectedComponents = countNavComponents(navGraph, true);
  if (connectedComponents > 1) {
    blockers.push(`Navigation graph has ${connectedComponents} disconnected components.`);
  }

  // 7. QR anchors
  const anchorIds = new Set<string>();
  const shortCodes = new Set<string>();
  for (const a of qrAnchors.anchors) {
    if (anchorIds.has(a.id)) blockers.push(`Duplicate QrAnchor ID '${a.id}'.`);
    if (shortCodes.has(a.short_code)) blockers.push(`Duplicate QrAnchor short_code '${a.short_code}'.`);
    anchorIds.add(a.id);
    shortCodes.add(a.short_code);
    if (!a.verified) {
      blockers.push(`QR anchor '${a.short_code}' is unverified.`);
    }
    const node = nodeById.get(a.nav_node_id);
    if (!node) {
      blockers.push(`QR anchor '${a.short_code}' references unknown nav_node_id '${a.nav_node_id}'.`);
    } else {
      if (node.building_id !== a.building_id || node.floor_id !== a.floor_id) {
        blockers.push(`QR anchor '${a.short_code}' building/floor mismatch with NavNode '${node.id}'.`);
      }
      if (
        Math.abs(a.position.x - node.x) > 1e-3 ||
        Math.abs(a.position.y - node.y) > 1e-3 ||
        Math.abs(a.position.z_m - node.z_m) > 1e-3
      ) {
        blockers.push(`QR anchor '${a.short_code}' coordinates do not match NavNode '${node.id}'.`);
      }
    }
  }

  const isValid = blockers.length === 0;
  return {
    isValid,
    blockers,
    warnings,
    connectedComponents,
    navValidation: {
      is_valid: isValid,
      blocking_errors: blockers.length,
      warnings: warnings.length,
      connected_components: connectedComponents,
      validated_at: nowIso,
    },
  };
}
