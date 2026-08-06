/**
 * IPv4 helpers for Route Mapper.
 *
 * Deliberately local rather than shared with the Reachability Visualizer:
 * that tool's cidr.ts only needs parse and overlap on already-clean CIDR
 * strings, while this one has to cope with what routers actually print
 * (dotted netmasks, bare classful prefixes, host routes) and needs
 * longest-prefix containment to correlate next hops to networks. If a third
 * tool needs the same surface, promote this to src/lib/shared/ then.
 */

export interface Cidr {
  /** Network address as an unsigned 32-bit number. */
  base: number;
  /** Prefix length, 0 to 32. */
  bits: number;
}

const OCTET = /^\d{1,3}$/;

/** Parse a dotted quad into a uint32, or null if it is not one. */
export function parseIp(text: string): number | null {
  const parts = text.trim().split(".");
  if (parts.length !== 4) return null;
  let out = 0;
  for (const p of parts) {
    if (!OCTET.test(p)) return null;
    const n = Number(p);
    if (n > 255) return null;
    out = (out << 8) | n;
  }
  return out >>> 0;
}

export function ipToString(n: number): string {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
}

/**
 * Convert a dotted netmask to a prefix length. Returns null for
 * non-contiguous masks, which are invalid and worth warning about rather
 * than silently rounding.
 */
export function maskToBits(mask: string): number | null {
  const n = parseIp(mask);
  if (n === null) return null;
  // A valid mask is a run of ones then a run of zeros: ~n + 1 is a power of 2.
  const inverted = ~n >>> 0;
  if (((inverted + 1) & inverted) !== 0) return null;
  let bits = 0;
  let v = n;
  while (v & 0x80000000) {
    bits++;
    v = (v << 1) >>> 0;
  }
  return bits;
}

/**
 * Parse the prefix forms routers print:
 *   10.0.0.0/24
 *   10.0.0.0 255.255.255.0
 *   10.0.0.0/255.255.255.0   (FortiOS occasionally renders this way)
 *   10.0.0.1                 (host route, treated as /32)
 */
export function parsePrefix(text: string): Cidr | null {
  const t = text.trim();
  if (!t) return null;

  const slash = t.indexOf("/");
  if (slash !== -1) {
    const addr = t.slice(0, slash);
    const suffix = t.slice(slash + 1).trim();
    const base = parseIp(addr);
    if (base === null) return null;
    const bits = /^\d{1,2}$/.test(suffix) ? Number(suffix) : maskToBits(suffix);
    if (bits === null || bits < 0 || bits > 32) return null;
    return normalize({ base, bits });
  }

  const spaced = t.split(/\s+/);
  if (spaced.length === 2) {
    const base = parseIp(spaced[0]);
    const bits = maskToBits(spaced[1]);
    if (base === null || bits === null) return null;
    return normalize({ base, bits });
  }

  const host = parseIp(t);
  if (host === null) return null;
  return { base: host, bits: 32 };
}

/** Mask the base down to the network address so equal prefixes compare equal. */
function normalize(c: Cidr): Cidr {
  const mask = c.bits === 0 ? 0 : (0xffffffff << (32 - c.bits)) >>> 0;
  return { base: (c.base & mask) >>> 0, bits: c.bits };
}

export function cidrToString(c: Cidr): string {
  return `${ipToString(c.base)}/${c.bits}`;
}

export function lastAddress(c: Cidr): number {
  const size = c.bits === 32 ? 0 : (0xffffffff >>> c.bits) >>> 0;
  return (c.base + size) >>> 0;
}

/** True when the address falls inside the prefix. */
export function contains(c: Cidr, ip: number): boolean {
  return ip >= c.base && ip <= lastAddress(c);
}

/**
 * Usable host count, the number a network engineer expects: total minus
 * network and broadcast, with /31 and /32 special-cased.
 */
export function usableHosts(c: Cidr): number {
  if (c.bits >= 31) return c.bits === 32 ? 1 : 2;
  return 2 ** (32 - c.bits) - 2;
}

/** True for the default route, which the map treats as an edge to the world. */
export function isDefault(c: Cidr): boolean {
  return c.bits === 0 && c.base === 0;
}
