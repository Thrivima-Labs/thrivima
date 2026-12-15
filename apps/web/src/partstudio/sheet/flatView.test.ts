import { describe, expect, it } from "vitest";
import type { SheetFlat } from "@graphicad/ai-core";
import { bendNote, flatDrawing } from "./flatView";

const flat: SheetFlat = {
  frame: { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1] },
  min: [0, 0], max: [60, 20], size: [60, 20], area: 1200,
  loops: [
    { outer: true, points: [[0, 0], [60, 0], [60, 20], [0, 20]], edges: [] },
    { outer: false, points: [[10, 5], [12, 5], [12, 7]], edges: [] },
  ],
  bends: [{ id: "B1", face: "face:f.bend.0", faces: ["face:f.bend.0"], feature: "f", direction: "down", angle: 90, radius: 2, k_factor: 0.44, allowance: 4.52, length: 20, line: [[40, 0], [40, 20]], start: [[38, 0], [38, 20]], end: [[42, 0], [42, 20]] }],
};

describe("flat pattern drawing", () => {
  it("flips Y, keeps holes for even-odd fill and labels bends in words", () => {
    const d = flatDrawing(flat);
    expect(d.outline).toBe("M0 20 L60 20 L60 0 L0 0 Z M10 15 L12 15 L12 13 Z");
    expect(d.bends[0]).toMatchObject({ up: false, line: [[40, 20], [40, 0]], label: { text: "B1 DOWN 90° R2" } });
    expect(Math.abs(d.bends[0].label.angle)).toBe(90);
    expect(d.viewBox.split(" ").map(Number)[2]).toBeGreaterThan(60);
    expect(bendNote({ ...flat.bends[0], direction: "up", angle: 180, radius: 0.001 })).toBe("UP 180° R0.001");
  });
});
