import { describe, expect, it } from "vitest";
import { CLEAR, clearance, LAYERS, PART, PHASES, program, STOCK, tableAt, TOOL_R, toolAt } from "./machining";

const prog = program();
const lerp3 = (a: number[], b: number[], k: number) => a.map((v, i) => v + (b[i] - v) * k);

describe("five-axis CNC program", () => {
  it("fits the part inside its stock", () => {
    expect(PART.base.x).toBeLessThan(STOCK.x);
    expect(PART.base.z).toBeLessThan(STOCK.z);
    expect(PART.boss.top).toBeLessThan(STOCK.y);
    expect(LAYERS[LAYERS.length - 1]).toBe(PART.base.top);
  });

  it("never runs the cutter into the part while roughing", () => {
    const rough = prog.points.filter((w) => w.phase === "rough");
    for (let i = 1; i < rough.length; i++) {
      const a = rough[i - 1];
      const b = rough[i];
      // Sample along each move; below the clearance height the tool must stay a radius off the material at its level.
      for (let k = 0; k <= 20; k++) {
        const [x, y, z] = lerp3(a.p, b.p, k / 20);
        if (y < CLEAR) expect(clearance(x, z, y)).toBeGreaterThanOrEqual(TOOL_R - 1e-6);
      }
    }
  });

  it("covers every layer, top down, and clears the stock's footprint", () => {
    const layers = new Set(prog.points.filter((w) => w.phase === "rough" && w.cut).map((w) => w.p[1]));
    expect([...layers]).toEqual([...LAYERS]);
    const xs = prog.points.filter((w) => w.phase === "rough" && w.cut).map((w) => w.p[0]);
    expect(Math.max(...xs)).toBeGreaterThanOrEqual(STOCK.x / 2);
    expect(Math.min(...xs)).toBeLessThanOrEqual(-STOCK.x / 2);
  });

  it("finishes the walls with the cutter tangent to them", () => {
    for (const w of prog.points.filter((w) => w.phase === "finish" && w.cut)) {
      // At y 24 the wall is the body's, at y 7 the base's: one tool radius off either way.
      expect(clearance(w.p[0], w.p[2], w.p[1])).toBeCloseTo(TOOL_R, 6);
    }
  });

  it("drills each hole at its centre, deeper than the material", () => {
    const plunges = prog.points.filter((w) => w.phase === "drill" && w.cut);
    expect(plunges.map((w) => w.hole)).toEqual([0, 1, 2, 3, 4]);
    PART.holes.forEach(([x, z], i) => {
      expect(plunges[i].p[0]).toBe(x);
      expect(plunges[i].p[2]).toBe(z);
      expect(plunges[i].p[1]).toBeLessThan(0);
    });
    expect(plunges[4].p[1]).toBeLessThan(PART.boss.top - 2 * PART.boss.bore);
  });

  it("runs forward in time, phase by phase, and ends parked above the part", () => {
    for (let i = 1; i < prog.points.length; i++) expect(prog.points[i].t).toBeGreaterThanOrEqual(prog.points[i - 1].t);
    expect(prog.duration).toBeCloseTo(PHASES.rough + PHASES.finish + PHASES.drill + 0.4, 9);
    expect(prog.points[prog.points.length - 1].p[1]).toBeGreaterThan(CLEAR);
    expect(toolAt(prog, 1e9).p).toEqual(prog.points[prog.points.length - 1].p);
  });

  it("tilts and turns the table only while finishing, and brings it home", () => {
    expect(tableAt(prog, prog.start.finish - 0.01)).toEqual({ a: -0, c: 0 });
    const mid = tableAt(prog, prog.start.finish + PHASES.finish / 2);
    expect(mid.a).toBeLessThan(-0.4);
    expect(mid.c).toBeCloseTo(Math.PI, 9);
    const end = tableAt(prog, prog.start.drill);
    expect(Math.abs(end.a)).toBeLessThan(1e-9);
    expect(end.c).toBeCloseTo(2 * Math.PI, 9);
  });
});
