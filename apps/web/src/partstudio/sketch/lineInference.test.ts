import { initSync } from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { drawLine, spot, type Click } from "./draw";
import { infer } from "./inference";
import { guideSegments, inferenceGlyphs, inferLine } from "./lineInference";
import type { Sketch } from "./sketchModel";
import { solveSketch } from "./solve";

const NODE_FS: string = "node:fs";
beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ NODE_FS)) as { readFileSync(path: URL): Uint8Array };
  initSync({ module: fs.readFileSync(new URL("../../../../../packages/wasm/pkg/gc_wasm_bg.wasm", import.meta.url)) });
});

/** A slanted line from (0,0) to (40,30), a circle of radius 10 about (60,-40). */
const sk = (): Sketch => ({
  points: [
    { id: "a", x: 0, y: 0 },
    { id: "b", x: 40, y: 30 },
    { id: "c", x: 60, y: -40 },
  ],
  entities: [
    { type: "line", id: "l1", p1: "a", p2: "b" },
    { type: "circle", id: "k", center: "c", r: 10 },
  ],
  constraints: [],
});

const R = 1;
const run = (s: Sketch, from: Click, pt: [number, number]) => inferLine(s, from, pt, infer(s, pt, { from: [from.x, from.y], snapRadius: R }), R);

describe("inferLine", () => {
  it("offers perpendicular when leaving a line's end at right angles", () => {
    const s = sk();
    const from: Click = { id: "b", x: 40, y: 30 };
    // (40,30) + 20·(-0.6, 0.8) = (28, 46), nudged off by 0.4.
    const i = run(s, from, [28.3, 46.2])!;
    expect(i.snap).toMatchObject({ kind: "perpendicular", relation: { kind: "perpendicular", to: "l1" } });
    expect((i.at[0] - 40) * 0.8 + (i.at[1] - 30) * 0.6).toBeCloseTo(0, 9);
    const l = drawLine(s, from, { id: null, x: i.at[0], y: i.at[1], snap: i.snap! });
    expect(l.sketch.constraints).toContainEqual({ type: "perpendicular", a: l.line, b: "l1" });
    // No horizontal or vertical on top of the relation.
    expect(l.sketch.constraints.some((c) => c.type === "horizontal" || c.type === "vertical")).toBe(false);
    expect(solveSketch(l.sketch).status).not.toBe("conflicting");
  });

  it("snaps to the tangent point of a circle and makes the line tangent there", () => {
    const s = sk();
    const from: Click = { id: "a", x: 0, y: 0 };
    // Tangent points from the origin to the circle about (60,-40), r 10.
    // Seen from the centre, the start is at angle `toStart`; the tangent points sit `half` either side.
    const D = Math.hypot(60, -40), toStart = Math.atan2(40, -60), half = Math.acos(10 / D);
    const T: [number, number] = [60 + 10 * Math.cos(toStart - half), -40 + 10 * Math.sin(toStart - half)];
    expect((T[0] - 60) * T[0] + (T[1] + 40) * T[1]).toBeCloseTo(0, 9);
    const i = run(s, from, [T[0] + 0.3, T[1] - 0.2])!;
    expect(i.snap).toMatchObject({ kind: "tangent", on: "k", relation: { kind: "tangent", to: "k" } });
    expect(i.at[0]).toBeCloseTo(T[0], 9);
    const l = drawLine(s, from, { id: null, x: i.at[0], y: i.at[1], snap: i.snap! });
    expect(l.sketch.constraints).toEqual(expect.arrayContaining([
      { type: "point_on_circle", p: l.end, circle: "k" },
      { type: "tangent", a: l.line, b: "k" },
    ]));
    const r = solveSketch(l.sketch);
    expect(r.status).toBe("under_constrained");
    expect(inferenceGlyphs(i)).toEqual(["tangent", "on-curve"]);
  });

  it("ends perpendicular on a line", () => {
    const s = sk();
    const from: Click = spot(0, 40);
    // The foot of the perpendicular from (0,40) onto l1: t = (0·0.8 + 40·0.6) = 24 → (19.2, 14.4).
    const i = run(s, from, [19.5, 14.0])!;
    expect(i.snap).toMatchObject({ kind: "perpendicular", on: "l1" });
    expect(i.at[0]).toBeCloseTo(19.2, 9);
    expect(i.at[1]).toBeCloseTo(14.4, 9);
  });

  it("leaves point snaps alone", () => {
    const s = sk();
    const from: Click = spot(0, 40);
    const base = infer(s, [40.2, 30.1], { from: [0, 40], snapRadius: R });
    expect(inferLine(s, from, [40.2, 30.1], base, R)).toBe(base);
  });
});

describe("guideSegments", () => {
  it("runs from the point it aligns with to the pointer", () => {
    const s = sk();
    // Level with b (y = 30) far to the right.
    const i = infer(s, [100, 30.3], { snapRadius: R });
    expect(i.snap?.kind).toBe("align");
    const g = guideSegments(s, i, null, 2)[0];
    expect(g[0][0]).toBeCloseTo(38, 9);
    expect(g[1][0]).toBeCloseTo(102, 9);
    expect(g[0][1]).toBeCloseTo(30, 9);
  });
});
