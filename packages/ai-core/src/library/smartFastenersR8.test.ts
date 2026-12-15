/**
 * R8-A: smart fasteners read what the Hole wizard recorded: the head's
 * fastener picks the screw family, the tapped class picks the screw's class,
 * the thread length (not the drill) bounds the screw, a nut sits in the
 * spotface made for it, and a hole series segment belongs to its own part.
 */
import { readFileSync } from "node:fs";
import * as gcd from "@graphicad/wasm/pkg/gc_wasm_drawing.js";
import { beforeAll, describe, expect, it } from "vitest";
import { standardsKernel, type StandardsKernel } from "../holes";
import { holeSites, matingClass, screwSizeOf, threadClassOf, type HoleReport, type HoleSite } from "./fasteners";
import { suggestSmartFastener } from "./smartFasteners";

let k: StandardsKernel;
beforeAll(() => {
  gcd.initSync({ module: readFileSync(new URL("../../../wasm/pkg/gc_wasm_drawing_bg.wasm", import.meta.url)) });
  k = standardsKernel(gcd);
});

const hole = (instance: string, top: number, t: number, extra: Partial<HoleSite>): HoleSite => ({
  instance, label: "Hole", entry: [0, 0, top], exit: [0, 0, top - t], axis: [0, 0, -1], diameter: 3.4, role: "clearance", size: "M3", blind: false, ...extra,
});
const ok = <T,>(s: T | { error: string }): T => {
  if (s && typeof s === "object" && "error" in s) throw new Error((s as { error: string }).error);
  return s as T;
};

describe("classes and sizes", () => {
  it("mates ISO 965 and unified classes", () => {
    expect(["6H", "5H", "6G", "4H", "7H", "5H6H", "2B", "3B", "1B"].map(matingClass)).toEqual(["6g", "5g6g", "6e", "4g", "7g6g", "5g6g", "2A", "3A", "1A"]);
    expect(matingClass(undefined)).toBeUndefined();
    expect(threadClassOf("M8x1.25-6H")).toBe("6H");
    expect(threadClassOf("M8x1-5H-LH")).toBe("5H");
    expect(threadClassOf("1/4-20 UNC-2B")).toBe("2B");
    expect(threadClassOf("1/8-27 NPT")).toBeUndefined();
  });

  it("reads sizes through gc-core's parser, and without it", () => {
    expect(screwSizeOf({ size: "M8x1", standard: "iso" }, k)).toEqual({ size: "M8", pitch: 1, fine: true });
    expect(screwSizeOf({ size: "M8", standard: "iso" }, k)).toEqual({ size: "M8", pitch: 1.25, fine: false });
    expect(screwSizeOf({ size: "1/4-20", standard: "ansi_inch" }, k).size).toBe("1/4-20 UNC");
    expect(screwSizeOf({ size: "M6x0.75" })).toEqual({ size: "M6", pitch: 0.75, fine: true });
  });
});

describe("hole sites from the Hole wizard", () => {
  // One Ø4.2 bore drilled up from z = 0, 8 deep, in part p1 (a hole series segment).
  const body = {
    positions: [2.1, 0, 0, -2.1, 0, 0, 2.1, 0, 8, 0, 2.1, 8],
    normals: [-1, 0, 0, 1, 0, 0, -1, 0, 0, 0, -1, 0],
    indices: [0, 1, 2, 1, 2, 3],
    faceInfo: [{ ref: "face:h.hole.a.wall0", start: 0, count: 6, type: "cylinder", radius: 2.1, axis: { origin: [0, 0, 0] as [number, number, number], dir: [0, 0, 1] as [number, number, number] } }],
  };
  const report: HoleReport = {
    feature: "h", point: [0, 0, 0], axis: [0, 0, 1], size: "M5", kind: "tapped", standard: "iso", body: "p1", thread: "M5x0.8-6H",
    spec: { diameter: 4.2, depth: 6, through: false, drill_depth: 8, thread: "M5x0.8-6H" },
  };
  const I: number[] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  it("carries class, thread length and part", () => {
    const [s] = holeSites("i1", I, body, [report], (f) => f, false, { bodyId: "p1", standards: k });
    expect(s).toMatchObject({ role: "tapped", size: "M5", threadClass: "6H", threadLength: 6, blind: true, body: "p1", pitch: 0.8 });
    // Another part's instance does not take this segment's Hole data (its own bores still count as bores).
    expect(holeSites("i2", I, body, [report], (f) => f, false, { bodyId: "p2" }).filter((x) => x.feature)).toEqual([]);
  });
});

describe("suggestions", () => {
  it("stops at the thread, not the drill, and names the screw's class", () => {
    const plate = hole("plate", 6, 6, {});
    const block = hole("block", 0, 12, { role: "tapped", blind: true, diameter: 2.5, threadLength: 4, threadClass: "6H" });
    const s = ok(suggestSmartFastener(plate, [block]));
    expect(s.config).toBe("M3×10");
    expect(s.threadClass).toBe("6g");
    expect(s.why).toContain("(6g for the 6H thread)");
    // Without the thread length the 12 mm drill would take an M3×12.
    expect(ok(suggestSmartFastener(plate, [{ ...block, threadLength: undefined }])).config).toBe("M3×12");
  });

  it("takes the head the hole was made for", () => {
    const tapped = hole("block", 0, 10, { role: "tapped", size: "M5", diameter: 4.2, threadLength: Infinity });
    const csk = hole("plate", 6, 6, { size: "M5", diameter: 5.5, fastener: "iso10642", csink: { diameter: 11.2 } });
    const s = ok(suggestSmartFastener(csk, [tapped]));
    // Flush: the head's top on the entry; 6 mm grip + 7.5 mm thread → ISO 10642 M5×16 (overall length).
    expect([s.family, s.config, s.designation, s.seat[2]]).toEqual(["iso10642", "M5×16", "ISO 10642 M5×16", 6]);
    expect(s.warnings).toEqual([]);
    const btn = ok(suggestSmartFastener({ ...csk, fastener: "iso7380", csink: undefined, cbore: { diameter: 10.5, depth: 3.2 } }, [tapped]));
    expect(btn.family).toBe("iso7380");
    // A countersunk hole with a socket head chosen by hand says it will not sit flush.
    const shcs = ok(suggestSmartFastener(csk, [tapped], { head: "iso4762" }));
    expect(shcs.warnings.join(" ")).toContain("countersunk for a flat head");
  });

  it("seats the nut in a spotface made for an ISO 4032 nut", () => {
    const top = hole("a", 10, 5, { size: "M5", diameter: 5.5 });
    // The lower plate was drilled from below with a spotface for the nut.
    const bottom: HoleSite = { instance: "b", label: "Hole", entry: [0, 0, 0], exit: [0, 0, 5], axis: [0, 0, 1], diameter: 5.5, role: "clearance", size: "M5", blind: false, spotface: { diameter: 11, depth: 1 }, fastener: "iso4032" };
    const s = ok(suggestSmartFastener(top, [bottom]));
    expect(s.into.kind).toBe("nut");
    expect(s.grip).toBeCloseTo(9, 9);
    expect(s.nutAt?.[2]).toBeCloseTo(1, 9);
    expect(s.warnings.join(" ")).toContain("spotface made for it");
  });

  it("warns that library screws are coarse for a fine thread", () => {
    const plate = hole("plate", 6, 6, { size: "M8", diameter: 9 });
    const block = hole("block", 0, 20, { role: "tapped", size: "M8", diameter: 7, fine: true, threadLength: Infinity });
    expect(ok(suggestSmartFastener(plate, [block])).warnings.join(" ")).toContain("fine pitch");
  });
});
