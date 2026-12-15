import { describe, expect, it } from "vitest";
import { toolpathSegments } from "./toolpathGeometry";

describe("toolpathSegments", () => {
  it("turns a full-circle arc into chords that return to the start", () => {
    const s = toolpathSegments([
      { kind: "rapid", to: [5, 0, 1] },
      { kind: "cut", to: [5, 0, 0], arc: { center: [0, 0], cw: false } },
    ], 0.01);
    const n = s.positions.length / 6;
    expect(n).toBeGreaterThan(20);
    const last = Array.from(s.positions.slice(-3));
    expect(last[0]).toBeCloseTo(5, 6);
    expect(last[1]).toBeCloseTo(0, 6);
    expect(last[2]).toBeCloseTo(0, 6);
    expect(s.kinds.every((k) => k === "cut")).toBe(true);
  });

  it("expands a peck cycle into feeds and rapids", () => {
    const s = toolpathSegments([
      { kind: "rapid", to: [0, 0, 10] },
      { kind: "drill", to: [0, 0, -6], cycle: { kind: "peck", retract: 1, clearance: 10, peck: 2 } },
    ]);
    expect(s.kinds.filter((k) => k === "plunge").length).toBe(4);
    expect(s.kinds.includes("rapid")).toBe(true);
    expect(s.positions[s.positions.length - 1]).toBe(10);
  });
});
