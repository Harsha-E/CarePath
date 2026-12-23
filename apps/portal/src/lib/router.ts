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

/**
 * Removes impossible or contradictory back-to-back navigation actions:
 * - Same-shaft vertical oscillations (e.g. stairs UP immediately followed by DOWN)
 * - "Turn around" immediately after exiting stairs / elevator / ramp / escalator
 * - Double back-to-back "turn around" reversals
 */
export function sanitizePairedActions(inputSteps: RouteStep[]): RouteStep[] {
  const result: RouteStep[] = [];

  for (const raw of inputSteps) {
    const st: RouteStep = { ...raw };
    const prev = result[result.length - 1];

    if (prev) {
      const prevIsVert = prev.fromNode.floor_id !== prev.toNode.floor_id;
      const currIsVert = st.fromNode.floor_id !== st.toNode.floor_id;

      // 1. Drop immediate opposite vertical backtracking (e.g. UP to F1, immediately DOWN to F0)
      if (
        prevIsVert &&
        currIsVert &&
        prev.fromNode.floor_id === st.toNode.floor_id &&
        prev.toNode.floor_id === st.fromNode.floor_id &&
        prev.mode === st.mode
      ) {
        result.pop();
        continue;
      }

      // 2. Never tell a visitor to "turn around" immediately after stepping off stairs/elevator
      if (prevIsVert && /\bturn around\b/i.test(st.instruction)) {
        const modeWord =
          prev.mode === "elevator"
            ? "elevator"
            : prev.mode === "ramp"
              ? "ramp"
              : prev.mode === "escalator"
                ? "escalator"
                : "stairs";
        st.instruction = `Exit the ${modeWord} and continue straight ahead.`;
      }

      // 3. Cancel consecutive "turn around" -> "turn around" reversals
      if (
        /\bturn around\b/i.test(prev.instruction) &&
        /\bturn around\b/i.test(st.instruction) &&
        prev.floorId === st.floorId
      ) {
        prev.toNode = st.toNode;
        prev.distanceM = Number((prev.distanceM + st.distanceM).toFixed(2));
        prev.estimatedTimeS += st.estimatedTimeS;
        prev.instruction = "Continue straight ahead.";
        continue;
      }
    }

    result.push(st);
  }

  return result;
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

      const friendlyFloorName = (node: NavNode): string => {
        const id = node.floor_id.toLowerCase();
        // Common floor ID conventions (flr_bsr_06/07/08, flr_main_00/01, etc.)
        if (/(^|_)(g|ground|00|0|06)$/.test(id)) return "Ground Floor";
        if (/(^|_)(1|01|07)$/.test(id)) return "First Floor";
        if (/(^|_)(2|02|08)$/.test(id)) return "Second Floor";
        if (/(^|_)(3|03|09)$/.test(id)) return "Third Floor";
        const label = node.label ?? "";
        const m = label.match(/floor\s+(g|ground|\d+)/i);
        if (m) {
          const tok = m[1].toLowerCase();
          if (tok === "g" || tok === "ground" || tok === "0") return "Ground Floor";
          if (tok === "1") return "First Floor";
          if (tok === "2") return "Second Floor";
          if (tok === "3") return "Third Floor";
          return `Floor ${m[1]}`;
        }
        return node.z_m <= 0.5 ? "Ground Floor" : `Floor at ${node.z_m.toFixed(1)} m`;
      };

      const segmentBearingDeg = (a: NavNode, b: NavNode): number | null => {
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        if (Math.hypot(dx, dy) < 0.2) return null;
        // Facility +Y = North (0°), +X = East (90°), CW positive
        return ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
      };

      const computeTurnPhrase = (
        prevFrom: NavNode | undefined,
        currFrom: NavNode,
        currTo: NavNode
      ): "turn left" | "turn right" | "turn around" | "continue straight" | null => {
        if (!prevFrom || prevFrom.floor_id !== currFrom.floor_id || currFrom.floor_id !== currTo.floor_id) {
          return null;
        }
        const b1 = segmentBearingDeg(prevFrom, currFrom);
        const b2 = segmentBearingDeg(currFrom, currTo);
        if (b1 === null || b2 === null) return null;
        let delta = ((b2 - b1 + 540) % 360) - 180; // [-180, +180), positive = right (CW)
        if (Math.abs(delta) >= 145) return "turn around";
        if (delta >= 35) return "turn right";
        if (delta <= -35) return "turn left";
        return "continue straight";
      };

      const capitalize = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
      const isMultiFloorRoute = nodes.some((n) => n.floor_id !== nodes[0].floor_id);
      const startFloorName = friendlyFloorName(nodes[0]);

      const rawSteps: RouteStep[] = hops.map(({ edge, reversed }, idx) => {
        const prevNode = idx > 0 ? nodes[idx - 1] : undefined;
        const fromNode = nodes[idx];
        const toNode = nodes[idx + 1];
        const nextNode = nodes[idx + 2];
        const fromName = cleanLabel(fromNode);
        const toName = cleanLabel(toNode);
        const nextName = nextNode ? cleanLabel(nextNode) : null;
        const turn = computeTurnPhrase(prevNode, fromNode, toNode);

        let instruction: string;
        if (fromNode.floor_id !== toNode.floor_id) {
          const modeWord =
            edge.mode === "elevator"
              ? "the elevator"
              : edge.mode === "ramp"
                ? "the ramp"
                : edge.mode === "escalator"
                  ? "the escalator"
                  : "the stairs";
          const dir = toNode.z_m > fromNode.z_m ? "up" : toNode.z_m < fromNode.z_m ? "down" : "";
          const fromFlr = friendlyFloorName(fromNode);
          const toFlr = friendlyFloorName(toNode);
          instruction = dir
            ? `Take ${modeWord} ${dir} from the ${fromFlr} to the ${toFlr}.`
            : `Take ${modeWord} from the ${fromFlr} to the ${toFlr}.`;
        } else if (fromNode.kind === "room_centroid" && toNode.kind === "doorway") {
          instruction = `Exit ${fromName}.`;
        } else if (fromNode.kind === "doorway" && toNode.kind === "room_centroid") {
          instruction = `Enter ${toName}.`;
        } else if (toNode.kind === "doorway") {
          if (nextNode?.kind === "room_centroid" && nextName) {
            instruction =
              turn === "turn left" || turn === "turn right"
                ? `${capitalize(turn)} and proceed to ${nextName}.`
                : `Proceed to ${nextName}.`;
          } else {
            instruction = `Proceed to the doorway.`;
          }
        } else if (fromNode.kind === "doorway" && (toNode.kind === "corridor_waypoint" || toNode.kind === "junction")) {
          instruction =
            turn === "turn left" || turn === "turn right"
              ? `${capitalize(turn)} along the corridor.`
              : `Walk along the corridor.`;
        } else if (fromNode.kind === "stair_landing" && (toNode.kind === "corridor_waypoint" || toNode.kind === "junction")) {
          instruction =
            turn === "turn left" || turn === "turn right"
              ? `Exit the stairs, ${turn}, and walk into the corridor.`
              : `Exit the stairs into the corridor.`;
        } else if (toNode.kind === "stair_landing") {
          instruction =
            turn === "turn left" || turn === "turn right"
              ? `${capitalize(turn)} and head to ${toName}.`
              : `Head to ${toName}.`;
        } else if (toNode.kind === "elevator_landing") {
          instruction =
            turn === "turn left" || turn === "turn right"
              ? `${capitalize(turn)} and head to ${toName}.`
              : `Head to ${toName}.`;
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
          const base =
            sanitized ??
            (toName === "the corridor"
              ? `Walk along the corridor.`
              : `Walk ${formatMeters(edge.distance_m)} toward ${toName}.`);
          if ((turn === "turn left" || turn === "turn right") && /^Walk along /i.test(base)) {
            instruction = `${capitalize(turn)} and ${base.charAt(0).toLowerCase()}${base.slice(1)}`;
          } else {
            instruction = base;
          }
        }

        // Explicitly get the visitor out into the open corridor / walking area FIRST
        // before starting corridor turn-by-turn routing.
        if (idx === 0) {
          const floorPrefix = isMultiFloorRoute ? `You are on the ${startFloorName}. ` : "";
          if (fromNode.kind === "room_centroid" && toNode.kind === "doorway") {
            instruction = `${floorPrefix}First, exit ${fromName} into the corridor.`;
          } else if (
            (fromNode.kind === "doorway" || fromNode.kind === "entrance") &&
            (toNode.kind === "corridor_waypoint" || toNode.kind === "junction")
          ) {
            instruction = `${floorPrefix}First, step out into the open corridor.`;
          } else if (isMultiFloorRoute) {
            instruction = `${floorPrefix}${instruction}`;
          }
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

      const coalescedSteps: RouteStep[] = [];
      for (const st of rawSteps) {
        const prev = coalescedSteps[coalescedSteps.length - 1];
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
        coalescedSteps.push({ ...st });
      }

      const steps = sanitizePairedActions(coalescedSteps);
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
