import { describe, expect, it } from "vitest";
import { completeVariable, describeDimText, withoutHashes } from "./dimExpr";

const vars = { width: "80 mm", wall: "2 mm", height: "50 mm" };
const values: Record<string, number> = { width: 80, wall: 2, height: 50 };
// A tiny evaluator for the tests: variables, numbers, + and *.
const evaluate = (e: string): number | null => {
  try {
    const js = e.replace(/\bmm\b/g, "").replace(/[A-Za-z_]\w*/g, (n) => (n in values ? String(values[n]) : "NaN"));
    const v = Function(`return (${js})`)() as number;
    return Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
};
const fmt = (v: number) => `${v.toFixed(2)} mm`;

describe("describeDimText", () => {
  it("shows what an expression evaluates to and the variables that drive it", () => {
    const d = describeDimText("#wall * 2 + width", vars, evaluate, fmt);
    expect(d.evaluated).toBe("= 84.00 mm");
    expect(d.vars).toEqual(["wall", "width"]);
  });

  it("says nothing more for a plain number", () => {
    expect(describeDimText("80", vars, evaluate, fmt)).toEqual({ evaluated: null, vars: [], suggestions: [] });
    expect(describeDimText("80 mm", vars, evaluate, fmt).evaluated).toBeNull();
  });

  it("completes the variable being typed, after # or a letter", () => {
    expect(describeDimText("#", vars, evaluate, fmt).suggestions.map((s) => s.name)).toEqual(["width", "wall", "height"]);
    expect(describeDimText("10 + #w", vars, evaluate, fmt).suggestions).toEqual([{ name: "width", value: "80.00 mm" }, { name: "wall", value: "2.00 mm" }]);
    expect(describeDimText("he", vars, evaluate, fmt).suggestions.map((s) => s.name)).toEqual(["height"]);
    // A whole name typed without # is done: no completion to offer.
    expect(describeDimText("height", vars, evaluate, fmt).suggestions).toEqual([]);
  });
});

describe("completeVariable and withoutHashes", () => {
  it("replaces the word being typed and drops the # marks before evaluating", () => {
    expect(completeVariable("10 + #w", "width")).toBe("10 + #width");
    expect(completeVariable("#", "wall")).toBe("#wall");
    expect(completeVariable("2 * he", "height")).toBe("2 * height");
    expect(withoutHashes("#wall * 2 + #width")).toBe("wall * 2 + width");
  });
});
