/** Offsets of ellipses and splines in the sketch DSL: the sketcher's own (offset.ts), a spline through points of the true offset. */
import * as gc from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { compileSketch, regionInfo, labeller, type EntityInput, type OperationInput } from "./sketch";
import { loadWasm } from "./testing/wasmHost";
import type { Region, Sketch, SolveResult } from "./types";

const evaluate = (e: string, v: Record<string, string>) => JSON.parse(gc.expr_evaluate(e, JSON.stringify(v)));
const solve = (s: Sketch): SolveResult => JSON.parse(gc.sketch_solve(JSON.stringify(s)));
const regions = (s: Sketch, c: string[]): Region[] => JSON.parse(gc.sketch_regions(JSON.stringify(s), JSON.stringify(c)));

beforeAll(loadWasm);

function run(entities: EntityInput[], operations: OperationInput[]) {
  const c = compileSketch({ entities, operations }, { variables: {}, evaluate });
  return { c, r: c.issues.length ? null : solve(c.sketch) };
}

describe("sketch DSL: offset of free curves", () => {
  it("offsets an ellipse outward to a closed spline round it", () => {
    const { c, r } = run([{ type: "ellipse", id: "e", center: [0, 0], major_radius: 20, minor_radius: 10, fixed: true }], [{ type: "offset", id: "o", of: ["e"], distance: 3 }]);
    expect(c.issues).toEqual([]);
    const sp = c.sketch.entities.find((x) => x.type === "spline");
    expect(sp).toBeTruthy();
    expect(r?.status).not.toBe("conflicting");
    // The ellipse and the ring round it: together the area inside its true offset, πab + 3·perimeter + π·3² ≈ 947 mm².
    const rs = regionInfo("s1", regions(r!.sketch, c.construction), labeller(c.handles));
    const total = rs.reduce((a, x) => a + x.area_mm2, 0);
    expect(rs).toHaveLength(2);
    expect(total).toBeGreaterThan(Math.PI * 20 * 10 + 2 * Math.PI * 15 * 3 * 0.95);
    expect(total).toBeLessThan(Math.PI * 23 * 13 * 1.02);
  });
  it("offsets an open spline to the side asked", () => {
    const { c, r } = run([{ type: "spline", id: "s", points: [[0, 0], [10, 8], [20, 0]], fixed: true }], [{ type: "offset", id: "o", of: ["s"], distance: 2, side: "left" }]);
    expect(c.issues).toEqual([]);
    expect(c.sketch.entities.filter((x) => x.type === "spline")).toHaveLength(2);
    expect(r?.status).not.toBe("conflicting");
  });
});
