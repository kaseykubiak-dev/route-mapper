/**
 * Turn a pasted routing table into normalized RouteEntry rows.
 *
 * Forgiving on purpose, the same posture as the Reachability Visualizer's
 * Azure importer: this is somebody else's tool's output, hand-pasted and
 * possibly trimmed, so every recoverable problem becomes a warning and only
 * "there are no routes in here at all" is fatal. The warnings matter as much
 * as the routes, because a silently dropped route changes the picture.
 *
 * Cisco and FortiOS print close enough to the same grammar that one line
 * parser handles both; the differences are in the trailing fields, noted
 * inline below.
 */

import { cidrToString, parsePrefix } from "../model/cidr";
import type { ParseResult, Protocol, RouteEntry, Vendor } from "../model/types";

/**
 * Map a leading route code to a normalized protocol. Keyed on the first
 * letter because the sub-type ("O IA", "D EX", "S*") only matters for the
 * display label.
 */
const CODE_MAP: Record<string, Protocol> = {
  C: "connected",
  L: "local",
  S: "static",
  O: "ospf",
  IA: "ospf",
  N: "ospf",
  E: "ospf",
  B: "bgp",
  D: "eigrp",
  R: "rip",
  i: "isis",
  I: "isis",
  K: "other",
  A: "other",
  M: "other",
  V: "other",
};

/** Lines that carry no route and should be skipped without complaint. */
const NOISE = [
  /^\s*$/,
  /^\s*Codes:/i,
  /^\s*Gateway of last resort/i,
  /^[A-Za-z].*\bis (variably )?subnetted\b/i,
  /\bis (variably )?subnetted\b/i,
  /^\s*Routing table for VRF/i,
  /^\s*Routing Table:/i,
  /^\s*[A-Za-z]\s*-\s*[A-Za-z]/, // continuation of the codes legend
];

/** Uptime fields, which sit between the next hop and the interface on IOS. */
const TIMEY = /^(\d+:\d+:\d+|\d+[wdhmy]\d*[wdhmy]?|never|\d+d\d+h)$/i;

/** An interface name: starts with a letter, no spaces, not a time. */
const IFACE = /^[A-Za-z][\w./:-]*$/;

const PROMPT = /^\s*([\w.-]+)\s*[#>]\s*(get router info routing-table|show ip route)/im;

function isNoise(line: string): boolean {
  return NOISE.some((re) => re.test(line));
}

/**
 * Pull the interface out of the trailing comma-separated fields. Cisco puts
 * uptime before the interface, FortiOS usually puts the interface first and
 * may wrap it in "(recursive via X)"; taking the first non-time token that
 * looks like an interface handles both without branching on vendor.
 */
function extractIface(rest: string): string | null {
  const recursive = rest.match(/\(recursive via ([^)]+)\)/i);
  if (recursive) {
    const inner = recursive[1].trim();
    // "Memphis-Pri tunnel 136.239.2.49": the tunnel name is the interface.
    const tun = inner.match(/^([\w.-]+)\s+tunnel\s+\d+\.\d+\.\d+\.\d+$/i);
    if (tun) return tun[1];
    if (IFACE.test(inner)) return inner;
  }

  const fields = rest
    .split(",")
    .map((f) => f.trim())
    .filter(Boolean);

  for (const f of fields) {
    if (TIMEY.test(f)) continue;
    if (IFACE.test(f)) return f;
  }
  return null;
}

interface LineResult {
  entry: RouteEntry | null;
  warning: string | null;
}

/**
 * Parse one route line. `carried` supplies the prefix and code for ECMP
 * continuation lines, which repeat the metric block without restating the
 * destination.
 */
function parseLine(
  line: string,
  carried: { prefix: string; protocol: Protocol; label: string } | null,
): LineResult & { carry?: { prefix: string; protocol: Protocol; label: string } } {
  const trimmed = line.trim();

  // ECMP continuation: "[110/2] via 10.0.0.9, 00:05:12, Gi0/1"
  const isContinuation = /^\[\d+\/\d+\]/.test(trimmed);
  if (isContinuation && !carried) {
    return { entry: null, warning: `dropped an additional-path line with no route above it: "${trimmed}"` };
  }

  let code = "";
  let label = "";
  let body = trimmed;

  if (!isContinuation) {
    // Leading code: one or two letters, optional * and a second sub-code.
    const m = trimmed.match(/^([A-Za-z]{1,2}\*?)(\s+(?:EX|IA|E1|E2|N1|N2|L1|L2|\*))?\s+(.*)$/);
    if (!m) return { entry: null, warning: null };
    code = m[1].replace("*", "");
    label = (m[1] + (m[2] ?? "")).replace(/\s+/g, " ").trim();
    body = m[3];
  } else {
    code = "";
    label = carried!.label;
  }

  let prefix: string;
  if (isContinuation) {
    prefix = carried!.prefix;
  } else {
    // Destination is the first token, either "10.0.0.0/24" or "10.0.0.0 255.255.255.0".
    const destMatch = body.match(/^(\d+\.\d+\.\d+\.\d+(?:\/\d{1,2}|\s+\d+\.\d+\.\d+\.\d+)?)\s*(.*)$/);
    if (!destMatch) return { entry: null, warning: null };
    const parsed = parsePrefix(destMatch[1]);
    if (!parsed) {
      return { entry: null, warning: `skipped an unreadable destination: "${trimmed}"` };
    }
    prefix = cidrToString(parsed);
    body = destMatch[2];
  }

  const protocol: Protocol = isContinuation
    ? carried!.protocol
    : CODE_MAP[code.length === 2 ? code : code[0]] ?? CODE_MAP[code[0]] ?? "other";

  // Metric block "[110/2]" is optional (connected routes have none).
  let distance: number | null = null;
  let metric: number | null = null;
  const metricMatch = body.match(/\[(\d+)\/(\d+)\]/);
  if (metricMatch) {
    distance = Number(metricMatch[1]);
    metric = Number(metricMatch[2]);
    body = body.replace(metricMatch[0], " ");
  }

  let nextHop: string | null = null;
  let iface: string | null = null;

  const directly = body.match(/is directly connected,?\s*(.*)$/i);
  if (directly) {
    iface = extractIface(directly[1]);
  } else {
    /*
     * Anchor on the FIRST "via" and look at what immediately follows, rather
     * than searching the whole line for an IP. FortiOS SD-WAN prints both
     * forms, and one line can carry both:
     *
     *   via 96.74.139.46, wan1                      -> plain gateway
     *   via Memphis tunnel 136.239.2.141            -> overlay tunnel
     *   via 169.254.101.8 (recursive via Memphis-Pri tunnel 136.239.2.49)
     *
     * On that third line an unanchored search would grab the tunnel's
     * endpoint and report the wrong next hop, which silently redraws the map.
     */
    const viaAt = body.search(/\bvia\b/i);
    if (viaAt !== -1) {
      const after = body.slice(viaAt).replace(/^via\s+/i, "");

      const gateway = after.match(/^(\d+\.\d+\.\d+\.\d+)\s*,?\s*([\s\S]*)$/);
      const tunnel = after.match(/^([\w.-]+)\s+tunnel\s+(\d+\.\d+\.\d+\.\d+)\s*,?\s*([\s\S]*)$/i);

      if (gateway) {
        nextHop = gateway[1];
        iface = extractIface(gateway[2]);
      } else if (tunnel) {
        // The tunnel name is the egress interface; the address after it is
        // the far end, which is the next hop worth correlating on.
        iface = tunnel[1];
        nextHop = tunnel[2];
      } else {
        // "via Null0" and friends: a discard route, real but not a gateway.
        const bare = after.match(/^([A-Za-z][\w./:-]*)/);
        if (bare) iface = bare[1];
      }
    } else if (!isContinuation) {
      return { entry: null, warning: `no next hop or interface found: "${trimmed}"` };
    }
  }

  const entry: RouteEntry = {
    prefix,
    protocol,
    protocolLabel: label || "?",
    nextHop,
    iface,
    distance,
    metric,
    raw: trimmed,
  };

  return {
    entry,
    warning: null,
    carry: { prefix, protocol, label: entry.protocolLabel },
  };
}

export function parseTable(text: string, vendor: Vendor, nameHint?: string): ParseResult {
  if (!text.trim()) return { ok: false, error: "Paste a routing table first." };

  const warnings: string[] = [];
  const routes: RouteEntry[] = [];
  const seen = new Set<string>();
  let carried: { prefix: string; protocol: Protocol; label: string } | null = null;

  for (const line of text.split(/\r?\n/)) {
    if (isNoise(line)) continue;

    const res = parseLine(line, carried);
    if (res.warning) warnings.push(res.warning);
    if (res.carry) carried = res.carry;
    if (!res.entry) continue;

    // Same prefix via the same next hop twice is a paste artifact, not ECMP.
    const key = `${res.entry.prefix}|${res.entry.nextHop ?? res.entry.iface ?? ""}`;
    if (seen.has(key)) {
      warnings.push(`ignored a duplicate route for ${res.entry.prefix}`);
      continue;
    }
    seen.add(key);
    routes.push(res.entry);
  }

  if (routes.length === 0) {
    return {
      ok: false,
      error: "No routes found. Check that the whole table was pasted, including the route lines.",
    };
  }

  const promptName = text.match(PROMPT)?.[1] ?? null;
  const name = nameHint?.trim() || promptName || (vendor === "cisco" ? "Cisco device" : "FortiGate");

  return {
    ok: true,
    device: {
      id: name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "device",
      name,
      vendor,
      routes,
      warnings,
    },
  };
}
