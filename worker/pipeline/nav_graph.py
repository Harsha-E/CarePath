"""Navigation graph synthesis & validation using NetworkX."""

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
    """Build an initial draft NavigationGraph from extracted spaces using NetworkX.

    Candidate edges across shared boundaries are marked `verified=False` and flagged
    so human staff explicitly confirm doorways and accessibility before publishing.
    """
    issues = list(existing_issues)
    g = nx.Graph()
    nodes: list[NavNode] = []
    edges: list[NavEdge] = []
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
        g.add_node(node_id, node=node)
        if sp.polygon and len(sp.polygon[0]) >= 4:
            polys[node_id] = Polygon(sp.polygon[0])

    # Fallback entrance node if no navigable spaces were polygonized yet.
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

    # Detect touching/adjacent space pairs using Shapely + add unverified candidate edges in NetworkX.
    edge_idx = 1
    node_ids = list(polys.keys())
    for i in range(len(node_ids)):
        for j in range(i + 1, len(node_ids)):
            a_id, b_id = node_ids[i], node_ids[j]
            pa, pb = polys[a_id], polys[b_id]
            # Touching boundary segment length > 0.4 m indicates shared wall/possible doorway.
            inter = pa.boundary.intersection(pb.boundary)
            if inter.length >= 0.4:
                na = g.nodes[a_id]["node"]
                nb = g.nodes[b_id]["node"]
                dist = round(max(0.1, math.hypot(nb.x - na.x, nb.y - na.y)), 3)
                ed_id = f"ed_{floor.floor_index}_{edge_idx}"
                edge_idx += 1
                edges.append(
                    NavEdge(
                        id=ed_id,
                        from_node_id=a_id,
                        to_node_id=b_id,
                        bidirectional=True,
                        distance_m=dist,
                        estimated_time_s=round(dist / 1.2, 2),
                        mode="walk",
                        clear_width_m=1.2,
                        heading_deg=_heading_deg(na.x, na.y, nb.x, nb.y),
                        accessibility=NavEdgeAccessibility(
                            wheelchair_accessible=False,
                            stretcher_accessible=False,
                            step_free=False,
                            staff_only=False,
                            verified=False,
                        ),
                        vertical_connector_id=None,
                        instruction_template=f"Proceed from {na.label} to {nb.label} (unverified doorway).",
                        verified=False,
                    )
                )
                g.add_edge(a_id, b_id, weight=dist)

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
                message=f"Navigation graph has {components} disconnected components — verify doorways between spaces.",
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
