import { describe, expect, it } from "vitest";
import { edgePath, layoutGraph } from "./layout";

const n = (id: string, extra: Partial<{ rank: "first" | "last" }> = {}) => ({ id, w: 100, h: 40, ...extra });

describe("relations layout", () => {
  it("ranks by data flow, sets back edges aside and keeps nodes apart", () => {
    const nodes = [n("vars", { rank: "first" }), n("top"), n("a"), n("b"), n("asm"), n("dwg"), n("ext")];
    const edges = [
      { id: "1", from: "vars", to: "top" },
      { id: "2", from: "top", to: "a" },
      { id: "3", from: "top", to: "b" },
      { id: "4", from: "a", to: "asm" },
      { id: "5", from: "b", to: "asm" },
      { id: "6", from: "asm", to: "dwg" },
      { id: "7", from: "ext", to: "asm" },
      // In context: the assembly feeds a part back.
      { id: "8", from: "asm", to: "a", back: true },
      // A long edge: vars straight to the assembly's drawing.
      { id: "9", from: "vars", to: "dwg" },
    ];
    const r = layoutGraph(nodes, edges);
    const y = (id: string) => r.pos.get(id)!.y;
    expect(y("vars")).toBeLessThan(y("top"));
    expect(y("top")).toBeLessThan(y("a"));
    expect(y("a")).toBe(y("b"));
    expect(y("a")).toBeLessThan(y("asm"));
    expect(y("asm")).toBeLessThan(y("dwg"));
    // The linked document sits right above its consumer, not at the top.
    expect(y("ext")).toBe(y("a"));
    // Same-rank nodes do not overlap.
    expect(Math.abs(r.pos.get("a")!.x - r.pos.get("b")!.x)).toBeGreaterThanOrEqual(100);
    // The long edge bends through a waypoint per rank it crosses.
    expect(r.points.get("9")!.length).toBe(5);
    // The back edge runs from the assembly up to the part.
    const back = r.points.get("8")!;
    expect(back[0].y).toBeGreaterThan(back.at(-1)!.y);
    expect(edgePath(r.points.get("2")!)).toMatch(/^M[\d.]+ [\d.]+ C/);
  });

  it("lays out left to right", () => {
    const r = layoutGraph([n("a"), n("b")], [{ id: "e", from: "a", to: "b" }], { direction: "right" });
    expect(r.pos.get("a")!.x).toBeLessThan(r.pos.get("b")!.x);
    expect(r.pos.get("a")!.y).toBe(r.pos.get("b")!.y);
  });

  it("survives a loop that is not marked", () => {
    const r = layoutGraph([n("a"), n("b")], [{ id: "1", from: "a", to: "b" }, { id: "2", from: "b", to: "a" }]);
    expect(r.pos.size).toBe(2);
  });
});
