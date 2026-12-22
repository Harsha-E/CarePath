"""Navigation graph synthesis & validation using NetworkX.

Safety guarantees:
- Shared walls are NOT proof of a doorway — no routable edge is invented from shared borders.
- Routable edges are created ONLY from explicit Opening records (`floor.openings`).
- Shared wall borders without openings emit UNVERIFIED_DOOR warning issues for human review.
- wheelchair_accessible and stretcher_accessible remain independent booleans (never auto-coupled).
"""

from __future__ import annotations

import math
from datetime import datetime, timezone

import networkx as nx
from shapely.geometry import Polygon

from contracts.python.models import (
    Floor,
    NavEdge,
    NavEdgeAccessibility,
    NavNode,
    NavValidationSummary,
    NavigationGraph,
    VerificationEntityRef,
    VerificationIssue,
)


def _heading_deg(x1: float, y1: float, x2: float, y2: float) -> float | None:
    dx = x2 - x1
    dy = y2 - y1
    if math.hypot(dx, dy) < 1e-6:
        return None
    return round((math.degrees(math.atan2(dx, dy)) + 360.0) % 360.0, 2)


def build_nav_graph(
    facility_id: str,
    version_id: str,
    building_id: str,
    floor: Floor,
    existing_issues: list[VerificationIssue],
) -> tuple[NavigationGraph, list[VerificationIssue]]:
    """Build an initial draft NavigationGraph strictly from explicit openings."""
    issues = list(existing_issues)
    g = nx.Graph()
    nodes: list[NavNode] = []
    edges: list[NavEdge] = []
    space_to_node: dict[str, NavNode] = {}
    polys: dict[str, Polygon] = {}

    for idx, sp in enumerate(floor.spaces):
        if not sp.is_navigable:
            continue
        node_id = f"nd_{floor.floor_index}_{idx + 1}"
        kind = (
            "elevator_landing"
            if sp.type == "elevator_shaft"
            else "stair_landing"
            if sp.type == "stairwell"
            else "corridor_waypoint"
            if sp.type == "corridor"
            else "entrance"
            if sp.type == "lobby"
            else "room_centroid"
        )
        node = NavNode(
            id=node_id,
            building_id=building_id,
            floor_id=floor.id,
            x=sp.label_point[0],
            y=sp.label_point[1],
            z_m=floor.elevation_m,
            kind=kind,
            space_id=sp.id,
            label=sp.name,
            verified=False,
        )
        nodes.append(node)
        space_to_node[sp.id] = node
        g.add_node(node_id, node=node)
        if sp.polygon and len(sp.polygon[0]) >= 4:
            polys[sp.id] = Polygon(sp.polygon[0], sp.holes or [])

    if not nodes:
        cx = round((floor.bounds_m.min_x + floor.bounds_m.max_x) / 2.0, 3)
        cy = round((floor.bounds_m.min_y + floor.bounds_m.max_y) / 2.0, 3)
        fallback = NavNode(
            id=f"nd_{floor.floor_index}_origin",
            building_id=building_id,
            floor_id=floor.id,
            x=cx,
            y=cy,
            z_m=floor.elevation_m,
            kind="entrance",
            space_id=None,
            label=f"Floor {floor.floor_label} Origin",
            verified=False,
        )
        nodes.append(fallback)
        g.add_node(fallback.id, node=fallback)

    # 1. Create edges strictly from explicit openings (never from shared walls alone).
    edge_idx = 1
    connected_pairs: set[tuple[str, str]] = set()
    for opn in floor.openings:
        sp_a, sp_b = opn.connects_space_ids
        na = space_to_node.get(sp_a)
        nb = space_to_node.get(sp_b)
        if not na or not nb or na.id == nb.id:
            continue
        pair_key = (na.id, nb.id) if na.id < nb.id else (nb.id, na.id)
        if pair_key in connected_pairs:
            continue
        connected_pairs.add(pair_key)

        dist = round(max(0.1, math.hypot(nb.x - na.x, nb.y - na.y)), 3)
        opn_verified = opn.provenance.status == "verified"
        acc_verified = opn.accessibility.verified
        wheelchair_ok = opn.accessibility.wheelchair_accessible and acc_verified
        stretcher_ok = opn.accessibility.stretcher_accessible and acc_verified

        ed = NavEdge(
            id=f"ed_{floor.floor_index}_{edge_idx}",
            from_node_id=na.id,
            to_node_id=nb.id,
            bidirectional=True,
            distance_m=dist,
            estimated_time_s=round(dist / 1.2, 2),
            mode="walk",
            clear_width_m=round(opn.width_m, 3),
            heading_deg=_heading_deg(na.x, na.y, nb.x, nb.y),
            accessibility=NavEdgeAccessibility(
                wheelchair_accessible=wheelchair_ok,
                stretcher_accessible=stretcher_ok,
                step_free=wheelchair_ok,
                staff_only=opn.staff_only,
                verified=acc_verified,
            ),
            vertical_connector_id=None,
            instruction_template=f"Pass through {opn.kind.replace('_', ' ')} from {na.label} to {nb.label}.",
            verified=opn_verified,
        )
        edges.append(ed)
        edge_idx += 1
        if opn_verified:
            g.add_edge(na.id, nb.id, weight=dist)

    # 2. Flag touching boundaries WITHOUT an opening as UNVERIFIED_DOOR warnings (NOT edges!).
    sp_ids = list(polys.keys())
    for i in range(len(sp_ids)):
        for j in range(i + 1, len(sp_ids)):
            sa, sb = sp_ids[i], sp_ids[j]
            na, nb = space_to_node.get(sa), space_to_node.get(sb)
            if not na or not nb:
                continue
            pair_key = (na.id, nb.id) if na.id < nb.id else (nb.id, na.id)
            if pair_key in connected_pairs:
                continue
            inter = polys[sa].boundary.intersection(polys[sb].boundary)
            if inter.length >= 0.4:
                rep = inter.representative_point()
                issues.append(
                    VerificationIssue(
                        id=f"iss_door_{floor.id}_{i + 1}_{j + 1}",
                        severity="warning",
                        code="UNVERIFIED_DOOR",
                        floor_id=floor.id,
                        entity_ref=VerificationEntityRef(kind="floor", id=floor.id),
                        location=(round(rep.x, 3), round(rep.y, 3)),
                        message=f"'{na.label}' and '{nb.label}' share a wall ({round(inter.length, 2)} m) with no verified doorway. No route edge was created.",
                    )
                )

    components = nx.number_connected_components(g) if len(g.nodes) > 0 else 1
    blocking = sum(1 for iss in issues if iss.severity == "blocking")
    if components > 1:
        blocking += 1
        issues.append(
            VerificationIssue(
                id=f"iss_disc_{floor.id}",
                severity="blocking",
                code="DISCONNECTED_ROOM",
                floor_id=floor.id,
                entity_ref=VerificationEntityRef(kind="floor", id=floor.id),
                location=(nodes[0].x, nodes[0].y),
                message=f"Verified navigation graph has {components} disconnected components — add and verify doorways between spaces.",
            )
        )

    warnings_count = sum(1 for iss in issues if iss.severity == "warning")
    nav_graph = NavigationGraph(
        schema_version="1.0.0",
        facility_id=facility_id,
        version_id=version_id,
        validation=NavValidationSummary(
            is_valid=(blocking == 0 and components == 1),
            blocking_errors=blocking,
            warnings=warnings_count,
            connected_components=components,
            validated_at=datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        ),
        nodes=nodes,
        edges=edges,
    )
    return nav_graph, issues
