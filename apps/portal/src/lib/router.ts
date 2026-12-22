/**
 * Client-side weighted A* indoor router operating strictly on the canonical NavigationGraph.
 * Never derives paths from rendered 3D meshes and never routes over unverified edges by default.
 */

import type { NavEdge, NavNode, NavigationGraph } from "../../../../contracts/ts/index.ts";

export interface RouteOptions {
  stepFreeOnly: boolean;
  wheelchairOnly?: boolean;
  stretcherOnly?: boolean;
  avoidStaffOnly?: boolean;
  allowUnverified?: boolean;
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
  reversed: boolean;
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
  wheelchairAccessible: boolean;
  stretcherAccessible: boolean;
  allVerified: boolean;
}

interface AdjEntry {
  toId: string;
  edge: NavEdge;
  reversed: boolean;
}

// Admissible Euclidean 3D heuristic (meters) — never overestimates true path cost.
function heuristic(a: NavNode, b: NavNode): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z_m - a.z_m;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function emptyRoute(options: RouteOptions): ComputedRoute {
  return {
    found: false,
    nodeIds: [],
    nodes: [],
    steps: [],
    totalDistanceM: 0,
    totalTimeS: 0,
    floorChanges: 0,
    stepFree: options.stepFreeOnly,
    wheelchairAccessible: Boolean(options.wheelchairOnly ?? options.stepFreeOnly),
    stretcherAccessible: Boolean(options.stretcherOnly),
    allVerified: false,
  };
}

interface CachedGraphIndex {
  nodesById: Map<string, NavNode>;
  adjByKey: Map<string, Map<string, AdjEntry[]>>;
}

const GRAPH_CACHE = new WeakMap<NavigationGraph, CachedGraphIndex>();

function getGraphIndex(graph: NavigationGraph): CachedGraphIndex {
  let cached = GRAPH_CACHE.get(graph);
  if (!cached) {
    cached = {
      nodesById: new Map(graph.nodes.map((n) => [n.id, n])),
      adjByKey: new Map(),
    };
    GRAPH_CACHE.set(graph, cached);
  }
  return cached;
}

export function computeRoute(
  graph: NavigationGraph,
  startNodeId: string,
  goalNodeId: string,
  options: RouteOptions
): ComputedRoute {
  const { nodesById, adjByKey } = getGraphIndex(graph);
  const start = nodesById.get(startNodeId);
  const goal = nodesById.get(goalNodeId);
  if (!start || !goal) return emptyRoute(options);

  const allowUnverified = Boolean(options.allowUnverified);
  const requireWheelchair = Boolean(options.wheelchairOnly ?? options.stepFreeOnly);
  const requireStretcher = Boolean(options.stretcherOnly);
  const avoidStaffOnly = options.avoidStaffOnly !== false;
  const cacheKey = `${allowUnverified ? 1 : 0}${avoidStaffOnly ? 1 : 0}${options.stepFreeOnly ? 1 : 0}${requireWheelchair ? 1 : 0}${requireStretcher ? 1 : 0}`;

  let adj = adjByKey.get(cacheKey);
  if (!adj) {
    adj = new Map<string, AdjEntry[]>();
    for (const n of graph.nodes) adj.set(n.id, []);

    for (const e of graph.edges) {
      if (e.from_node_id === e.to_node_id) continue;
      if (!Number.isFinite(e.distance_m) || e.distance_m <= 0) continue;
      const fromNode = nodesById.get(e.from_node_id);
      const toNode = nodesById.get(e.to_node_id);
      if (!fromNode || !toNode) continue;

      // Cross-floor walk edges are structurally invalid and never routable.
      if (fromNode.floor_id !== toNode.floor_id && (e.mode === "walk" || !e.vertical_connector_id)) {
        continue;
      }
      if (!allowUnverified && (!e.verified || !e.accessibility.verified)) continue;
      if (avoidStaffOnly && e.accessibility.staff_only) continue;
      if (options.stepFreeOnly && (!e.accessibility.step_free || e.mode === "stairs")) continue;
      if (requireWheelchair && (!e.accessibility.wheelchair_accessible || e.mode === "stairs")) continue;
      if (requireStretcher && (!e.accessibility.stretcher_accessible || e.mode === "stairs")) continue;

      adj.get(e.from_node_id)?.push({ toId: e.to_node_id, edge: e, reversed: false });
      if (e.bidirectional) {
        adj.get(e.to_node_id)?.push({ toId: e.from_node_id, edge: e, reversed: true });
      }
    }
    adjByKey.set(cacheKey, adj);
  }

  const open = new Set<string>([startNodeId]);
  const cameFrom = new Map<string, { prevId: string; edge: NavEdge; reversed: boolean }>();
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
      const hops: Array<{ edge: NavEdge; reversed: boolean }> = [];
      let cursor = current;
      while (cameFrom.has(cursor)) {
        const prev = cameFrom.get(cursor)!;
        hops.unshift({ edge: prev.edge, reversed: prev.reversed });
        nodeIds.unshift(prev.prevId);
        cursor = prev.prevId;
      }

      const nodes = nodeIds.map((id) => nodesById.get(id)!);
      const steps: RouteStep[] = hops.map(({ edge, reversed }, idx) => {
        const fromNode = nodes[idx];
        const toNode = nodes[idx + 1];
        const defaultInstruction =
          fromNode.floor_id !== toNode.floor_id
            ? `Take ${edge.mode} to ${toNode.label ?? toNode.floor_id}.`
            : `Proceed ${edge.distance_m.toFixed(1)} m from ${fromNode.label ?? fromNode.id} to ${toNode.label ?? toNode.id}.`;
        // Never emit a forward-only template when traversing a bidirectional edge in reverse.
        const instruction = !reversed && edge.instruction_template ? edge.instruction_template : defaultInstruction;
        return {
          edgeId: edge.id,
          fromNode,
          toNode,
          distanceM: edge.distance_m,
          estimatedTimeS: edge.estimated_time_s,
          mode: edge.mode,
          instruction,
          floorId: toNode.floor_id,
          reversed,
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
        stepFree: hops.every(({ edge }) => edge.accessibility.step_free && edge.mode !== "stairs"),
        wheelchairAccessible: hops.every(({ edge }) => edge.accessibility.wheelchair_accessible && edge.mode !== "stairs"),
        stretcherAccessible: hops.every(({ edge }) => edge.accessibility.stretcher_accessible && edge.mode !== "stairs"),
        allVerified: hops.every(({ edge }) => edge.verified && edge.accessibility.verified),
      };
    }

    open.delete(current);
    const curG = gScore.get(current) ?? Infinity;

    for (const entry of adj.get(current) ?? []) {
      const weight = entry.edge.distance_m + (entry.edge.mode === "elevator" ? 2 : 0);
      const tentativeG = curG + weight;
      if (tentativeG < (gScore.get(entry.toId) ?? Infinity)) {
        cameFrom.set(entry.toId, { prevId: current, edge: entry.edge, reversed: entry.reversed });
        gScore.set(entry.toId, tentativeG);
        const targetNode = nodesById.get(entry.toId)!;
        fScore.set(entry.toId, tentativeG + heuristic(targetNode, goal));
        open.add(entry.toId);
      }
    }
  }

  return emptyRoute(options);
}
