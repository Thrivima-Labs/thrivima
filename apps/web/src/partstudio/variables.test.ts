import { describe, expect, it } from "vitest";
import type { Feature } from "../doc/types";
import { complete, completions, identifiersIn, nameProblem, usersOf, valueParts, variablesIn, variablesUsedBy, wordAt } from "./variables";

describe("identifiersIn", () => {
  it("finds names, not unit words after numbers or exponents", () => {
    expect(identifiersIn("width / 2 + 10 mm")).toEqual(["width"]);
    expect(identifiersIn("2.5in + 1e5 + depth*2deg")).toEqual(["depth"]);
    expect(identifiersIn("m * 2")).toEqual(["m"]);
    expect(variablesIn("w + w + h", ["w", "x"])).toEqual(["w"]);
  });
});

describe("completion", () => {
  it("finds the word at the caret", () => {
    expect(wordAt("width / 2", 3)).toEqual({ start: 0, end: 5, prefix: "wid" });
    expect(wordAt("10 + de", 7)).toEqual({ start: 5, end: 7, prefix: "de" });
    expect(wordAt("12", 2)).toBeNull();
    expect(wordAt("10 mm", 5)).toBeNull();
    expect(wordAt("", 0)).toBeNull();
  });
  it("lists names that start with the prefix, then those that contain it", () => {
    expect(completions(["depth", "wall_depth", "width"], "dep")).toEqual(["depth", "wall_depth"]);
    expect(completions(["depth"], "depth")).toEqual([]);
    expect(completions(["Depth", "x"], "de")).toEqual(["Depth"]);
  });
  it("replaces the whole word and puts the caret after it", () => {
    expect(complete("wid / 2", 3, "width")).toEqual({ text: "width / 2", caret: 5 });
    expect(complete("10 + de", 7, "depth")).toEqual({ text: "10 + depth", caret: 10 });
  });
});

describe("nameProblem", () => {
  it("says why a name can't be used", () => {
    expect(nameProblem("", [])).toBe("Name it first.");
    expect(nameProblem("2x", [])).toMatch(/Start with a letter/);
    expect(nameProblem("mm", [])).toMatch(/unit or function/);
    expect(nameProblem("w", ["w"])).toBe("A variable has this name.");
    expect(nameProblem("wall_t", ["w"])).toBeNull();
  });
});

describe("usersOf", () => {
  const f = (id: string, params: Feature["params"]): Feature => ({ id, name: id, order: id, kind: "extrude", suppressed: false, params });
  it("finds expressions and sketch dimensions that use a variable", () => {
    const fs = [
      f("ex", { depth: { t: "expr", v: "t * 2" } }),
      f("sk", { geometry: { t: "json", v: { constraints: [{ type: "length", d: 40, expr: "w" }] } } }),
      f("fi", { radius: { t: "expr", v: "3 mm" } }),
    ];
    expect(usersOf(fs, "t").map((x) => x.id)).toEqual(["ex"]);
    expect(usersOf(fs, "w").map((x) => x.id)).toEqual(["sk"]);
    expect(usersOf(fs, "r")).toEqual([]);
  });
  it("shows a value and its unit apart", () => {
    expect(valueParts(80, "length")).toEqual({ number: "80", unit: "mm" });
    expect(valueParts(22.5, "angle")).toEqual({ number: "22.5", unit: "°" });
    expect(valueParts(3, "scalar")).toEqual({ number: "3", unit: "" });
    expect(valueParts(undefined, "length")).toEqual({ number: "", unit: "" });
  });
});

describe("variablesUsedBy", () => {
  const f = (params: Feature["params"]): Feature => ({ id: "x", name: "x", order: "x", kind: "extrude", suppressed: false, params });
  it("lists each known variable a feature reads once, units and unknown names left out", () => {
    const feat = f({
      depth: { t: "expr", v: "t * 2 + w" },
      geometry: { t: "json", v: { constraints: [{ type: "length", d: 40, expr: "w / 2" }, { type: "radius", d: 3, expr: "r + 1 mm" }] } },
    });
    expect(variablesUsedBy(feat, ["t", "w", "r", "h"])).toEqual(["t", "w", "r"]);
    expect(variablesUsedBy(feat, ["mm"])).toEqual([]);
    expect(variablesUsedBy(f({ radius: { t: "expr", v: "3 mm" } }), ["t"])).toEqual([]);
  });
});
