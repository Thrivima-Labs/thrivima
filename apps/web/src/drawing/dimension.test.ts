import { describe, expect, it } from "vitest";
import { dimensionAnnotation } from "./dimension";
import type { Pick } from "./model";

const edge = (id: string, a: [number, number], b: [number, number]): Pick => ({
  view: "v1",
  target: { edge: id },
  at: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2],
  ends: [a, b],
});

describe("dimensionAnnotation", () => {
  it("creates a diameter dimension for a single circle", () => {
    const pick: Pick = { view: "v1", target: { edge: "c1" }, at: [10, 10], circle: true };
    const ann = dimensionAnnotation("d1", [pick], [20, 20]);
    expect(ann?.kind).toEqual({ type: "diameter" });
  });

  it("creates an angular dimension for two non-parallel straight edges", () => {
    const a = edge("e1", [0, 0], [40, 0]);
    const b = edge("e2", [0, 0], [30, 30]);
    const ann = dimensionAnnotation("d2", [a, b], [25, 10]);
    expect(ann?.kind).toEqual({ type: "angle" });
  });

  it("keeps a linear dimension for two parallel straight edges", () => {
    const a = edge("e1", [0, 0], [40, 0]);
    const b = edge("e2", [0, 20], [40, 20]);
    const ann = dimensionAnnotation("d3", [a, b], [50, 10]);
    expect(ann?.kind).toEqual({ type: "linear", orientation: "vertical" });
  });
});
