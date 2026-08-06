# Route Mapper

Turns pasted routing tables from routers and firewalls into a vendor-neutral
topology graph: which devices exist, which networks hang off them, and which
devices are connected to which.

This repository holds the logic only. The interactive tool that renders it
runs at **[kaseykubiak.com/resources/route-mapper](https://kaseykubiak.com/resources/route-mapper)**.

## What it does

Routing tables are easy to read one at a time and hard to hold in your head
three at a time. Route Mapper parses them into one model and works out how
the devices relate, so the picture comes out of the data rather than out of
somebody redrawing it.

Supported today:

| Platform | Command |
|---|---|
| Cisco IOS | `show ip route` |
| FortiOS | `get router info routing-table all` |

Both are parsed into the same `RouteEntry` shape, so a third platform means
writing one parser and touching nothing else.

## Correlation

A single routing table only gives you a star: one device with prefixes
hanging off it. Linking devices to each other is the actual work, and it
happens in two tiers with very different strength.

**Next hop (proven).** The route's next-hop address is matched against the
other pasted devices, most to least certain:

1. The next hop is a local `/32` on another device, so that device owns it.
2. The next hop falls inside another device's connected subnet. Longest
   prefix wins, so a `/30` point-to-point beats an enclosing `/16`.

This is a claim of adjacency: this device forwards to an address that device
demonstrably owns.

**Destination (inferred).** When the next hop resolves to nothing, the
destination is checked instead: if another pasted device has that prefix on a
connected interface, the route reaches that device.

This is the SD-WAN and IPsec case, and without it those topologies come out
completely disconnected, because the tunnel next hop is the far end's public
address and nobody lists it as connected. It is a weaker claim, and the model
keeps it separate: `linkKind: "destination"` rather than `"next-hop"`, with
the justifying prefix in `basis`. It means *reaches*, not *is adjacent to* —
two branches on a hub-and-spoke overlay will link this way even though their
traffic goes via a hub.

Guards, because this tier could otherwise wire everything to everything:

- Containment runs destination-inside-connected, never the reverse, so a
  summary like `10.0.0.0/8` cannot claim a link to every device holding a
  `10.x` segment.
- Default routes are excluded as both source and basis.
- A proven link always upgrades and replaces an inferred one for the same
  pair.
- A connected `0.0.0.0/0` is not treated as a segment for next-hop matching.

Anything that still cannot be resolved becomes an explicit unknown gateway
node rather than being dropped, so the map shows where the pasted picture
runs out.

## Usage

```ts
import { parseTable, dedupeDeviceIds, buildTopology, arrange } from "route-mapper";

const a = parseTable(ciscoOutput, "cisco", "CORE-RTR-01");
const b = parseTable(fortiOutput, "fortigate", "FGT-EDGE-01");
if (!a.ok || !b.ok) throw new Error("parse failed");

// Ids derive from device names; dedupe before correlating or two unnamed
// devices of the same vendor collide and silently refuse to link.
const devices = dedupeDeviceIds([a.device, b.device]);

const topology = buildTopology(devices);
const { nodes, width, height } = arrange(topology);
```

`detectVendor(text)` will guess the platform from the output, scoring
multiple markers rather than matching the first one, and reports its
reasoning so the guess stays inspectable. It returns `null` rather than
guessing when the evidence is thin or evenly split.

`SAMPLE_SETS` carries two worked examples: a routed core that links by next
hop, and an SD-WAN overlay that can only link by inference. All sample
addressing comes from the RFC 5737 and RFC 5398 documentation ranges.

## Layout

`arrange()` is deterministic: fixed bands by node kind, and within a band,
ordering by the mean position of whatever a node connects to. A force
simulation would settle differently on every run, which is wrong for a
diagram someone wants to screenshot and compare against last week's.

## Development

```bash
npm install
npm test
npm run typecheck
```

The source is plain TypeScript with no runtime dependencies and no DOM
access. There is no build step and `main` points at the TypeScript source on
purpose: this repository is a copy of what runs on the site, and keeping the
files byte-identical makes it easy to diff the two. Consume it through a
bundler, or copy the source in.

## Relationship to the site

The site repository is the source of truth. This code is developed in
`src/lib/route-mapper/` inside the kaseykubiak.com repo, alongside the React
UI that renders it, and copied here. Changes should be made there and synced
out, not made here and merged back.

## Not implemented

- LLDP and CDP neighbor discovery, which would give physical rather than
  routed topology. That is the intended next layer.
- IPv6.
- Any platform beyond Cisco IOS and FortiOS.
- Reading from devices directly. Everything is paste-in, and nothing leaves
  the browser in the hosted version.

## License

MIT
