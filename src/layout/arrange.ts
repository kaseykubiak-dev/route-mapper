/**
 * Layered layout for the route map.
 *
 * Routing tables produce a shallow, wide graph: a handful of devices, a lot
 * of leaf networks. A force simulation would wander and settle differently
 * every run, which is wrong for something an operator wants to screenshot
 * and compare. So this is deterministic: fixed bands by node kind, and
 * within a band, order by the average position of whatever a node connects
 * to, which pulls leaves under their parent and keeps crossings down.
 */

import type { TopoEdge, TopoNode, Topology } from "../model/types";

export interface LayoutOptions {
  /** Horizontal gap between node centers within a band. */
  columnGap?: number;
  /** Left and right padding inside the canvas. */
  padding?: number;
}

export interface LayoutResult {
  nodes: TopoNode[];
  width: number;
  height: number;
}

/** Vertical center of each band, top to bottom. */
const BAND_Y = {
  farNetwork: 70,
  gateway: 200,
  device: 340,
  network: 480,
} as const;

const CANVAS_HEIGHT = 560;

type Band = keyof typeof BAND_Y;

function bandOf(node: TopoNode): Band {
  if (node.kind === "device") return "device";
  if (node.kind === "gateway") return "gateway";
  return node.tier >= 2 ? "farNetwork" : "network";
}

function neighborsOf(id: string, edges: TopoEdge[]): string[] {
  const out: string[] = [];
  for (const e of edges) {
    if (e.from === id) out.push(e.to);
    else if (e.to === id) out.push(e.from);
  }
  return out;
}

export function arrange(topology: Topology, opts: LayoutOptions = {}): LayoutResult {
  const columnGap = opts.columnGap ?? 190;
  const padding = opts.padding ?? 90;

  const bands = new Map<Band, TopoNode[]>();
  for (const n of topology.nodes) {
    const b = bandOf(n);
    const list = bands.get(b);
    if (list) list.push(n);
    else bands.set(b, [n]);
  }

  const widest = Math.max(1, ...[...bands.values()].map((l) => l.length));
  const width = Math.max(880, padding * 2 + (widest - 1) * columnGap);

  const placed = new Map<string, number>();

  const spread = (list: TopoNode[]): void => {
    const n = list.length;
    const span = (n - 1) * columnGap;
    const start = (width - span) / 2;
    list.forEach((node, i) => {
      const x = n === 1 ? width / 2 : start + i * columnGap;
      node.position = { x, y: BAND_Y[bandOf(node)] };
      placed.set(node.id, x);
    });
  };

  // Devices anchor everything else, so they go first, evenly spread and in
  // the order they were pasted (stable, and matches the input list).
  const devices = bands.get("device") ?? [];
  spread(devices);

  /**
   * Order a band by the mean x of its already-placed neighbors. Nodes with
   * no placed neighbor keep their relative order at the end rather than
   * collapsing to x=0.
   */
  const orderByParents = (list: TopoNode[]): TopoNode[] => {
    const keyed = list.map((node, index) => {
      const xs = neighborsOf(node.id, topology.edges)
        .map((id) => placed.get(id))
        .filter((x): x is number => x !== undefined);
      const mean = xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : Number.POSITIVE_INFINITY;
      return { node, mean, index };
    });
    keyed.sort((a, b) => (a.mean === b.mean ? a.index - b.index : a.mean - b.mean));
    return keyed.map((k) => k.node);
  };

  // Gateways sit between devices and the far networks, so place them next:
  // their position is informed by devices, and far networks then follow them.
  for (const band of ["gateway", "network", "farNetwork"] as const) {
    const list = bands.get(band);
    if (!list || list.length === 0) continue;
    spread(orderByParents(list));
  }

  return { nodes: topology.nodes, width, height: CANVAS_HEIGHT };
}
