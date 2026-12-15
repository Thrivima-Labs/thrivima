import { describe, expect, it } from "vitest";
import { spot } from "./draw";
import { typedShape } from "./readout";
import { dimensionValue, emptySketch, exprOf, isDimension } from "./sketchModel";
import { beginsName, nameRun, startsTyping, withBareUnits, withTypedExprs } from "./typedExpr";

const key = (k: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });

describe("nameRun: a typed first point that starts with a function name", () => {
  const steps = (word: string) => {
    const out: string[] = [];
    for (let i = 1; i < word.length; i++) out.push(nameRun(word.slice(0, i), word[i]));
    return out;
  };
  it("sqrt, cos, floor, atan2: the second letter waits, the third types", () => {
    for (const w of ["sqrt", "cos", "floor", "atan2", "min", "exp", "abs", "round", "ceil", "pow", "log", "tan", "sin"]) {
      expect(beginsName(w[0])).toBe(true);
      expect(steps(w).slice(0, 2)).toEqual(["hold", "type"]);
    }
  });
  it("two-letter names type on what follows them", () => {
    expect(steps("ln(")).toEqual(["hold", "type"]);
    expect(steps("pi*")).toEqual(["hold", "type"]);
    expect(steps("pi)")).toEqual(["hold", "type"]);
    expect(nameRun("pi", "2")).toBe("none");
    expect(nameRun("ln", "*")).toBe("none");
  });
  it("tool keys that spell no name stay shortcuts", () => {
    expect(beginsName("g")).toBe(false);
    expect(beginsName("q")).toBe(false);
    expect(beginsName("S")).toBe(false);
    expect(nameRun("l", "c")).toBe("none");
    expect(nameRun("c", "l")).toBe("none");
    expect(nameRun("r", "c")).toBe("none");
    // F then L only waits: no third letter makes it a name.
    expect(nameRun("f", "l")).toBe("hold");
    expect(nameRun("fl", "x")).toBe("none");
    expect(nameRun("fl", "Enter")).toBe("none");
  });
});

describe("startsTyping", () => {
  it("digits, #, ( and a minus always start a value", () => {
    for (const k of ["4", ".", "#", "(", "-"]) expect(startsTyping(key(k), false)).toBe(true);
  });
  it("letters are tool shortcuts until the shape is under way", () => {
    expect(startsTyping(key("b"), false)).toBe(false);
    expect(startsTyping(key("b"), true)).toBe(true);
    expect(startsTyping(key("B", { shiftKey: true }), true)).toBe(true);
    expect(startsTyping(key("_"), true)).toBe(true);
  });
  it("never with Ctrl, Cmd or Alt, and never for named keys", () => {
    expect(startsTyping(key("z", { ctrlKey: true }), true)).toBe(false);
    expect(startsTyping(key("4", { altKey: true }), true)).toBe(false);
    expect(startsTyping(key("Enter"), true)).toBe(false);
    expect(startsTyping(key("Escape"), true)).toBe(false);
  });
});

describe("withTypedExprs", () => {
  it("keeps a typed variable on the dimension it made", () => {
    const s = emptySketch();
    const r = typedShape("rect", s, [spot(0, 0)], [10, 10], spot(0, 0), { width: 42.3, height: 20 });
    if (!r.ok) throw new Error(r.error);
    const out = withTypedExprs(s, r.sketch, { width: 42.3, height: 20 }, { width: "body_w" });
    const dims = out.constraints.filter(isDimension);
    const w = dims.find((c) => dimensionValue(c) === 42.3);
    const h = dims.find((c) => dimensionValue(c) === 20);
    expect(w && exprOf(w)).toBe("body_w");
    expect(h && exprOf(h)).toBeUndefined();
  });

  it("two equal values each take their own dimension", () => {
    const s = emptySketch();
    const r = typedShape("rect", s, [spot(0, 0)], [10, 10], spot(0, 0), { width: 30, height: 30 });
    if (!r.ok) throw new Error(r.error);
    const out = withTypedExprs(s, r.sketch, { width: 30, height: 30 }, { width: "a", height: "b" });
    expect(out.constraints.filter(isDimension).map(exprOf).sort()).toEqual(["a", "b"]);
  });

  it("leaves constraints that were there before alone", () => {
    const s = emptySketch();
    const first = typedShape("circle", s, [spot(0, 0)], [5, 0], spot(0, 0), { diameter: 8 });
    if (!first.ok) throw new Error(first.error);
    const second = typedShape("circle", first.sketch, [spot(20, 0)], [25, 0], spot(20, 0), { diameter: 8 });
    if (!second.ok) throw new Error(second.error);
    const out = withTypedExprs(first.sketch, second.sketch, { diameter: 8 }, { diameter: "d" });
    const dims = out.constraints.filter(isDimension);
    expect(dims.map(exprOf)).toEqual([undefined, "d"]);
  });

  it("returns the same sketch when nothing was typed as an expression", () => {
    const s = emptySketch();
    const r = typedShape("circle", s, [spot(0, 0)], [5, 0], spot(0, 0), { diameter: 8 });
    if (!r.ok) throw new Error(r.error);
    expect(withTypedExprs(s, r.sketch, { diameter: 8 }, {})).toBe(r.sketch);
  });
});

describe("withBareUnits", () => {
  it("puts the unit on bare numbers only", () => {
    expect(withBareUnits("20 mm + 3", "mm")).toBe("20 mm + 3 mm");
    expect(withBareUnits("body_w + 3", "mm")).toBe("body_w + 3 mm");
    expect(withBareUnits("m3_len - 1.5", "in")).toBe("m3_len - 1.5 in");
    expect(withBareUnits("(2+3)", "mm")).toBe("(2 mm+3 mm)");
    expect(withBareUnits("45 deg", "mm")).toBe("45 deg");
  });
});
