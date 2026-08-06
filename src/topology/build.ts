/**
 * Turn parsed routing tables into a topology graph.
 *
 * The interesting work is correlation. A routing table on its own only
 * yields a star: one device with prefixes hanging off it. What makes this a
 * topology is resolving each next-hop IP against every other pasted device,
 * so "via 10.0.0.2" becomes an actual link to the router that owns
 * 10.0.0.2 instead of an anonymous dot.
 *
 * Resolution order, most to least certain:
 *   1. The next hop is a local /32 on another device: that device owns the IP.
 *   2. The next hop falls inside another device's connected subnet: it is
 *      almost certainly reachable on that segment, so link there.
 *   3. Nothing matches: draw an unknown gateway. Honest, and it shows the
 *      operator exactly where the pasted picture runs out.
 */

import { cidrToString, contains, ipToString, isDefault, parsePrefix } from "../model/cidr";
import type {
  Device,
  Protocol,
  RouteEntry,
  TopoEdge,
  TopoNode,
  Topology,
} from "../model/types";
import { SCHEMA_VERSION } from "../model/types";

const DEFAULT_NODE = "net:default";

interface ConnectedNet {
  deviceId: string;
  base: number;
  bits: number;
}

function networkNodeId(prefix: string): string {
  return `net:${prefix}`;
}

/** A local /32 identifies the device that owns that address. */
function ownedAddresses(devices: Device[]): Map<string, string> {
  const owned = new Map<string, string>();
  for (const d of devices) {
    for (const r of d.routes) {
      if (r.protocol !== "local") continue;
      const c = parsePrefix(r.prefix);
      if (c && c.bits === 32) owned.set(cidrToString(c).replace("/32", ""), d.id);
    }
  }
  return owned;
}

function connectedNets(devices: Device[]): ConnectedNet[] {
  const nets: ConnectedNet[] = [];
  for (const d of devices) {
    for (const r of d.routes) {
      if (r.protocol !== "connected") continue;
      const c = parsePrefix(r.prefix);
      // A connected 0.0.0.0/0 is not a segment anything is attached to. Left
      // in, it contains every address and would claim every next hop in the
      // paste, wiring the whole map to one device.
      if (c && c.bits > 0) nets.push({ deviceId: d.id, base: c.base, bits: c.bits });
    }
  }
  return nets;
}

/** Longest-prefix wins, so a /30 point-to-point beats an enclosing /16. */
function deviceOnSegment(nets: ConnectedNet[], ip: number, excludeDevice: string): string | null {
  let best: ConnectedNet | null = null;
  for (const n of nets) {
    if (n.deviceId === excludeDevice) continue;
    if (!contains({ base: n.base, bits: n.bits }, ip)) continue;
    if (!best || n.bits > best.bits) best = n;
  }
  return best ? best.deviceId : null;
}

/**
 * Find the device that has the route's destination on a connected interface.
 *
 * The containment test runs destination-inside-connected, never the reverse.
 * That direction matters: a summary like 10.0.0.0/8 must not claim a link to
 * every device holding a 10.x segment, so the other device's connected
 * network has to be equal to or larger than the destination, not smaller.
 */
function deviceOwningDestination(
  nets: ConnectedNet[],
  prefix: string,
  excludeDevice: string,
): { deviceId: string; basis: string } | null {
  const p = parsePrefix(prefix);
  if (!p || isDefault(p)) return null;

  let best: ConnectedNet | null = null;
  for (const n of nets) {
    if (n.deviceId === excludeDevice) continue;
    if (n.bits > p.bits) continue;
    if (!contains({ base: n.base, bits: n.bits }, p.base)) continue;
    if (!best || n.bits > best.bits) best = n;
  }
  return best
    ? { deviceId: best.deviceId, basis: `${ipToString(best.base)}/${best.bits}` }
    : null;
}

function ipToNumber(text: string): number | null {
  const c = parsePrefix(text);
  return c && c.bits === 32 ? c.base : null;
}

/**
 * Force device ids apart before anything correlates on them.
 *
 * Ids come from the device name, and the name falls back to a per-vendor
 * default when the table carries no prompt and the operator has not typed
 * one. Two unnamed FortiGates therefore both land on "fortigate", and every
 * correlation rule excludes same-device matches, so they silently refuse to
 * link. Renaming here keeps that from being invisible.
 */
export function dedupeDeviceIds(devices: Device[]): Device[] {
  const taken = new Map<string, number>();
  return devices.map((d) => {
    const seen = taken.get(d.id) ?? 0;
    taken.set(d.id, seen + 1);
    if (seen === 0) return d;
    return { ...d, id: `${d.id}-${seen + 1}`, name: `${d.name} (${seen + 1})` };
  });
}

export interface Resolution {
  /** Device id the route was matched to, or null if unmatched. */
  deviceId: string | null;
  /** How the match was made, for the routes table to show its work. */
  how: "local-address" | "connected-segment" | "destination-prefix" | "unmatched";
  /** The prefix that justified a destination-prefix match. */
  basis?: string;
}

/**
 * Expose the same resolution the graph builder uses, so the routes table can
 * show why a link was drawn without recomputing it differently and drifting.
 *
 * Order matches the builder: next-hop evidence first, destination evidence
 * only as a fallback, so the strong claim always wins where both apply.
 */
export function buildResolver(
  devices: Device[],
): (fromDevice: string, route: RouteEntry) => Resolution {
  const owned = ownedAddresses(devices);
  const nets = connectedNets(devices);

  return (fromDevice: string, route: RouteEntry): Resolution => {
    if (route.protocol === "connected" || route.protocol === "local") {
      return { deviceId: null, how: "unmatched" };
    }

    if (route.nextHop) {
      const exact = owned.get(route.nextHop);
      if (exact && exact !== fromDevice) return { deviceId: exact, how: "local-address" };

      const ip = ipToNumber(route.nextHop);
      const segment = ip === null ? null : deviceOnSegment(nets, ip, fromDevice);
      if (segment) return { deviceId: segment, how: "connected-segment" };
    }

    const dest = deviceOwningDestination(nets, route.prefix, fromDevice);
    if (dest) return { deviceId: dest.deviceId, how: "destination-prefix", basis: dest.basis };

    return { deviceId: null, how: "unmatched" };
  };
}

export function buildTopology(devices: Device[]): Topology {
  const nodes = new Map<string, TopoNode>();
  const edges: TopoEdge[] = [];
  const warnings: string[] = [];

  if (devices.length === 0) {
    return { version: SCHEMA_VERSION, nodes: [], edges: [], warnings: [] };
  }

  const owned = ownedAddresses(devices);
  const nets = connectedNets(devices);

  for (const d of devices) {
    nodes.set(d.id, {
      id: d.id,
      kind: "device",
      label: d.name,
      vendor: d.vendor,
      tier: 0,
      position: { x: 0, y: 0 },
    });
  }

  /** Which prefixes are connected somewhere, so remote ones can be told apart. */
  const connectedSomewhere = new Set<string>();
  for (const d of devices) {
    for (const r of d.routes) {
      if (r.protocol === "connected") connectedSomewhere.add(r.prefix);
    }
  }

  // Collapse device-to-device links: one edge per *unordered* pair, counted.
  const deviceLinks = new Map<string, TopoEdge>();
  const unresolved = new Set<string>();

  /**
   * Merge a device-to-device link. A next-hop link always replaces a
   * destination link between the same pair: once there is hard evidence of
   * adjacency, the inferred claim should not keep the weaker styling.
   *
   * Keyed on the unordered pair, because adjacency is symmetric: A routing to
   * B and B routing to A are two pieces of evidence for one link, not two
   * links. They also lay out on identical coordinates, so drawing both stacked
   * their labels on the same point and hid the styling of both.
   */
  const addDeviceLink = (
    from: string,
    to: string,
    r: RouteEntry,
    kind: "next-hop" | "destination",
    basis?: string,
  ) => {
    const key = from < to ? `${from}|${to}` : `${to}|${from}`;
    const existing = deviceLinks.get(key);
    if (existing) {
      existing.routeCount += 1;
      // Evidence from the far end of a link already seen from this one.
      if (existing.from !== from) existing.bidirectional = true;
      if (kind === "next-hop" && existing.linkKind === "destination") {
        existing.linkKind = "next-hop";
        existing.basis = undefined;
        existing.protocol = r.protocol;
        existing.protocolLabel = r.protocolLabel;
        existing.iface = r.iface;
        existing.prefix = r.prefix;
      }
      return;
    }
    deviceLinks.set(key, {
      id: `link:${from}->${to}`,
      from,
      to,
      protocol: r.protocol,
      protocolLabel: r.protocolLabel,
      iface: r.iface,
      prefix: r.prefix,
      routeCount: 1,
      deviceLink: true,
      linkKind: kind,
      basis,
    });
  };

  const addNetworkNode = (prefix: string, tier: number) => {
    const id = networkNodeId(prefix);
    if (!nodes.has(id)) {
      nodes.set(id, {
        id,
        kind: "network",
        label: prefix,
        prefix,
        tier,
        position: { x: 0, y: 0 },
      });
    }
    return id;
  };

  /**
   * One edge per node pair, not one per route.
   *
   * Device-to-device links have always collapsed this way; everything else was
   * pushing an edge per route, which is invisible until it isn't: a device
   * with twenty routes via the same unmatched next hop drew twenty identical
   * lines stacked exactly on top of each other, each stamping its own label on
   * the same midpoint. Same treatment for both kinds keeps the count honest
   * and the labels legible.
   */
  const plainEdges = new Map<string, TopoEdge>();

  const addEdge = (from: string, to: string, r: RouteEntry, protocol: Protocol) => {
    const key = `${from}->${to}`;
    const existing = plainEdges.get(key);
    if (existing) {
      existing.routeCount += 1;
      if (existing.protocol !== protocol) existing.mixed = true;
      // Do not let a later route with no interface erase one already known.
      if (!existing.iface && r.iface) existing.iface = r.iface;
      return;
    }
    plainEdges.set(key, {
      id: `edge:${key}`,
      from,
      to,
      protocol,
      protocolLabel: r.protocolLabel,
      iface: r.iface,
      prefix: r.prefix,
      routeCount: 1,
      deviceLink: false,
    });
  };

  for (const d of devices) {
    for (const r of d.routes) {
      // Local /32s identify the device; they are not networks worth drawing.
      if (r.protocol === "local") continue;

      const cidr = parsePrefix(r.prefix);
      if (!cidr) continue;

      if (r.protocol === "connected") {
        const netId = addNetworkNode(r.prefix, 1);
        addEdge(d.id, netId, r, "connected");
        continue;
      }

      // Everything else is learned and needs its next hop resolved.
      if (!r.nextHop) {
        // A route out an interface with no gateway (Null0, or an unnumbered
        // link). Draw the destination hanging off this device so it is not lost.
        const netId = addNetworkNode(isDefault(cidr) ? "0.0.0.0/0" : r.prefix, 1);
        addEdge(d.id, netId, r, r.protocol);
        continue;
      }

      const hopIp = ipToNumber(r.nextHop);
      const viaDevice =
        owned.get(r.nextHop) ??
        (hopIp === null ? null : deviceOnSegment(nets, hopIp, d.id));

      if (viaDevice && viaDevice !== d.id) {
        addDeviceLink(d.id, viaDevice, r, "next-hop");

        // A prefix nobody has connected still deserves a node, hung off the
        // device that advertises it, or the map would quietly omit it.
        if (!connectedSomewhere.has(r.prefix) && !isDefault(cidr)) {
          const netId = addNetworkNode(r.prefix, 2);
          addEdge(viaDevice, netId, r, r.protocol);
        }
        continue;
      }

      /*
       * The next hop is unidentifiable, so fall back to the destination: if
       * another pasted device has this prefix on a connected interface, the
       * route reaches that device even though we cannot prove adjacency.
       *
       * This is the overlay case. On SD-WAN and IPsec the next hop is the far
       * end's public address, which nobody lists as connected, so next-hop
       * correlation alone leaves every site isolated. Drawing the inferred
       * link here rather than an anonymous gateway is both more useful and
       * more accurate, provided it stays visually distinct.
       */
      const dest = deviceOwningDestination(nets, r.prefix, d.id);
      if (dest) {
        addDeviceLink(d.id, dest.deviceId, r, "destination", dest.basis);
        continue;
      }

      // Unresolved: a real forwarding target we cannot identify.
      const gwId = `gw:${r.nextHop}`;
      if (!nodes.has(gwId)) {
        nodes.set(gwId, {
          id: gwId,
          kind: "gateway",
          label: r.nextHop,
          tier: 1,
          position: { x: 0, y: 0 },
        });
        unresolved.add(r.nextHop);
      }
      addEdge(d.id, gwId, r, r.protocol);

      if (isDefault(cidr)) {
        if (!nodes.has(DEFAULT_NODE)) {
          nodes.set(DEFAULT_NODE, {
            id: DEFAULT_NODE,
            kind: "network",
            label: "0.0.0.0/0",
            prefix: "0.0.0.0/0",
            tier: 2,
            position: { x: 0, y: 0 },
          });
        }
        addEdge(gwId, DEFAULT_NODE, r, r.protocol);
      } else if (!connectedSomewhere.has(r.prefix)) {
        const netId = addNetworkNode(r.prefix, 2);
        addEdge(gwId, netId, r, r.protocol);
      }
    }
  }

  // Plain edges first, then device links, so the accent-colored links between
  // devices paint over the gray ones rather than under them.
  for (const e of plainEdges.values()) edges.push(e);
  for (const e of deviceLinks.values()) edges.push(e);

  const inferred = [...deviceLinks.values()].filter((e) => e.linkKind === "destination");
  if (inferred.length > 0) {
    warnings.push(
      `${inferred.length} link${inferred.length === 1 ? " was" : "s were"} inferred from destination prefixes rather than next hops, which shows what a device reaches rather than proving it is adjacent. Typical of SD-WAN and IPsec overlays, where the next hop is the far end's public address. Drawn as dashed orange.`,
    );
  }

  if (unresolved.size > 0) {
    const list = [...unresolved].sort();
    const shown = list.slice(0, 6).join(", ");
    const one = list.length === 1;
    const tail = one
      ? "Paste that device's table to resolve it."
      : "Paste those devices' tables to resolve them.";
    warnings.push(
      unresolved.size <= 6
        ? `${list.length} next hop${one ? "" : "s"} could not be matched to a pasted device (${shown}). ${tail}`
        : `${list.length} next hops could not be matched to a pasted device (${shown}, and ${list.length - 6} more). ${tail}`,
    );
  }

  if (devices.length === 1) {
    warnings.push(
      "Only one device pasted, so every next hop shows as an unknown gateway. Add a second table to correlate the links.",
    );
  }

  return {
    version: SCHEMA_VERSION,
    nodes: [...nodes.values()],
    edges,
    warnings,
  };
}
