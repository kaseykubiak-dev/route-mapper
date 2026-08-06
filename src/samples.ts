/**
 * Sample tables so the tool is explorable without pasting anything real.
 *
 * Two sets, because the two correlation tiers look completely different and
 * only one of them is visible in a conventional routed network:
 *
 *   "routed"  next hops resolve to pasted devices, so the links are proven.
 *   "sdwan"   next hops are tunnel endpoints nobody has connected, so the
 *             links can only be inferred from destinations.
 *
 * All addressing is from the documentation ranges (RFC 5737 / RFC 5398).
 */

export interface Sample {
  name: string;
  vendor: "cisco" | "fortigate";
  text: string;
}

export interface SampleSet {
  id: string;
  label: string;
  /** One line on what this set demonstrates, shown next to the button. */
  blurb: string;
  devices: Sample[];
}

const ROUTED: SampleSet = {
  id: "routed",
  label: "Routed core",
  blurb: "Next hops resolve to pasted devices, so the link between them is proven.",
  devices: [
    {
      name: "CORE-RTR-01",
      vendor: "cisco",
      text: `CORE-RTR-01#show ip route
Codes: L - local, C - connected, S - static, R - RIP, B - BGP
       O - OSPF, IA - OSPF inter area, D - EIGRP, EX - EIGRP external

Gateway of last resort is 10.255.0.2 to network 0.0.0.0

S*    0.0.0.0/0 [1/0] via 10.255.0.2
      10.0.0.0/8 is variably subnetted, 6 subnets, 3 masks
C        10.10.0.0/24 is directly connected, GigabitEthernet0/1
L        10.10.0.1/32 is directly connected, GigabitEthernet0/1
C        10.20.0.0/24 is directly connected, GigabitEthernet0/2
L        10.20.0.1/32 is directly connected, GigabitEthernet0/2
C        10.255.0.0/30 is directly connected, GigabitEthernet0/0
L        10.255.0.1/32 is directly connected, GigabitEthernet0/0
O     10.30.0.0/24 [110/2] via 10.10.0.5, 00:14:22, GigabitEthernet0/1
O     10.40.0.0/24 [110/3] via 10.10.0.5, 00:14:22, GigabitEthernet0/1
B     172.16.8.0/22 [20/0] via 10.255.0.2, 1w2d`,
    },
    {
      name: "FGT-EDGE-01",
      vendor: "fortigate",
      text: `FGT-EDGE-01 # get router info routing-table all
Codes: K - kernel, C - connected, S - static, R - RIP, B - BGP
       O - OSPF, IA - OSPF inter area
       * - FIB route, > - selected route

S*      0.0.0.0/0 [10/0] via 203.0.113.1, wan1
C       10.255.0.0/30 is directly connected, port2
C       203.0.113.0/29 is directly connected, wan1
C       192.168.50.0/24 is directly connected, dmz
S       10.10.0.0/24 [10/0] via 10.255.0.1, port2
S       10.20.0.0/24 [10/0] via 10.255.0.1, port2
B       172.16.8.0/22 [20/0] via 203.0.113.2 (recursive via wan1)`,
    },
  ],
};

/**
 * Two branches on a hub-and-spoke IPsec overlay. The hub is deliberately not
 * pasted, which is the normal situation when you grab two tables off two
 * boxes: the tunnel endpoints (192.0.2.10) belong to a device that is not in
 * the picture, so next-hop correlation has nothing to match.
 *
 * The branches still link, because each has the other's LAN as a destination.
 * That link is real reachability and is drawn as inferred, which is exactly
 * right here: traffic between these two sites goes via the hub, so they are
 * emphatically NOT adjacent. This set is the argument for the distinction.
 */
const SDWAN: SampleSet = {
  id: "sdwan",
  label: "SD-WAN overlay",
  blurb:
    "Tunnel endpoints belong to a hub nobody pasted, so the branch-to-branch links can only be inferred from destinations.",
  devices: [
    {
      name: "BR-DALLAS-FW01",
      vendor: "fortigate",
      text: `Routing table for VRF=0
Codes: K - kernel, C - connected, S - static, B - BGP
       * - FIB route, > - selected route

S*      0.0.0.0/0 [1/0] via 198.51.100.1, wan1, [1/0]
C       198.51.100.0/29 is directly connected, wan1
C       10.10.0.0/24 is directly connected, lan
C       10.200.1.1/32 is directly connected, Hub-Pri
C       10.200.1.33/32 is directly connected, Hub-Sec
S       10.200.1.2/32 [5/0] via Hub-Pri tunnel 192.0.2.10, [1/0]
S       10.20.0.0/24 [10/0] via Hub-Pri tunnel 192.0.2.10, [1/0]
S       10.30.0.0/24 [10/0] via Hub-Pri tunnel 192.0.2.10, [1/0]
B       172.16.0.0/12 [20/0] via 10.200.1.2 (recursive via Hub-Pri tunnel 192.0.2.10), 01:12:03, [1/0]`,
    },
    {
      name: "BR-AUSTIN-FW01",
      vendor: "fortigate",
      text: `Routing table for VRF=0
Codes: K - kernel, C - connected, S - static, B - BGP
       * - FIB route, > - selected route

S*      0.0.0.0/0 [1/0] via 203.0.113.1, wan1, [1/0]
C       203.0.113.8/29 is directly connected, wan1
C       10.20.0.0/24 is directly connected, lan
C       10.200.2.1/32 is directly connected, Hub-Pri
S       10.200.2.2/32 [5/0] via Hub-Pri tunnel 192.0.2.10, [1/0]
S       10.10.0.0/24 [10/0] via Hub-Pri tunnel 192.0.2.10, [1/0]
S       10.30.0.0/24 [10/0] via Hub-Pri tunnel 192.0.2.10, [1/0]
B       172.16.0.0/12 [20/0] via 10.200.2.2 (recursive via Hub-Pri tunnel 192.0.2.10), 01:12:03, [1/0]`,
    },
  ],
};

export const SAMPLE_SETS: SampleSet[] = [ROUTED, SDWAN];
