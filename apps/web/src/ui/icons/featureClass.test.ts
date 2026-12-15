import { describe, expect, it } from "vitest";
import { FEATURE_KIND_ICONS } from "./cad/core/catalog";
import { FEATURE_CLASSES, featureClass, featureClassName, featureFacts, type FactParam } from "./featureClass";

const expr = (v: string): FactParam => ({ t: "expr", v });
const choice = (v: string): FactParam => ({ t: "choice", v });

describe("feature classes", () => {
  it("has six hues at most, plus the neutral reference class", () => {
    expect(FEATURE_CLASSES.filter((c) => c.id !== "reference")).toHaveLength(6);
  });

  it("gives every catalogue kind a class on purpose, not by falling through to neutral", () => {
    const neutral = new Set(["plane", "import", "derived", "scad", "script", "canvas", "decal"]);
    for (const kind of Object.keys(FEATURE_KIND_ICONS)) {
      const c = featureClass(kind);
      if (c === "reference") expect(neutral.has(kind), `${kind} is neutral by accident`).toBe(true);
    }
  });

  it("follows the operation the way the glyph does", () => {
    expect(featureClass("extrude")).toBe("add");
    expect(featureClass("extrude", "remove")).toBe("cut");
    expect(featureClass("revolve", "intersect")).toBe("cut");
    expect(featureClass("boolean", "subtract")).toBe("cut");
    expect(featureClass("boolean", "union")).toBe("add");
    expect(featureClass("hole")).toBe("cut");
    expect(featureClass("mirror")).toBe("pattern");
    expect(featureClass("fillet")).toBe("modify");
    expect(featureClass("mate", "revolute")).toBe("assembly");
    expect(featureClass("no_such_kind")).toBe("reference");
    expect(featureClassName("cut")).toBe("fc fc-cut");
  });
});

describe("key parameters", () => {
  it("reads a through hole and a drilled one", () => {
    expect(featureFacts({ kind: "hole", params: { type: choice("drilled"), diameter: expr("6 mm"), end: choice("through_all") } })).toEqual(["Ø6", "through"]);
    expect(featureFacts({ kind: "hole", params: { size: { t: "text", v: "M5" }, type: choice("tapped"), end: choice("blind"), depth: expr("12 mm") } })).toEqual(["M5 tapped", "12 mm deep"]);
    expect(featureFacts({ kind: "hole", params: { type: choice("drilled"), diameter: expr("6 mm") } }, { instances: 4 })).toEqual(["Ø6", "through", "4 holes"]);
    expect(featureFacts({ kind: "hole", params: { type: choice("drilled"), diameter: expr("6 mm"), points: { t: "refs", v: ["spoint:s:a", "spoint:s:b"] } } })).toContain("2 holes");
  });

  it("reads extrude depths and end types, falling back to the catalogue default", () => {
    expect(featureFacts({ kind: "extrude", params: { depth: expr("10 mm") } })).toEqual(["10 mm"]);
    expect(featureFacts({ kind: "extrude", params: { depth: expr("10 mm"), end: choice("symmetric") } })).toEqual(["10 mm · symmetric"]);
    expect(featureFacts({ kind: "extrude", params: { end: choice("through_all") } })).toEqual(["through all"]);
    expect(featureFacts({ kind: "extrude", params: {} }, { defaults: (k) => (k === "depth" ? expr("25 mm") : undefined) })).toEqual(["25 mm"]);
    expect(featureFacts({ kind: "extrude", params: { depth: expr("#h / 2") } })).toEqual(["#h / 2"]);
  });

  it("reads patterns, fillets, shells and angles", () => {
    expect(featureFacts({ kind: "linear_pattern", params: { count: expr("6"), spacing: expr("20 mm") } })).toEqual(["6 × 20 mm"]);
    expect(featureFacts({ kind: "linear_pattern", params: { count: expr("4"), distance_type: choice("extent"), extent: expr("90 mm") } })).toEqual(["4 over 90 mm"]);
    expect(featureFacts({ kind: "circular_pattern", params: { count: expr("8") } })).toEqual(["8 over 360°"]);
    expect(featureFacts({ kind: "fillet", params: { radius: expr("2 mm") } })).toEqual(["R2"]);
    expect(featureFacts({ kind: "shell", params: { thickness: expr("1.5 mm"), outward: { t: "bool", v: true } } })).toEqual(["1.5 mm wall", "outward"]);
    expect(featureFacts({ kind: "revolve", params: { angle: expr("180 deg") } })).toEqual(["180°"]);
    expect(featureFacts({ kind: "sketch", params: {} })).toEqual([]);
  });
});
