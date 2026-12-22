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
      const dedupeRoomCode = (label: string): string => {
        const m = label.match(/^([A-Za-z0-9()/-]+)\s+[—–-]\s+\1\b\s*(.*)$/);
        return m ? `${m[1]} ${m[2]}`.trim() : label.trim();
      };
      const cleanLabel = (n: NavNode): string => {
        if (n.label && !/^nd_/i.test(n.label)) return dedupeRoomCode(n.label);
        if (n.kind === "doorway") return "the doorway";
        if (n.kind === "corridor_waypoint" || n.kind === "junction") return "the corridor";
        if (n.kind === "elevator_landing") return "the elevator";
        if (n.kind === "stair_landing") return "the stairs";
        if (n.kind === "ramp_landing") return "the ramp";
        if (n.kind === "entrance") return "the entrance";
        return "next point";
      };
      const ensurePeriod = (text: string): string => {
        const t = text.trim();
        return /[.!?]$/.test(t) ? t : `${t}.`;
      };
      const formatMeters = (m: number): string =>
        m >= 10 ? `${Math.round(m)} m` : `${Number(m.toFixed(1))} m`;

      const rawSteps: RouteStep[] = hops.map(({ edge, reversed }, idx) => {
        const fromNode = nodes[idx];
        const toNode = nodes[idx + 1];
        const nextNode = nodes[idx + 2];
        const fromName = cleanLabel(fromNode);
        const toName = cleanLabel(toNode);
        const nextName = nextNode ? cleanLabel(nextNode) : null;

        let instruction: string;
        if (fromNode.floor_id !== toNode.floor_id) {
          const rawTpl = !reversed && edge.instruction_template ? edge.instruction_template : null;
          instruction =
            rawTpl && !/\bnd_[a-z0-9_]+/i.test(rawTpl)
              ? ensurePeriod(rawTpl)
              : `Take ${edge.mode === "elevator" ? "the elevator" : "the stairs"} to ${toName}.`;
        } else if (fromNode.kind === "room_centroid" && toNode.kind === "doorway") {
          instruction = `Exit ${fromName}.`;
        } else if (fromNode.kind === "doorway" && toNode.kind === "room_centroid") {
          instruction = `Enter ${toName}.`;
        } else if (toNode.kind === "doorway") {
          instruction =
            nextNode?.kind === "room_centroid" && nextName
              ? `Proceed to ${nextName}.`
              : `Proceed to the doorway.`;
        } else if (fromNode.kind === "doorway" && (toNode.kind === "corridor_waypoint" || toNode.kind === "junction")) {
          instruction = `Walk along the corridor.`;
        } else if (fromNode.kind === "stair_landing" && (toNode.kind === "corridor_waypoint" || toNode.kind === "junction")) {
          instruction = `Exit the stairs into the corridor.`;
        } else if (toNode.kind === "stair_landing") {
          instruction = `Head to ${toName}.`;
        } else if (toNode.kind === "elevator_landing") {
          instruction = `Head to ${toName}.`;
        } else {
          const rawTpl = !reversed && edge.instruction_template ? edge.instruction_template : null;
          const sanitized =
            rawTpl &&
            !/\bnd_[a-z0-9_]+/i.test(rawTpl) &&
            !/^enter\/exit\b/i.test(rawTpl) &&
            !/^access\b/i.test(rawTpl) &&
            !/^step onto\b/i.test(rawTpl)
              ? ensurePeriod(rawTpl)
              : null;
          instruction =
            sanitized ??
            (toName === "the corridor"
              ? `Walk along the corridor.`
              : `Walk ${formatMeters(edge.distance_m)} toward ${toName}.`);
        }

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

      // Shortlist & coalesce consecutive same-floor corridor/walk micro-steps so visitors
      // never see repetitive "Walk along X" rows (3D polyline `nodes` remain untouched).
      const isCorridorWalk = (s: RouteStep): boolean =>
        s.mode === "walk" &&
        s.fromNode.floor_id === s.toNode.floor_id &&
        (s.instruction.startsWith("Walk along ") || s.instruction.startsWith("Walk "));

      const steps: RouteStep[] = [];
      for (const st of rawSteps) {
        const prev = steps[steps.length - 1];
        if (
          prev &&
          prev.floorId === st.floorId &&
          isCorridorWalk(prev) &&
          isCorridorWalk(st) &&
          prev.instruction === st.instruction
        ) {
          prev.toNode = st.toNode;
          prev.distanceM = Number((prev.distanceM + st.distanceM).toFixed(2));
          prev.estimatedTimeS = prev.estimatedTimeS + st.estimatedTimeS;
          continue;
        }
        // Collapse generic "Walk along the corridor." into a named corridor step right next to it
        if (
          prev &&
          prev.floorId === st.floorId &&
          prev.mode === "walk" &&
          st.mode === "walk" &&
          ((prev.instruction === "Walk along the corridor." && st.instruction.startsWith("Walk along ")) ||
            (st.instruction === "Walk along the corridor." && prev.instruction.startsWith("Walk along ")))
        ) {
          if (prev.instruction === "Walk along the corridor.") prev.instruction = st.instruction;
          prev.toNode = st.toNode;
          prev.distanceM = Number((prev.distanceM + st.distanceM).toFixed(2));
          prev.estimatedTimeS = prev.estimatedTimeS + st.estimatedTimeS;
          continue;
        }
        // Merge doorway "Proceed to <Room>." immediately followed by "Enter <Room>."
        if (
          prev &&
          prev.floorId === st.floorId &&
          prev.toNode.kind === "doorway" &&
          st.toNode.kind === "room_centroid" &&
          prev.instruction.startsWith("Proceed to ") &&
          st.instruction.startsWith("Enter ")
        ) {
          prev.toNode = st.toNode;
          prev.distanceM = Number((prev.distanceM + st.distanceM).toFixed(2));
          prev.estimatedTimeS = prev.estimatedTimeS + st.estimatedTimeS;
          prev.instruction = st.instruction;
          continue;
        }
        steps.push({ ...st });
      }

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
