/**
 * Interface-name shortening, for labels that have to fit on a line.
 *
 * Cisco prints interface names in full ("GigabitEthernet0/0/1"), which is
 * twenty-plus characters of mono type sitting on top of an edge and colliding
 * with everything near it. Every network engineer reads the conventional
 * abbreviation ("Gi0/0/1") without pausing, so the map uses that form and the
 * routes table keeps the name exactly as the device printed it.
 *
 * FortiOS names ("port1", "wan1", "Hub-Pri") are already short and must pass
 * through untouched. That is why this matches a known long form followed by a
 * digit rather than trying to compress any CamelCase name it meets: guessing
 * would mangle a tunnel somebody named after a city.
 */

/**
 * Long form to conventional abbreviation, longest first.
 *
 * Order is defensive rather than load-bearing, since matching is by prefix and
 * "TenGigabitEthernet" does not start with "GigabitEthernet".
 */
const FORMS: ReadonlyArray<readonly [string, string]> = [
  ["TwentyFiveGigE", "Twe"],
  ["FortyGigabitEthernet", "Fo"],
  ["TenGigabitEthernet", "Te"],
  ["HundredGigE", "Hu"],
  ["GigabitEthernet", "Gi"],
  ["FastEthernet", "Fa"],
  ["Port-channel", "Po"],
  ["Loopback", "Lo"],
  ["Multilink", "Mu"],
  ["Ethernet", "Et"],
  ["Serial", "Se"],
  ["Tunnel", "Tu"],
  ["Vlan", "Vl"],
];

/**
 * Abbreviate a Cisco long-form interface name, or return it unchanged.
 *
 * The trailing digit is required, so an interface a person named "Ethernet"
 * or a tunnel called "TunnelBroker" survives intact.
 */
export function shortenIface(name: string | null): string | null {
  if (!name) return name;
  for (const [long, short] of FORMS) {
    if (!name.startsWith(long)) continue;
    const rest = name.slice(long.length);
    if (/^\d/.test(rest)) return short + rest;
  }
  return name;
}
