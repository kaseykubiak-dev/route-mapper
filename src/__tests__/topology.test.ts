import { describe, expect, it } from "vitest";
import { parseTable } from "../parse/table";
import { buildResolver, buildTopology, dedupeDeviceIds } from "../topology/build";
import { arrange } from "../layout/arrange";
import { SAMPLE_SETS } from "../samples";
import type { Device } from "../model/types";

function parseSet(id: string): Device[] {
  const set = SAMPLE_SETS.find((s) => s.id === id);
  if (!set) throw new Error(`no sample set ${id}`);
  return set.devices.map((s) => {
    const res = parseTable(s.text, s.vendor, s.name);
    if (!res.ok) throw new Error(`${s.name}: ${res.error}`);
    return res.device;
  });
}

function devices(): Device[] {
  return parseSet("routed");
}

describe("buildTopology", () => {
  const topo = buildTopology(devices());

  it("creates one node per pasted device", () => {
    const deviceNodes = topo.nodes.filter((n) => n.kind === "device");
    expect(deviceNodes.map((n) => n.label).sort()).toEqual(["CORE-RTR-01", "FGT-EDGE-01"]);
  });

  it("links the two devices once, evidenced from both ends", () => {
    const links = topo.edges.filter((e) => e.deviceLink);
    expect(links).toHaveLength(1);
    expect([links[0].from, links[0].to].sort()).toEqual(["core-rtr-01", "fgt-edge-01"]);
    expect(links[0].bidirectional).toBe(true);
  });

  it("collapses many routes across a link into one counted edge", () => {
    const link = topo.edges.find((e) => e.deviceLink);
    // Both directions are counted, since they are one adjacency: FGT sends
    // 10.10.0.0/24 and 10.20.0.0/24 via 10.255.0.1, and CORE sends its default
    // and 172.16.8.0/22 back via 10.255.0.2.
    expect(link?.routeCount).toBe(4);
  });

  /*
   * The two next-hop mechanisms are checked on the resolver rather than on the
   * edge. One collapsed edge cannot say which end resolved how, and the
   * resolver is what the routes table shows the operator anyway, so testing it
   * here keeps the two paths pinned without depending on edge direction.
   */
  it("resolves a next hop by local /32 ownership", () => {
    const ds = devices();
    const resolve = buildResolver(ds);
    const fgt = ds.find((d) => d.id === "fgt-edge-01")!;
    const viaCore = fgt.routes.find((r) => r.nextHop === "10.255.0.1")!;
    expect(resolve(fgt.id, viaCore)).toMatchObject({
      deviceId: "core-rtr-01",
      how: "local-address",
    });
  });

  it("resolves a next hop by connected-segment membership", () => {
    // CORE's default via 10.255.0.2 has no local /32 anywhere; it matches
    // because it falls inside FGT's connected 10.255.0.0/30.
    const ds = devices();
    const resolve = buildResolver(ds);
    const core = ds.find((d) => d.id === "core-rtr-01")!;
    const def = core.routes.find((r) => r.nextHop === "10.255.0.2")!;
    expect(resolve(core.id, def)).toMatchObject({
      deviceId: "fgt-edge-01",
      how: "connected-segment",
    });
  });

  it("draws unmatched next hops as gateways rather than dropping them", () => {
    const gateways = topo.nodes.filter((n) => n.kind === "gateway").map((n) => n.label);
    expect(gateways).toContain("10.10.0.5");
    expect(topo.warnings.join(" ")).toMatch(/could not be matched/i);
  });

  it("does not draw local /32s as networks", () => {
    const nets = topo.nodes.filter((n) => n.kind === "network").map((n) => n.prefix);
    expect(nets).not.toContain("10.10.0.1/32");
  });

  it("keeps a prefix that is connected nowhere", () => {
    const nets = topo.nodes.filter((n) => n.kind === "network").map((n) => n.prefix);
    expect(nets).toContain("172.16.8.0/22");
  });

  it("warns when a single device cannot be correlated", () => {
    const solo = buildTopology([devices()[0]]);
    expect(solo.warnings.join(" ")).toMatch(/only one device/i);
  });

  it("returns an empty graph for no devices", () => {
    const empty = buildTopology([]);
    expect(empty.nodes).toHaveLength(0);
    expect(empty.edges).toHaveLength(0);
  });
});

/*
 * Parallel edges used to be drawn one per route. Between a device and an
 * unmatched next hop that meant N identical lines on identical coordinates,
 * each stamping its label on the same midpoint, which is what made a real
 * paste illegible. These pin the collapse.
 */
describe("edge collapsing", () => {
  const cisco = (name: string, body: string): Device => {
    const res = parseTable(body, "cisco", name);
    if (!res.ok) throw new Error(res.error);
    return res.device;
  };

  it("draws one edge per node pair, not one per route", () => {
    // Four routes out one unmatched next hop: one line, counted four.
    const t = buildTopology([
      cisco(
        "R1",
        [
          "C    192.0.2.0/24 is directly connected, GigabitEthernet0/0",
          "S    198.51.100.0/24 [1/0] via 192.0.2.9",
          "S    198.51.101.0/24 [1/0] via 192.0.2.9",
          "S    198.51.102.0/24 [1/0] via 192.0.2.9",
          "S    198.51.103.0/24 [1/0] via 192.0.2.9",
        ].join("\n"),
      ),
    ]);

    const toGateway = t.edges.filter((e) => e.from === "r1" && e.to.startsWith("gw:"));
    expect(toGateway).toHaveLength(1);
    expect(toGateway[0].routeCount).toBe(4);
  });

  it("gives every edge a unique id", () => {
    const t = buildTopology(devices());
    const ids = t.edges.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("flags an edge whose collapsed routes span more than one protocol", () => {
    // Static and OSPF out the same unmatched next hop: the line pattern
    // encodes protocol, so it cannot claim to be either one.
    const t = buildTopology([
      cisco(
        "R1",
        [
          "C    192.0.2.0/24 is directly connected, GigabitEthernet0/0",
          "S    198.51.100.0/24 [1/0] via 192.0.2.9",
          "O    198.51.101.0/24 [110/20] via 192.0.2.9",
        ].join("\n"),
      ),
    ]);

    const toGateway = t.edges.find((e) => e.from === "r1" && e.to.startsWith("gw:"));
    expect(toGateway?.mixed).toBe(true);
  });

  it("leaves a single-protocol edge unflagged", () => {
    const t = buildTopology(devices());
    const connected = t.edges.find((e) => e.protocol === "connected");
    expect(connected?.mixed).toBeUndefined();
  });

  it("draws one device link per pair, not one per direction", () => {
    const t = buildTopology(devices());
    const links = t.edges.filter((e) => e.deviceLink);
    const pairs = links.map((e) => [e.from, e.to].sort().join("|"));
    expect(new Set(pairs).size).toBe(pairs.length);
  });

  it("leaves a link seen from one end only unmarked", () => {
    // R1 forwards to R2's connected /30; R2 has nothing pointing back.
    const t = buildTopology([
      cisco("R1", "S    198.51.100.0/24 [1/0] via 192.0.2.2"),
      cisco("R2", "C    192.0.2.0/30 is directly connected, GigabitEthernet0/0"),
    ]);
    const link = t.edges.find((e) => e.deviceLink);
    expect(link?.linkKind).toBe("next-hop");
    expect(link?.bidirectional).toBeUndefined();
  });
});

describe("destination-based correlation", () => {
  /**
   * The overlay case: two SD-WAN sites whose tunnel interface /32s each
   * appear as connected on one box and as a static route on the other. The
   * tunnel next hops are public addresses neither box lists as connected,
   * so next-hop correlation alone finds nothing.
   */
  const siteA = `Routing table for VRF=0
C       10.255.20.2/32 is directly connected, SiteB-Sec
S       10.255.20.1/32 [5/0] via SiteB-Sec tunnel 198.51.100.7, [1/0]
C       192.168.21.0/24 is directly connected, lan`;

  const siteB = `Routing table for VRF=0
C       10.255.20.1/32 is directly connected, SiteA-Sec
S       10.255.20.2/32 [5/0] via SiteA-Sec tunnel 203.0.113.9, [1/0]
C       192.168.1.0/24 is directly connected, internal`;

  function pair(): Device[] {
    return [
      ["A", siteA],
      ["B", siteB],
    ].map(([name, text]) => {
      const res = parseTable(text, "fortigate", name);
      if (!res.ok) throw new Error(res.error);
      return res.device;
    });
  }

  const topo = buildTopology(pair());
  const links = topo.edges.filter((e) => e.deviceLink);

  it("links overlay peers that next-hop correlation cannot reach", () => {
    // One link, not one per direction: both boxes evidence the same adjacency.
    expect(links).toHaveLength(1);
    expect([links[0].from, links[0].to].sort()).toEqual(["a", "b"]);
  });

  it("marks a link evidenced from both ends as bidirectional", () => {
    expect(links[0].bidirectional).toBe(true);
    // Both ends' routes are counted, not just the direction seen first.
    expect(links[0].routeCount).toBe(2);
  });

  it("marks those links as inferred, not proven", () => {
    expect(links.every((e) => e.linkKind === "destination")).toBe(true);
    expect(links.every((e) => typeof e.basis === "string")).toBe(true);
  });

  it("says so in the warnings", () => {
    expect(topo.warnings.join(" ")).toMatch(/inferred from destination prefixes/i);
  });

  it("does not let a summary route claim a link to everything inside it", () => {
    // A routes to 10.0.0.0/8; B has a 10.x connected. The summary must not
    // imply B owns it, or every aggregate would wire the whole map together.
    const wide = parseTable(
      "S       10.0.0.0/8 [10/0] via 192.0.2.1, lan, [1/0]\nC       172.30.0.0/24 is directly connected, lan",
      "fortigate",
      "Wide",
    );
    const narrow = parseTable(
      "C       10.255.20.1/32 is directly connected, tun",
      "fortigate",
      "Narrow",
    );
    if (!wide.ok || !narrow.ok) throw new Error("parse failed");
    const t = buildTopology([wide.device, narrow.device]);
    expect(t.edges.filter((e) => e.deviceLink)).toHaveLength(0);
  });

  it("prefers a proven next-hop link over an inferred one for the same pair", () => {
    const withLocal = parseTable(
      "C       10.255.20.2/32 is directly connected, SiteB-Sec\nS       10.255.20.1/32 [5/0] via 10.255.20.1, SiteB-Sec, [1/0]",
      "fortigate",
      "A",
    );
    const peer = parseTable(
      "L       10.255.20.1/32 is directly connected, SiteA-Sec",
      "fortigate",
      "B",
    );
    if (!withLocal.ok || !peer.ok) throw new Error("parse failed");
    const t = buildTopology([withLocal.device, peer.device]);
    const link = t.edges.find((e) => e.deviceLink && e.from === "a");
    expect(link?.linkKind).toBe("next-hop");
  });

  it("still correlates two unnamed tables of the same vendor", () => {
    // No prompt line and no typed name means both fall back to "FortiGate",
    // which collided on id and silently blocked every correlation rule.
    const a = parseTable(siteA, "fortigate");
    const b = parseTable(siteB, "fortigate");
    if (!a.ok || !b.ok) throw new Error("parse failed");
    expect(a.device.id).toBe(b.device.id);

    const unique = dedupeDeviceIds([a.device, b.device]);
    expect(new Set(unique.map((d) => d.id)).size).toBe(2);

    const t = buildTopology(unique);
    expect(t.edges.filter((e) => e.deviceLink).length).toBeGreaterThan(0);
  });

  it("leaves already-unique ids untouched", () => {
    const unique = dedupeDeviceIds(pair());
    expect(unique.map((d) => d.id)).toEqual(["a", "b"]);
    expect(unique.map((d) => d.name)).toEqual(["A", "B"]);
  });

  it("never infers a link from a default route", () => {
    const a = parseTable("S*      0.0.0.0/0 [1/0] via 198.51.100.1, wan1, [1/0]", "fortigate", "A");
    const b = parseTable("C       0.0.0.0/0 is directly connected, odd", "fortigate", "B");
    if (!a.ok || !b.ok) throw new Error("parse failed");
    const t = buildTopology([a.device, b.device]);
    expect(t.edges.filter((e) => e.deviceLink)).toHaveLength(0);
  });
});

describe("the shipped sample sets", () => {
  it("routed: links its two devices by next hop, with nothing inferred", () => {
    const topo = buildTopology(parseSet("routed"));
    const links = topo.edges.filter((e) => e.deviceLink);
    expect(links.length).toBeGreaterThan(0);
    expect(links.every((e) => e.linkKind === "next-hop")).toBe(true);
  });

  it("sdwan: links its two branches, and only by inference", () => {
    // The point of this set. If a future parser change lets next-hop
    // correlation succeed here, the example stops demonstrating the feature
    // and this test should fail loudly rather than quietly going stale.
    const topo = buildTopology(parseSet("sdwan"));
    const links = topo.edges.filter((e) => e.deviceLink);
    expect(links).toHaveLength(1);
    expect([links[0].from, links[0].to].sort()).toEqual([
      "br-austin-fw01",
      "br-dallas-fw01",
    ]);
    // Each branch has a route toward the other's LAN, so both ends evidence it.
    expect(links[0].bidirectional).toBe(true);
    expect(links.every((e) => e.linkKind === "destination")).toBe(true);
    expect(topo.warnings.join(" ")).toMatch(/inferred from destination prefixes/i);
  });

  it("sdwan: leaves the unpasted hub as an unknown gateway", () => {
    const topo = buildTopology(parseSet("sdwan"));
    const gateways = topo.nodes.filter((n) => n.kind === "gateway").map((n) => n.label);
    expect(gateways).toContain("192.0.2.10");
  });

  it("every sample parses cleanly under its declared vendor", () => {
    for (const set of SAMPLE_SETS) {
      for (const d of set.devices) {
        const res = parseTable(d.text, d.vendor, d.name);
        expect(res.ok, `${set.id}/${d.name}`).toBe(true);
      }
    }
  });
});

describe("arrange", () => {
  it("is deterministic across runs", () => {
    const a = arrange(buildTopology(devices()));
    const b = arrange(buildTopology(devices()));
    expect(a.nodes.map((n) => `${n.id}:${n.position.x},${n.position.y}`)).toEqual(
      b.nodes.map((n) => `${n.id}:${n.position.x},${n.position.y}`),
    );
  });

  it("places every node inside the canvas", () => {
    const { nodes, width, height } = arrange(buildTopology(devices()));
    for (const n of nodes) {
      expect(n.position.x).toBeGreaterThanOrEqual(0);
      expect(n.position.x).toBeLessThanOrEqual(width);
      expect(n.position.y).toBeGreaterThanOrEqual(0);
      expect(n.position.y).toBeLessThanOrEqual(height);
    }
  });

  it("puts devices below gateways and above their connected networks", () => {
    const { nodes } = arrange(buildTopology(devices()));
    const device = nodes.find((n) => n.kind === "device")!;
    const gateway = nodes.find((n) => n.kind === "gateway")!;
    const network = nodes.find((n) => n.kind === "network" && n.tier === 1)!;
    expect(gateway.position.y).toBeLessThan(device.position.y);
    expect(network.position.y).toBeGreaterThan(device.position.y);
  });
});
