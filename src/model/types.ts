/**
 * Route Mapper: vendor-neutral model, version 1.
 *
 * The parsers exist to flatten vendor syntax into these types. Everything
 * downstream (topology builder, layout, UI) reads only from here, so adding
 * a third platform later means writing one parser, not touching the graph.
 *
 * Plain JSON only, same discipline as the Reachability Visualizer: the export
 * and any future share link walk this structure directly.
 */

export const SCHEMA_VERSION = 1;

export type Vendor = "cisco" | "fortigate";

/**
 * Normalized routing protocol. Vendors spell these a dozen ways ("O E2",
 * "ospf", "B", "bgp"); the parsers collapse them here so the map can color
 * and filter by protocol without knowing who printed the table.
 */
export type Protocol =
  | "connected"
  | "local"
  | "static"
  | "ospf"
  | "bgp"
  | "eigrp"
  | "rip"
  | "isis"
  | "other";

export interface RouteEntry {
  /** Normalized "10.0.0.0/24". Always prefix-length form, never a netmask. */
  prefix: string;
  protocol: Protocol;
  /** Sub-type as printed, e.g. "O E2", "B*", "S". Display only. */
  protocolLabel: string;
  /** Gateway IP, or null for connected/local routes that need no next hop. */
  nextHop: string | null;
  /** Egress interface name if the table printed one. */
  iface: string | null;
  distance: number | null;
  metric: number | null;
  /** The source line, kept so the UI can show what a row came from. */
  raw: string;
}

export interface Device {
  id: string;
  name: string;
  vendor: Vendor;
  routes: RouteEntry[];
  /** Non-fatal problems from parsing this device's table. */
  warnings: string[];
}

export type ParseResult =
  | { ok: true; device: Device }
  | { ok: false; error: string };

// --- Topology ---------------------------------------------------------------

export type NodeKind = "device" | "network" | "gateway";

export interface Position {
  x: number;
  y: number;
}

/**
 * A node on the map.
 *
 * "gateway" is the honest case: a next hop that no pasted table claims as a
 * connected network. It is a real forwarding target we can see but cannot
 * identify, and drawing it as an unknown is more truthful than dropping the
 * route or inventing a device for it.
 */
export interface TopoNode {
  id: string;
  kind: NodeKind;
  label: string;
  /** Device nodes only. */
  vendor?: Vendor;
  /** Network nodes only: the CIDR. */
  prefix?: string;
  /** How many hops from the nearest device node; drives the layout tiers. */
  tier: number;
  position: Position;
}

export interface TopoEdge {
  id: string;
  from: string;
  to: string;
  protocol: Protocol;
  protocolLabel: string;
  /** Interface name when known, else null. */
  iface: string | null;
  /** Prefix this edge carries, for hover detail. */
  prefix: string;
  /**
   * How many routes this edge stands for. Every edge collapses the routes
   * between its two endpoints into one line, so the map stays readable; this
   * keeps the real number visible on hover.
   */
  routeCount: number;
  /**
   * True when the collapsed routes did not all share one protocol.
   *
   * The line pattern encodes protocol, so an edge standing for both BGP and
   * static routes cannot honestly wear either pattern. It gets the neutral one
   * and says so on hover.
   */
  mixed?: boolean;
  /** True when both endpoints are device nodes (a correlated neighbor link). */
  deviceLink: boolean;
  /**
   * True when a device link was evidenced from both ends.
   *
   * Adjacency is a property of the pair, not a direction, so both ends'
   * evidence collapses into one edge drawn with an arrowhead at each end.
   * Keeping them separate put two lines on identical coordinates with their
   * labels stacked exactly on top of each other, which made the one thing the
   * map exists to show the one thing you could not read.
   */
  bidirectional?: boolean;
  /**
   * How a device-to-device link was established.
   *
   * "next-hop" is the strong claim: this device forwards to an address the
   * other device demonstrably owns, so they are adjacent.
   *
   * "destination" is the weaker, inferred claim: this device has a route
   * toward a prefix the other device has connected. On SD-WAN and IPsec
   * overlays that is often the only signal available, because the tunnel
   * endpoints are public addresses neither table lists as connected. It
   * means "reaches", not necessarily "is adjacent to", and is drawn
   * differently so the difference stays visible.
   */
  linkKind?: "next-hop" | "destination";
  /** For a destination link, the prefix that justified it. */
  basis?: string;
}

export interface Topology {
  version: number;
  nodes: TopoNode[];
  edges: TopoEdge[];
  /** Observations worth surfacing: unresolved next hops, duplicate prefixes. */
  warnings: string[];
}

export function emptyTopology(): Topology {
  return { version: SCHEMA_VERSION, nodes: [], edges: [], warnings: [] };
}
