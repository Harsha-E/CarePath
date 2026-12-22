/**
 * Client-side weighted A* indoor router operating strictly on the canonical NavigationGraph.
 * Never derives paths from rendered 3D meshes.
 */

import type { NavEdge, NavNode, NavigationGraph } from "../../../../contracts/ts/index.ts";

export interface RouteOptions {
  stepFreeOnly: boolean;
  avoidStaffOnly?: boolean;
}

export interface RouteStep {
  edgeId: string;
  fromNode: NavNode;
  toNode: NavNode;
  distanceM: number;
  estimatedTimeS: number;
  mode: NavEdge["mode"];
  instruction: string;
  floorId: string;
}

export interface ComputedRoute {
  found: boolean;
  nodeIds: string[];
  nodes: NavNode[];
  steps: RouteStep[];
  totalDistanceM: number;
  totalTimeS: number;
  floorChanges: number;
  stepFree: boolean;
}

interface AdjEntry {
  toId: string;
  edge: NavEdge;
  reversed: boolean;
}

function heuristic(a: NavNode, b: NavNode): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z_m - a.z_m;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

export function computeRoute(
  graph: NavigationGraph,
  startNodeId: string,
  goalNodeId: string,
  options: RouteOptions
): ComputedRoute {
  const nodesById = new Map(graph.nodes.map((n) => [n.id, n]));
  const start = nodesById.get(startNodeId);
  const goal = nodesById.get(goalNodeId);

  if (!start || !goal) {
    return {
      found: false,
      nodeIds: [],
      nodes: [],
      steps: [],
      totalDistanceM: 0,
      totalTimeS: 0,
      floorChanges: 0,
      stepFree: options.stepFreeOnly,
    };
  }

  const adj = new Map<string, AdjEntry[]>();
  for (const n of graph.nodes) adj.set(n.id, []);

  for (const e of graph.edges) {
    if (options.avoidStaffOnly !== false && e.accessibility.staff_only) continue;
    if (
      options.stepFreeOnly &&
      (!e.accessibility.step_free || !e.accessibility.wheelchair_accessible || e.mode === "stairs")
    ) {
      continue;
    }
    adj.get(e.from_node_id)?.push({ toId: e.to_node_id, edge: e, reversed: false });
    if (e.bidirectional) {
      adj.get(e.to_node_id)?.push({ toId: e.from_node_id, edge: e, reversed: true });
    }
  }

  const open = new Set<string>([startNodeId]);
  const cameFrom = new Map<string, { prevId: string; edge: NavEdge }>();
  const gScore = new Map<string, number>([[startNodeId, 0]]);
  const fScore = new Map<string, number>([[startNodeId, heuristic(start, goal)]]);

  while (open.size > 0) {
    let current = "";
    let bestF = Infinity;
    for (const id of open) {
      const f = fScore.get(id) ?? Infinity;
      if (f < bestF) {
        bestF = f;
        current = id;
      }
    }

    if (current === goalNodeId) {
      const nodeIds: string[] = [current];
      const edges: NavEdge[] = [];
      let cursor = current;
      while (cameFrom.has(cursor)) {
        const prev = cameFrom.get(cursor)!;
        edges.unshift(prev.edge);
        nodeIds.unshift(prev.prevId);
        cursor = prev.prevId;
      }
      const nodes = nodeIds.map((id) => nodesById.get(id)!);
      const steps: RouteStep[] = edges.map((edge, idx) => {
        const fromNode = nodes[idx];
        const toNode = nodes[idx + 1];
        const instruction =
          edge.instruction_template ??
          (fromNode.floor_id !== toNode.floor_id
            ? `Take ${edge.mode} to ${toNode.label ?? toNode.floor_id}.`
            : `Proceed ${edge.distance_m.toFixed(1)} m to ${toNode.label ?? toNode.id}.`);
        return {
          edgeId: edge.id,
          fromNode,
          toNode,
          distanceM: edge.distance_m,
          estimatedTimeS: edge.estimated_time_s,
          mode: edge.mode,
          instruction,
          floorId: toNode.floor_id,
        };
      });

      const totalDistanceM = steps.reduce((s, st) => s + st.distanceM, 0);
      const totalTimeS = steps.reduce((s, st) => s + st.estimatedTimeS, 0);
      const floorChanges = steps.filter((st) => st.fromNode.floor_id !== st.toNode.floor_id).length;

      return {
        found: true,
        nodeIds,
        nodes,
        steps,
        totalDistanceM,
        totalTimeS,
        floorChanges,
        stepFree: edges.every((e) => e.accessibility.step_free && e.mode !== "stairs"),
      };
    }

    open.delete(current);
    const curG = gScore.get(current) ?? Infinity;

    for (const entry of adj.get(current) ?? []) {
      const weight = entry.edge.distance_m + (entry.edge.mode === "elevator" ? 2 : 0);
      const tentativeG = curG + weight;
      if (tentativeG < (gScore.get(entry.toId) ?? Infinity)) {
        cameFrom.set(entry.toId, { prevId: current, edge: entry.edge });
        gScore.set(entry.toId, tentativeG);
        const targetNode = nodesById.get(entry.toId)!;
        fScore.set(entry.toId, tentativeG + heuristic(targetNode, goal));
        open.add(entry.toId);
      }
    }
  }

  return {
    found: false,
    nodeIds: [],
    nodes: [],
    steps: [],
    totalDistanceM: 0,
    totalTimeS: 0,
    floorChanges: 0,
    stepFree: options.stepFreeOnly,
  };
}
