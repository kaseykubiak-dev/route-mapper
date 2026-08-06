import { describe, expect, it } from "vitest";
import { detectVendor } from "../parse/detect";
import { parseTable } from "../parse/table";
import { SAMPLE_SETS } from "../samples";
import { maskToBits, parsePrefix, cidrToString } from "../model/cidr";

const cisco = SAMPLE_SETS[0].devices[0];
const forti = SAMPLE_SETS[0].devices[1];

describe("cidr", () => {
  it("converts contiguous netmasks and rejects non-contiguous ones", () => {
    expect(maskToBits("255.255.255.0")).toBe(24);
    expect(maskToBits("255.255.255.252")).toBe(30);
    expect(maskToBits("0.0.0.0")).toBe(0);
    expect(maskToBits("255.0.255.0")).toBeNull();
  });

  it("accepts the prefix forms routers print", () => {
    expect(cidrToString(parsePrefix("10.0.0.0/24")!)).toBe("10.0.0.0/24");
    expect(cidrToString(parsePrefix("10.0.0.0 255.255.255.0")!)).toBe("10.0.0.0/24");
    expect(cidrToString(parsePrefix("10.0.0.0/255.255.255.0")!)).toBe("10.0.0.0/24");
    expect(cidrToString(parsePrefix("10.0.0.7")!)).toBe("10.0.0.7/32");
  });

  it("masks a host address down to its network", () => {
    expect(cidrToString(parsePrefix("10.0.0.77/24")!)).toBe("10.0.0.0/24");
  });
});

describe("detectVendor", () => {
  it("identifies each sample", () => {
    expect(detectVendor(cisco.text).vendor).toBe("cisco");
    expect(detectVendor(forti.text).vendor).toBe("fortigate");
  });

  it("reports none rather than guessing on unrelated text", () => {
    const d = detectVendor("hello world\nnot a routing table");
    expect(d.vendor).toBeNull();
    expect(d.confidence).toBe("none");
  });
});

describe("parseTable: cisco", () => {
  const res = parseTable(cisco.text, "cisco");
  if (!res.ok) throw new Error(res.error);
  const { device } = res;

  it("reads the device name from the prompt", () => {
    expect(device.name).toBe("CORE-RTR-01");
  });

  it("skips legend, gateway-of-last-resort and subnetted lines", () => {
    expect(device.routes.some((r) => /subnetted/i.test(r.raw))).toBe(false);
    expect(device.routes.some((r) => /Codes:/i.test(r.raw))).toBe(false);
  });

  it("classifies connected, local, static, ospf and bgp", () => {
    const byPrefix = new Map(device.routes.map((r) => [r.prefix, r]));
    expect(byPrefix.get("10.10.0.0/24")?.protocol).toBe("connected");
    expect(byPrefix.get("10.10.0.1/32")?.protocol).toBe("local");
    expect(byPrefix.get("0.0.0.0/0")?.protocol).toBe("static");
    expect(byPrefix.get("10.30.0.0/24")?.protocol).toBe("ospf");
    expect(byPrefix.get("172.16.8.0/22")?.protocol).toBe("bgp");
  });

  it("takes the interface and not the uptime as the egress interface", () => {
    const ospf = device.routes.find((r) => r.prefix === "10.30.0.0/24");
    expect(ospf?.nextHop).toBe("10.10.0.5");
    expect(ospf?.iface).toBe("GigabitEthernet0/1");
    expect(ospf?.distance).toBe(110);
    expect(ospf?.metric).toBe(2);
  });
});

describe("parseTable: fortigate", () => {
  const res = parseTable(forti.text, "fortigate");
  if (!res.ok) throw new Error(res.error);
  const { device } = res;

  it("reads the device name from the prompt", () => {
    expect(device.name).toBe("FGT-EDGE-01");
  });

  it("takes the interface from FortiOS trailing fields", () => {
    const stat = device.routes.find((r) => r.prefix === "10.10.0.0/24");
    expect(stat?.nextHop).toBe("10.255.0.1");
    expect(stat?.iface).toBe("port2");
  });

  it("pulls the interface out of recursive next-hop notation", () => {
    const bgp = device.routes.find((r) => r.prefix === "172.16.8.0/22");
    expect(bgp?.nextHop).toBe("203.0.113.2");
    expect(bgp?.iface).toBe("wan1");
  });
});

describe("parseTable: resilience", () => {
  it("fails only when there are no routes at all", () => {
    const res = parseTable("Codes: C - connected\n\n", "cisco");
    expect(res.ok).toBe(false);
  });

  it("handles ECMP continuation lines by carrying the prefix down", () => {
    const text = [
      "O     10.9.0.0/24 [110/2] via 10.0.0.1, 00:05:12, GigabitEthernet0/0",
      "                          [110/2] via 10.0.0.9, 00:05:12, GigabitEthernet0/1",
    ].join("\n");
    const res = parseTable(text, "cisco");
    if (!res.ok) throw new Error(res.error);
    expect(res.device.routes).toHaveLength(2);
    expect(res.device.routes.every((r) => r.prefix === "10.9.0.0/24")).toBe(true);
    expect(res.device.routes.map((r) => r.nextHop)).toEqual(["10.0.0.1", "10.0.0.9"]);
  });

  it("warns about duplicates instead of double-counting them", () => {
    const line = "C        10.1.0.0/24 is directly connected, Vlan10";
    const res = parseTable(`${line}\n${line}`, "cisco");
    if (!res.ok) throw new Error(res.error);
    expect(res.device.routes).toHaveLength(1);
    expect(res.device.warnings.join(" ")).toMatch(/duplicate/i);
  });

  it("reads FortiOS overlay tunnel next hops", () => {
    const res = parseTable(
      "S       10.10.129.10/32 [10/0] via HubSite tunnel 198.51.100.7, [1/0]",
      "fortigate",
    );
    if (!res.ok) throw new Error(res.error);
    const r = res.device.routes[0];
    expect(r.iface).toBe("HubSite");
    expect(r.nextHop).toBe("198.51.100.7");
  });

  it("prefers the real gateway over a recursive tunnel endpoint", () => {
    const res = parseTable(
      "B       10.0.0.0/8 [20/0] via 169.254.101.8 (recursive via Hub-Pri tunnel 198.51.100.9), 02:56:44, [1/0]",
      "fortigate",
    );
    if (!res.ok) throw new Error(res.error);
    const r = res.device.routes[0];
    // The recursive endpoint must not be mistaken for the next hop.
    expect(r.nextHop).toBe("169.254.101.8");
    expect(r.iface).toBe("Hub-Pri");
  });

  it("ignores the trailing FortiOS priority block", () => {
    const res = parseTable(
      "S*      0.0.0.0/0 [1/0] via 96.74.139.46, wan1, [1/0]",
      "fortigate",
    );
    if (!res.ok) throw new Error(res.error);
    const r = res.device.routes[0];
    expect(r.nextHop).toBe("96.74.139.46");
    expect(r.iface).toBe("wan1");
    expect(r.distance).toBe(1);
  });

  it("skips the VRF header", () => {
    const res = parseTable(
      "Routing table for VRF=0\nC       192.168.21.0/24 is directly connected, lan",
      "fortigate",
    );
    if (!res.ok) throw new Error(res.error);
    expect(res.device.routes).toHaveLength(1);
  });

  it("keeps a route out an interface with no gateway", () => {
    const res = parseTable("S     192.0.2.0/24 [1/0] via Null0", "cisco");
    if (!res.ok) throw new Error(res.error);
    expect(res.device.routes[0].nextHop).toBeNull();
    expect(res.device.routes[0].iface).toBe("Null0");
  });
});
