/**
 * Work out which platform printed a routing table.
 *
 * Scored rather than first-match: pasted output is often trimmed, so no
 * single marker is reliable. Whichever vendor accumulates more evidence
 * wins, and a tie means we genuinely cannot tell and the caller should ask
 * instead of guessing.
 */

import type { Vendor } from "../model/types";

export interface Detection {
  vendor: Vendor | null;
  confidence: "high" | "low" | "none";
  /** Human-readable reason, shown in the UI so the guess is inspectable. */
  reason: string;
}

interface Marker {
  re: RegExp;
  weight: number;
  why: string;
}

const CISCO: Marker[] = [
  { re: /gateway of last resort/i, weight: 3, why: "gateway of last resort" },
  { re: /is variably subnetted|is subnetted/i, weight: 3, why: "subnetted summary lines" },
  { re: /^\s*D\s+EX?\s/m, weight: 3, why: "EIGRP route codes" },
  { re: /D\s*-\s*EIGRP/i, weight: 3, why: "EIGRP in the codes legend" },
  { re: /^\s*L\s+\d+\.\d+\.\d+\.\d+\/32/m, weight: 2, why: "local /32 routes" },
  { re: /GigabitEthernet|FastEthernet|TenGigabitEthernet|Vlan\d+/i, weight: 2, why: "IOS interface names" },
  { re: /#\s*show ip route/i, weight: 3, why: "show ip route prompt" },
];

const FORTIGATE: Marker[] = [
  { re: /K\s*-\s*kernel/i, weight: 3, why: "kernel route code" },
  { re: /get router info routing-table/i, weight: 4, why: "FortiOS command prompt" },
  { re: /\(recursive via [^)]+\)/i, weight: 3, why: "recursive next-hop notation" },
  { re: /routing table for VRF/i, weight: 3, why: "FortiOS VRF header" },
  { re: /\bvia\s+\d+\.\d+\.\d+\.\d+,\s*(wan\d|internal\d*|port\d+|dmz)\b/i, weight: 3, why: "FortiOS interface names" },
  { re: /\*\s*-\s*FIB route|>\s*-\s*selected route/i, weight: 2, why: "FIB/selected route legend" },
];

function score(text: string, markers: Marker[]): { total: number; hits: string[] } {
  let total = 0;
  const hits: string[] = [];
  for (const m of markers) {
    if (m.re.test(text)) {
      total += m.weight;
      hits.push(m.why);
    }
  }
  return { total, hits };
}

export function detectVendor(text: string): Detection {
  if (!text.trim()) {
    return { vendor: null, confidence: "none", reason: "nothing pasted yet" };
  }

  const cisco = score(text, CISCO);
  const forti = score(text, FORTIGATE);

  if (cisco.total === 0 && forti.total === 0) {
    return {
      vendor: null,
      confidence: "none",
      reason: "no platform markers found; pick the vendor manually",
    };
  }

  if (cisco.total === forti.total) {
    return {
      vendor: null,
      confidence: "none",
      reason: "markers for both platforms are equally strong; pick the vendor manually",
    };
  }

  const ciscoWins = cisco.total > forti.total;
  const winner = ciscoWins ? cisco : forti;
  const margin = Math.abs(cisco.total - forti.total);

  return {
    vendor: ciscoWins ? "cisco" : "fortigate",
    confidence: margin >= 3 ? "high" : "low",
    reason: winner.hits.join(", "),
  };
}
