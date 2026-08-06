import { describe, expect, it } from "vitest";
import { shortenIface } from "../model/ifaceName";

describe("shortenIface", () => {
  it("abbreviates the Cisco long forms to what an engineer would write", () => {
    expect(shortenIface("GigabitEthernet0/0")).toBe("Gi0/0");
    expect(shortenIface("GigabitEthernet0/0/1")).toBe("Gi0/0/1");
    expect(shortenIface("TenGigabitEthernet1/1/1")).toBe("Te1/1/1");
    expect(shortenIface("FastEthernet0/1")).toBe("Fa0/1");
    expect(shortenIface("Port-channel10")).toBe("Po10");
    expect(shortenIface("Loopback0")).toBe("Lo0");
    expect(shortenIface("Vlan100")).toBe("Vl100");
    expect(shortenIface("Tunnel11")).toBe("Tu11");
  });

  it("does not mistake a longer form for a shorter one it contains", () => {
    // "TenGigabitEthernet" must not come back as "TenGi..." via the
    // GigabitEthernet rule, which is the failure a substring match would give.
    expect(shortenIface("TenGigabitEthernet0/1")).toBe("Te0/1");
    expect(shortenIface("FortyGigabitEthernet0/1")).toBe("Fo0/1");
  });

  it("leaves FortiOS names alone", () => {
    // These are already short, and mangling one would break the map's link
    // back to what the operator sees on the firewall.
    for (const name of ["port1", "wan1", "internal", "Hub-Pri", "Memphis-Pri", "ssl.root"]) {
      expect(shortenIface(name)).toBe(name);
    }
  });

  it("requires a digit after the long form, so names are not mangled", () => {
    // A tunnel somebody named after a vendor, not Tunnel 0.
    expect(shortenIface("TunnelBroker")).toBe("TunnelBroker");
    expect(shortenIface("Ethernet")).toBe("Ethernet");
    expect(shortenIface("Loopback")).toBe("Loopback");
  });

  it("passes null and empty through unchanged", () => {
    expect(shortenIface(null)).toBeNull();
    expect(shortenIface("")).toBe("");
  });
});
