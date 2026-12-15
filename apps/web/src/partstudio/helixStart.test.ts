import { describe, expect, it } from "vitest";
import { curveStartLabel, sectionOffStart } from "./helixStart";
import { PRINCIPAL_PLANES, type Region } from "./sketch/sketchModel";

/** A right-handed helix about Z, radius 5, pitch 26/3, 3 turns, starting on +Y (the Right plane). */
const helix = (() => {
  const out: number[] = [];
  for (let i = 0; i <= 3 * 64; i++) {
    const t = (i / 64) * 2 * Math.PI;
    out.push(-5 * Math.sin(t), 5 * Math.cos(t), (26 / 3) * (i / 64));
  }
  return new Float32Array(out);
})();
/** The auger blade's slot section, (1, 0)…(8.4, 0), 0.8 wide, as a box outline in its sketch. */
const slot: Pick<Region, "outer"> = {
  outer: {
    segs: [
      { type: "line", a: [0.6, -0.4], b: [8.8, -0.4], entity: "a" },
      { type: "line", a: [8.8, -0.4], b: [8.8, 0.4], entity: "b" },
      { type: "line", a: [8.8, 0.4], b: [0.6, 0.4], entity: "c" },
      { type: "line", a: [0.6, 0.4], b: [0.6, -0.4], entity: "d" },
    ],
  },
};

describe("helix start (book phase 3, 3D-33)", () => {
  it("is marked Start with an arrow along the first stretch", () => {
    const l = curveStartLabel(helix)!;
    expect(l.text).toBe("Start");
    expect(l.from).toEqual([-0, 5, 0]);
    expect(l.at[0]).toBeLessThan(0);
    expect(l.at[2]).toBeGreaterThan(0);
    expect(curveStartLabel(new Float32Array([1, 2, 3]))).toBeNull();
  });
  it("a section on the Right plane is at the start; on Front it is off the plane", () => {
    const start: [number, number, number] = [0, 5, 0];
    expect(sectionOffStart(start, PRINCIPAL_PLANES["plane:right"], slot, "mm")).toBeNull();
    expect(sectionOffStart(start, PRINCIPAL_PLANES["plane:front"], slot, "mm")).toMatch(/5\.00 mm off the section's plane/);
  });
  it("a section across the axis from the start is called out too", () => {
    expect(sectionOffStart([0, -5, 0], PRINCIPAL_PLANES["plane:right"], slot, "mm")).toMatch(/from the section/);
  });
});
