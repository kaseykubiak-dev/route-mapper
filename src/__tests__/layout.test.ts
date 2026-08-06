import { describe, expect, it } from "vitest";
import { parseTable } from "../parse/table";
import { buildTopology } from "../topology/build";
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

/** Device box width in MapCanvas, and the widest device-link label. */
const DEVICE_W = 168;
const WIDEST_LABEL = "1 route (inferred)".length * 5.1;

describe("arrange", () => {
  it("leaves room between devices for the link label", () => {
    // The defect this pins: at the shared 190px column gap, two 168px boxes
    // left 22px of clear space and the label rendered as a clipped stub. The
    // device link is the whole point of the tool, so it has to be readable.
    for (const id of ["routed", "sdwan"]) {
      const layout = arrange(buildTopology(parseSet(id)));
      const devices = layout.nodes
        .filter((n) => n.kind === "device")
        .sort((a, b) => a.position.x - b.position.x);

      expect(devices.length).toBeGreaterThan(1);
      for (let i = 1; i < devices.length; i++) {
        const clear = devices[i].position.x - devices[i - 1].position.x - DEVICE_W;
        expect(clear).toBeGreaterThan(WIDEST_LABEL);
      }
    }
  });

  it("keeps every node inside the reported canvas width", () => {
    for (const id of ["routed", "sdwan"]) {
      const layout = arrange(buildTopology(parseSet(id)));
      for (const n of layout.nodes) {
        expect(n.position.x).toBeGreaterThanOrEqual(0);
        expect(n.position.x).toBeLessThanOrEqual(layout.width);
      }
    }
  });

  it("is deterministic, so the same paste screenshots the same twice", () => {
    const once = arrange(buildTopology(parseSet("sdwan")));
    const twice = arrange(buildTopology(parseSet("sdwan")));
    const shape = (l: typeof once) =>
      l.nodes.map((n) => `${n.id}@${n.position.x},${n.position.y}`).join(" ");
    expect(shape(once)).toBe(shape(twice));
    expect(once.width).toBe(twice.width);
  });
});
