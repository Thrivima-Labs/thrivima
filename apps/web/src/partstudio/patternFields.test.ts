import { describe, expect, it } from "vitest";
import type { ParamValue } from "../doc/types";
import type { FeatureDef, ParamSpec } from "./catalog";
import { flipOf, instanceLabels, layoutFields, patternSummary, sectionInUse, skipNames, toggleSkip } from "./fieldLayout";
import { expandRefs, refForField } from "./fieldRefs";
import { patternLabels } from "./patternGuide";

const spec = (key: string, type: "refs" | "bool" | "count" | "length" = "length"): ParamSpec => ({
  key,
  label: key,
  kind: type === "refs" ? { type: "refs", select: key === "targets" ? "features" : "axis", min: 0, max: 1 } : { type },
  default: type === "bool" ? { t: "bool", v: false } : type === "refs" ? { t: "refs", v: [] } : { t: "expr", v: "1" },
});
const linear: FeatureDef = {
  kind: "linear_pattern",
  label: "Linear pattern",
  category: "Pattern",
  summary: "",
  params: [spec("targets", "refs"), spec("direction", "refs"), spec("opposite", "bool"), spec("count", "count"), spec("spacing"), spec("direction2", "refs"), spec("opposite2", "bool"), spec("count2", "count"), spec("spacing2")],
};

describe("layoutFields", () => {
  it("puts each Opposite switch on its direction and folds the second direction away", () => {
    const l = layoutFields(linear, linear.params);
    expect(l.main.map((s) => s.key)).toEqual(["targets", "direction", "count", "spacing"]);
    expect(l.sections).toHaveLength(1);
    expect(l.sections[0].section.title).toBe("Second direction");
    expect(l.sections[0].specs.map((s) => s.key)).toEqual(["direction2", "count2", "spacing2"]);
    expect(flipOf(linear, "direction")?.key).toBe("opposite");
    expect(flipOf(linear, "direction2")?.key).toBe("opposite2");
    expect(flipOf(linear, "targets")).toBeNull();
  });
  it("leaves a feature without flips alone (Revolve's axis has none)", () => {
    const revolve: FeatureDef = { ...linear, kind: "revolve", params: [spec("axis", "refs"), spec("angle")] };
    expect(flipOf(revolve, "axis")).toBeNull();
    expect(layoutFields(revolve, revolve.params).main.map((s) => s.key)).toEqual(["axis", "angle"]);
  });
  it("opens the second direction once it has a direction", () => {
    const sec = layoutFields(linear, linear.params).sections[0].section;
    expect(sectionInUse(sec, {})).toBe(false);
    expect(sectionInUse(sec, { direction2: { t: "refs", v: [] } })).toBe(false);
    expect(sectionInUse(sec, { direction2: { t: "refs", v: ["axis:y"] } })).toBe(true);
  });
});

describe("patternSummary", () => {
  const counts = (n: Record<string, number>) => (k: string) => n[k] ?? null;
  const p: Record<string, ParamValue> = {};
  it("says how many instances the rebuild made", () => {
    expect(patternSummary("linear_pattern", p, undefined, counts({}))).toBeNull();
    expect(patternSummary("linear_pattern", p, { instances: 4, skipped: [] }, counts({}))).toBe("4 instances");
    expect(patternSummary("circular_pattern", p, { instances: 1, skipped: [] }, counts({}))).toBe("1 instance");
  });
  it("names a grid's shape and what missed the part", () => {
    const grid = { direction2: { t: "refs", v: ["axis:y"] } } as Record<string, ParamValue>;
    expect(patternSummary("linear_pattern", grid, { instances: 6, skipped: [] }, counts({ count: 3, count2: 2 }))).toBe("6 instances (3 × 2)");
    expect(patternSummary("linear_pattern", p, { instances: 4, skipped: ["5", "6"] }, counts({}))).toBe("4 of 6 instances: 2 miss the part");
    expect(patternSummary("linear_pattern", p, { instances: 5, skipped: ["6"] }, counts({}))).toBe("5 of 6 instances: 1 misses the part");
  });
  it("words a mirror as original and copy", () => {
    expect(patternSummary("mirror", p, { instances: 2, skipped: [] }, counts({}))).toBe("Original and mirrored copy");
    expect(patternSummary("mirror", p, { instances: 1, skipped: ["copy"] }, counts({}))).toBe("The mirrored copy misses the part");
    expect(patternSummary("extrude", p, { instances: 2 }, counts({}))).toBeNull();
  });
});

describe("refForField", () => {
  const bodies = [{ id: "ex", faces: [{ ref: "face:ex.end" }, { ref: "face:cut.side.c1" }, { ref: "face:lp.1.0.cut0" }] }, { id: "lp.0.ex", faces: [{ ref: "face:lp.0.ex.end" }] }];
  it("takes a face in a Features field as the feature that made it", () => {
    expect(refForField("features", "face:cut.side.c1", bodies)).toBe("feature:cut");
    expect(refForField("features", "face:lp.1.0.cut0", bodies)).toBe("feature:lp");
  });
  it("takes the part when that feature made the part", () => {
    expect(refForField("features", "face:ex.end", bodies)).toBe("body:ex");
    expect(refForField("features", "face:lp.0.ex.end", bodies)).toBe("body:lp.0.ex");
  });
  it("passes what a field accepts and refuses the rest", () => {
    expect(refForField("features", "body:ex", bodies)).toBe("body:ex");
    expect(refForField("axis", "face:ex.end", bodies)).toBe("face:ex.end");
    expect(refForField("axis", "edge:a|b", bodies)).toBe("edge:a|b");
    expect(refForField("edges", "body:ex", bodies)).toBeNull();
  });
  it("lights a feature as its faces", () => {
    expect(expandRefs(["feature:cut", "edge:x|y"], bodies)).toEqual(["face:cut.side.c1", "edge:x|y"]);
  });
});

describe("patternLabels", () => {
  it("draws an arrow per direction from the repeated thing to the last instance", () => {
    const l = patternLabels(
      { guide: { kind: "linear", extent: false, anchor: [5, 5, 5], dirs: [{ dir: [1, 0, 0], step: 10, count: 4 }, { dir: [0, -1, 0], step: 6, count: 2 }] } },
      "mm",
    );
    expect(l.map((x) => [x.from, x.at, x.text])).toEqual([
      [[5, 5, 5], [35, 5, 5], "4 × 10.00 mm"],
      [[5, 5, 5], [5, -1, 5], "2 × 6.00 mm"],
    ]);
  });
  it("labels an extent by its length and skips a direction of one", () => {
    const l = patternLabels({ guide: { kind: "linear", extent: true, anchor: [0, 0, 0], dirs: [{ dir: [0, 0, 1], step: -15, count: 3 }, { dir: [1, 0, 0], step: 5, count: 1 }] } }, "mm");
    expect(l).toHaveLength(1);
    expect(l[0].at).toEqual([0, 0, -30]);
    expect(l[0].text).toBe("3 over 30.00 mm");
  });
  it("draws a circular pattern's radius and step", () => {
    const [c] = patternLabels({ guide: { kind: "circular", origin: [0, 0, 0], axis: [0, 0, 1], step: 60, count: 6, anchor: [12, 0, 5] } }, "mm");
    expect(c.from).toEqual([0, 0, 5]);
    expect(c.at).toEqual([12, 0, 5]);
    expect(c.text).toBe("6 × 60°");
    expect(patternLabels({ guide: { kind: "mirror", origin: [0, 0, 0], normal: [1, 0, 0], anchor: [1, 1, 1] } }, "mm")).toEqual([]);
    expect(patternLabels(undefined, "mm")).toEqual([]);
  });
});

describe("Extrude's start offset section", () => {
  it("opens by itself only for an offset that is not zero", () => {
    const sec = { id: "start", title: "Start offset", lead: "start_offset", keys: ["start_offset"] };
    expect(sectionInUse(sec, { start_offset: { t: "expr", v: "0 mm" } })).toBe(false);
    expect(sectionInUse(sec, { start_offset: { t: "expr", v: "0" } })).toBe(false);
    expect(sectionInUse(sec, { start_offset: { t: "expr", v: "5 mm" } })).toBe(true);
    expect(sectionInUse(sec, { start_offset: { t: "expr", v: "-0.5 mm" } })).toBe(true);
  });
});


describe("skip instances", () => {
  it("lists every instance of a row, a grid and a turn, and none for a mirror", () => {
    expect(instanceLabels({ kind: "linear", extent: false, dirs: [{ dir: [1, 0, 0], step: 10, count: 3 }] })).toEqual(["1", "2", "3"]);
    expect(instanceLabels({ kind: "linear", extent: false, dirs: [{ dir: [1, 0, 0], step: 10, count: 2 }, { dir: [0, 1, 0], step: 10, count: 2 }] })).toEqual(["1×1", "2×1", "1×2", "2×2"]);
    expect(instanceLabels({ kind: "curve", points: [], count: 4, length: 30, closed: false })).toHaveLength(4);
    expect(instanceLabels({ kind: "circular", origin: [0, 0, 0], axis: [0, 0, 1], step: 10, count: 100 })).toEqual([]);
    expect(instanceLabels({ kind: "mirror", origin: [0, 0, 0], normal: [0, 0, 1] })).toEqual([]);
  });
  it("toggles one instance in or out, spelling out ranges and keeping the order", () => {
    expect(toggleSkip("", "3")).toBe("3");
    expect(toggleSkip("5, 3", "4")).toBe("3, 4, 5");
    expect(toggleSkip("3-5", "4")).toBe("3, 5");
    expect(toggleSkip("2 x 2", "2×1")).toBe("2×1, 2×2");
    expect(skipNames("2; 4 - 6")).toEqual(["2", "4", "5", "6"]);
  });
  it("says how many were left out", () => {
    const guide = { kind: "linear" as const, extent: false, dirs: [{ dir: [1, 0, 0] as [number, number, number], step: 10, count: 4 }], skip: ["2", "4"] };
    expect(patternSummary("linear_pattern", {}, { instances: 2, skipped: [], guide }, () => null)).toBe("2 of 4 instances, 2 left out");
  });
});

describe("Thin section (extrude, revolve)", () => {
  const thinDef: FeatureDef = {
    kind: "extrude",
    label: "Extrude",
    category: "Solid",
    summary: "",
    params: [spec("depth"), { ...spec("thin"), kind: { type: "choice", options: [["off", "Off"], ["one_side", "One side"]] }, default: { t: "choice", v: "off" } }, spec("thickness")],
  };
  it("folds the thin fields away until Thin is on", () => {
    const { main, sections } = layoutFields(thinDef, thinDef.params);
    expect(main.map((s) => s.key)).toEqual(["depth"]);
    const thin = sections.find((s) => s.section.id === "thin");
    expect(thin?.specs.map((s) => s.key)).toEqual(["thin", "thickness"]);
    expect(sectionInUse(thin!.section, {})).toBe(false);
    expect(sectionInUse(thin!.section, { thin: { t: "choice", v: "off" } })).toBe(false);
    expect(sectionInUse(thin!.section, { thin: { t: "choice", v: "one_side" } })).toBe(true);
  });
});
