import { describe, expect, it } from "vitest";
import type { Feature } from "../doc/types";
import type { FeatureDef } from "./catalog";
import { angleShown, angleStored, commitOp, editDraft, isDirty, isIncompleteExpr, losesInput, newDraft, notInKernel, previewBlocker, previewOps, sentence, statusMessage, validateDraft, type Evaluate } from "./draft";

// A small stand-in for gc-core's evaluator: numbers with an optional known unit, and one variable.
const UNIT: Record<string, number> = { mm: 1, cm: 10, m: 1000, in: 25.4 };
const evaluate: Evaluate = (text) => {
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*([a-z]*)\s*$/.exec(text);
  if (m && (!m[2] || UNIT[m[2]])) return { value: Number(m[1]) * (UNIT[m[2]] ?? 1) };
  if (text.trim() === "w") return { value: 20 };
  return { error: "unknown variable `x`" };
};

const fillet: FeatureDef = {
  kind: "fillet",
  label: "Fillet",
  category: "Solid",
  summary: "Round edges",
  params: [
    { key: "edges", label: "Edges", kind: { type: "refs", select: "edges", min: 1, max: null }, default: { t: "refs", v: [] } },
    { key: "radius", label: "Radius", kind: { type: "length" }, default: { t: "expr", v: "2 mm" } },
  ],
};

describe("validateDraft: an expression of the wrong dimension (book 3D-26)", () => {
  // gc-core's evaluator reports the dimension: "50 / 3mm" is a length^-1, which the server refuses.
  const dims: Evaluate = (text) => (text === "50 / 3mm" ? { value: 16.6667, dim: "length^-1" } : text === "30 deg" ? { value: 30, dim: "angle" } : { value: 16.6667, dim: text.includes("mm") ? "length" : "scalar" });
  const radius = (v: string) => ({ edges: { t: "refs" as const, v: ["edge:e1"] }, radius: { t: "expr" as const, v } });
  it("stops Done on a length field that comes to another dimension", () => {
    expect(validateDraft(fillet, radius("50 / 3mm"), dims).radius).toBe("Expected a length, got length^-1.");
    expect(validateDraft(fillet, radius("30 deg"), dims).radius).toBe("Expected a length, got angle.");
  });
  it("accepts a length and a bare number", () => {
    expect(validateDraft(fillet, radius("50/3 mm"), dims)).toEqual({});
    expect(validateDraft(fillet, radius("50/3"), dims)).toEqual({});
  });
});

describe("isIncompleteExpr", () => {
  it("skips a unit that is the start of a longer one: 4.5 m on its way to 4.5 mm", () => {
    expect(isIncompleteExpr("4.5 m", evaluate)).toBe(true);
    expect(isIncompleteExpr("4.5 mm", evaluate)).toBe(false);
    expect(isIncompleteExpr("4.5", evaluate)).toBe(false);
  });
  it("skips trailing operators, a trailing point, empty text and errors", () => {
    for (const t of ["4 +", "4.", "(", "", "  ", "4 x"]) expect(isIncompleteExpr(t, evaluate)).toBe(true);
  });
  it("accepts variables, including one that looks like a unit prefix on its own", () => {
    expect(isIncompleteExpr("w", evaluate)).toBe(false);
    expect(isIncompleteExpr("auto", evaluate)).toBe(false);
  });
});

describe("drafts", () => {
  const at = { id: "fNEW", name: "Fillet 1", order: "a5" };

  it("a new feature commits one add_feature with its final parameters", () => {
    const d = { ...newDraft(fillet, at), params: { edges: { t: "refs" as const, v: ["edge:a|b"] }, radius: { t: "expr" as const, v: "4.5 mm" } } };
    const op = commitOp(d, "t1", undefined);
    expect(op).toEqual({
      op: "add_feature",
      tab: "t1",
      feature: { id: "fNEW", name: "Fillet 1", order: "a5", kind: "fillet", params: { edges: { t: "refs", v: ["edge:a|b"] }, radius: { t: "expr", v: "4.5 mm" } }, suppressed: false },
    });
    expect(previewOps(d, "t1", undefined)).toEqual([op]);
  });

  it("an edit commits one batch of the changed parameters only", () => {
    const f: Feature = { id: "f1", name: "Fillet 1", order: "a1", kind: "fillet", params: { edges: { t: "refs", v: ["edge:a|b"] }, radius: { t: "expr", v: "2 mm" } }, suppressed: false };
    const d = editDraft(f);
    expect(commitOp(d, "t1", f)).toBeNull();
    expect(isDirty(d, f)).toBe(false);
    d.params = { ...d.params, radius: { t: "expr", v: "3 mm" } };
    d.name = "Round";
    expect(commitOp(d, "t1", f)).toEqual({
      op: "batch",
      ops: [
        { op: "set_param", tab: "t1", feature: "f1", key: "radius", value: { t: "expr", v: "3 mm" } },
        { op: "rename_feature", tab: "t1", feature: "f1", name: "Round" },
      ],
    });
    expect(previewOps(d, "t1", f)).toEqual([{ op: "set_param", tab: "t1", feature: "f1", key: "radius", value: { t: "expr", v: "3 mm" } }]);
  });

  it("an empty name keeps the old one", () => {
    const f: Feature = { id: "f1", name: "Fillet 1", order: "a1", kind: "fillet", params: {}, suppressed: false };
    const d = { ...editDraft(f), name: "  " };
    expect(commitOp(d, "t1", f)).toBeNull();
  });

  // QA THR-004: Esc on a selection field cancels the whole dialog; what was entered must be restorable.
  it("cancelling loses input only once something was entered that Done would keep", () => {
    const fresh = newDraft(fillet, at);
    const start = JSON.stringify([fresh.params, fresh.name]);
    expect(losesInput(fresh, start, undefined)).toBe(false);
    const picked = { ...fresh, params: { ...fresh.params, edges: { t: "refs" as const, v: ["edge:a|b"] } } };
    expect(losesInput(picked, start, undefined)).toBe(true);

    const f: Feature = { id: "f1", name: "Fillet 1", order: "a1", kind: "fillet", params: { edges: { t: "refs", v: ["edge:a|b"] }, radius: { t: "expr", v: "2 mm" } }, suppressed: false };
    const e = editDraft(f);
    const eStart = JSON.stringify([e.params, e.name]);
    expect(losesInput({ ...e, params: { ...e.params, radius: { t: "expr", v: "3 mm" } } }, eStart, f)).toBe(true);
    // Typed and typed back: nothing to restore.
    expect(losesInput({ ...e, params: { ...e.params, radius: { t: "expr", v: "2 mm" } } }, eStart, f)).toBe(false);
  });
});

// The Boolean definition as gc-core's catalog has it (features.rs): Tools only for subtract and intersect.
const boolean: FeatureDef = {
  kind: "boolean",
  label: "Boolean",
  category: "Body",
  summary: "Union, subtract or intersect bodies.",
  params: [
    { key: "operation", label: "Operation", kind: { type: "choice", options: [["union", "Union"], ["subtract", "Subtract"], ["intersect", "Intersect"]] }, default: { t: "choice", v: "union" } },
    { key: "targets", label: "Targets", kind: { type: "refs", select: "bodies", min: 1, max: null }, default: { t: "refs", v: [] } },
    { key: "tools", label: "Tools", kind: { type: "refs", select: "bodies", min: 0, max: null }, default: { t: "refs", v: [] }, visible_when: ["operation", ["subtract", "intersect"]] },
  ],
};

describe("features Done must not commit invalid (QA THR-006, THR-007)", () => {
  const parts = (...ids: string[]) => ({ t: "refs" as const, v: ids.map((i) => `body:${i}`) });
  it("Union with one target names the missing second part on Targets, and does not preview", () => {
    const one = { operation: { t: "choice" as const, v: "union" }, targets: parts("a") };
    expect(validateDraft(boolean, one, evaluate)).toEqual({ targets: "Union joins two or more parts: pick another target." });
    expect(previewBlocker(boolean, one, evaluate)).not.toBeNull();
    const two = { ...one, targets: parts("a", "b") };
    expect(validateDraft(boolean, two, evaluate)).toEqual({});
    expect(previewBlocker(boolean, two, evaluate)).toBeNull();
  });
  it("Subtract with one target is left to its visible Tools field; no targets keeps the usual message", () => {
    const sub = { operation: { t: "choice" as const, v: "subtract" }, targets: parts("a") };
    expect(validateDraft(boolean, sub, evaluate).targets).toBeUndefined();
    expect(validateDraft(boolean, { operation: { t: "choice" as const, v: "union" }, targets: parts() }, evaluate).targets).toMatch(/^Select/);
  });
  it("built kernel feature kinds including draft have no notInKernel blocker", () => {
    for (const k of ["draft", "fillet", "boolean", "shell", "extrude"]) expect(notInKernel(k)).toBeNull();
  });
});

describe("previewBlocker and validateDraft", () => {
  const d = newDraft(fillet, { id: "f", name: "Fillet 1", order: "a" });
  it("waits for a selection and for complete input", () => {
    expect(previewBlocker(fillet, d.params, evaluate)).toBe("Edges is empty");
    const picked = { ...d.params, edges: { t: "refs" as const, v: ["edge:a|b"] } };
    expect(previewBlocker(fillet, picked, evaluate)).toBeNull();
    expect(previewBlocker(fillet, { ...picked, radius: { t: "expr", v: "4.5 m" } }, evaluate)).toBe("Radius is incomplete");
  });
  it("names what is missing in sentences", () => {
    expect(validateDraft(fillet, d.params, evaluate)).toEqual({ edges: "Select at least one edge or face." });
    expect(validateDraft(fillet, { ...d.params, radius: { t: "expr", v: "" } }, evaluate).radius).toBe("Enter a value.");
    expect(validateDraft(fillet, { ...d.params, radius: { t: "expr", v: "x" } }, evaluate).radius).toBe('Unknown variable "x".');
  });
  it("turns gc-core fragments into sentences", () => {
    expect(sentence("division by zero")).toBe("Division by zero.");
    expect(sentence("Done!")).toBe("Done!");
    expect(statusMessage("OCCT Standard_Failure: There are no suitable edges for chamfer or fillet")).toBe("There are no suitable edges for chamfer or fillet.");
  });
});

describe("angle text", () => {
  it("shows gc-core's deg as the degree mark and stores it back exactly", () => {
    expect(angleShown("0 deg")).toBe("0°");
    expect(angleShown("30 deg + 12.5 deg")).toBe("30° + 12.5°");
    expect(angleStored("45°")).toBe("45 deg");
    expect(angleStored("45 °")).toBe("45 deg");
    for (const s of ["0 deg", "30 deg + 12.5 deg", "30deg", "a deg", "(30) deg", "1 rad", "angle * 2", "30 degrees"]) {
      expect(angleStored(angleShown(s))).toBe(s);
    }
  });
  it("leaves forms it cannot show exactly alone", () => {
    expect(angleShown("30deg")).toBe("30deg");
    expect(angleShown("1 rad")).toBe("1 rad");
    expect(angleShown("30 degrees")).toBe("30 degrees");
  });
});

describe("validateDraft: a thin wall from open curves alone", () => {
  const extrude: FeatureDef = {
    kind: "extrude",
    label: "Extrude",
    category: "Solid",
    summary: "",
    params: [
      { key: "profiles", label: "Regions or faces", kind: { type: "refs", select: "sketch_regions", min: 1, max: null }, default: { t: "refs", v: [] } },
      { key: "thin", label: "Thin", kind: { type: "choice", options: [["off", "Off"], ["one_side", "One side"]] }, default: { t: "choice", v: "off" } },
      { key: "thin_curves", label: "Open profile", kind: { type: "refs", select: "path", min: 0, max: null }, default: { t: "refs", v: [] }, visible_when: ["thin", ["one_side"]] },
    ],
  };
  const curves = { t: "refs" as const, v: ["sline:s:l1"] };
  it("needs no region once Thin has curves", () => {
    expect(validateDraft(extrude, { thin: { t: "choice", v: "one_side" }, thin_curves: curves }, evaluate)).toEqual({});
    expect(previewBlocker(extrude, { thin: { t: "choice", v: "one_side" }, thin_curves: curves }, evaluate)).toBeNull();
  });
  it("still needs a region with Thin off or without curves", () => {
    expect(validateDraft(extrude, { thin: { t: "choice", v: "off" }, thin_curves: curves }, evaluate).profiles).toBeTruthy();
    expect(validateDraft(extrude, { thin: { t: "choice", v: "one_side" } }, evaluate).profiles).toBeTruthy();
  });
});
