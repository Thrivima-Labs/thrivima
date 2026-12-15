import { describe, expect, it } from "vitest";
import { axisOf, nextOrder, orderedSteps, reorder, stepSummary, translateOf } from "./explode";
import type { ExplodeStepEntry } from "./model";

// Order keys that sort as strings: enough for the tests, the app uses gc-core's fractional keys.
const between = (a: string | null, b: string | null) => {
  if (b != null) throw new Error("only appends");
  return a == null ? "a" : String.fromCharCode(a.charCodeAt(0) + 1);
};
const step = (id: string, translate: [number, number, number], order?: string, instances = ["i1"]): ExplodeStepEntry => ({ id, instances, translate, order });

describe("explode steps", () => {
  it("play in order-key order, older unkeyed steps first by id", () => {
    const list = orderedSteps([step("e3", [0, 0, 1], "b"), step("e2", [0, 0, 1]), step("e1", [0, 0, 1], "a"), step("e0", [0, 0, 1])]);
    expect(list.map((s) => s.id)).toEqual(["e0", "e2", "e1", "e3"]);
  });
  it("move up and down, and stop at the ends", () => {
    const steps = [step("a", [0, 0, 1], "a"), step("b", [0, 0, 1], "b"), step("c", [0, 0, 1], "c")];
    const keys = reorder(steps, "c", -1, between)!;
    const moved = orderedSteps(steps.map((s) => ({ ...s, order: keys[s.id] })));
    expect(moved.map((s) => s.id)).toEqual(["a", "c", "b"]);
    expect(reorder(steps, "a", -1, between)).toBeNull();
    expect(reorder(steps, "c", 1, between)).toBeNull();
  });
  it("append after the last step", () => {
    expect(nextOrder([step("a", [0, 0, 1], "a"), step("b", [0, 0, 1], "c")], between)).toBe("d");
    expect(nextOrder([], between)).toBe("a");
  });
  it("read a move as one axis and a signed distance, and back", () => {
    expect(axisOf([0, -40, 0])).toEqual({ axis: "y", distance: -40 });
    expect(axisOf([0, 0, 0])).toEqual({ axis: "z", distance: 0 });
    expect(translateOf("x", 25)).toEqual([25, 0, 0]);
  });
  it("say what moves and how far", () => {
    const names: Record<string, string> = { i1: "Part 1", i2: "Part 1 (2)", i3: "Bolt" };
    expect(stepSummary(step("a", [0, 0, 50], "a", ["i2"]), (id) => names[id])).toBe("Part 1 (2) · 50 mm along +Z");
    expect(stepSummary(step("a", [-25.4, 0, 0], "a", ["i1", "i2", "i3"]), (id) => names[id], "in")).toBe("Part 1 and 2 more · 1 in along −X");
  });
});
