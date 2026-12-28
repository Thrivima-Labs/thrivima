import * as gc from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { coerceParams, featureSchema, featureToolName, findKind, NOT_GENERATED, offeredParams, paramForModel, paramSchema, RULE_STAMPS } from "./catalog";
import { validate } from "./schema";
import { loadWasm } from "./testing/wasmHost";
import type { FeatureDef } from "./types";

let defs: FeatureDef[];
const evaluate = (e: string, v: Record<string, string>) => JSON.parse(gc.expr_evaluate(e, JSON.stringify(v)));
const def = (k: string) => defs.find((d) => d.kind === k)!;

beforeAll(() => {
  loadWasm();
  defs = JSON.parse(gc.feature_catalog());
});

describe("catalog → tools", () => {
  it("generates a tool schema for every kind, patterns and mirror included", () => {
    const generated = defs.filter((d) => !NOT_GENERATED.has(d.kind));
    expect(generated.length).toBeGreaterThan(20);
    for (const d of generated) {
      const s = featureSchema(d);
      expect(s.type).toBe("object");
      expect(s.additionalProperties).toBe(false);
      for (const p of offeredParams(d)) expect(s.properties![p.key], `${d.kind}.${p.key}`).toBeDefined();
      for (const k of RULE_STAMPS) expect(s.properties![k], `${d.kind}.${k} is never offered`).toBeUndefined();
      // The schema must accept the kind's own defaults (with required refs filled).
      const sample: Record<string, unknown> = {};
      for (const p of d.params) if (p.kind.type === "refs" && p.kind.min > 0) sample[p.key] = Array(p.kind.min).fill("feature:x");
      expect(validate(s, sample), d.kind).toEqual([]);
    }
    expect(generated.map((d) => featureToolName(d.kind))).toEqual(
      expect.arrayContaining([
        "add_extrude",
        "add_linear_pattern",
        "add_circular_pattern",
        "add_mirror",
        "add_hole",
        "add_fillet",
        "add_height_field_slab",
        "add_full_round",
        "add_face_fillet",
      ]),
    );
  });

  it("describes units, allowed values and references", () => {
    const extrude = def("extrude");
    const depth = paramSchema(extrude.params.find((p) => p.key === "depth")!, extrude);
    expect(depth).toMatchObject({ type: ["number", "string"], unit: "mm", format: "expression" });
    expect(depth.description).toMatch(/Only used when end is "blind" or "symmetric"/);
    const end = paramSchema(extrude.params.find((p) => p.key === "end")!, extrude);
    expect(end.enum).toEqual(expect.arrayContaining(["blind", "through_all"]));
    const profiles = paramSchema(extrude.params.find((p) => p.key === "profiles")!, extrude);
    // Regions may be empty when open curves make a thin wall, so the schema leaves the count to coerceParams.
    expect(profiles).toMatchObject({ type: "array" });
    expect(profiles.minItems).toBeUndefined();
    expect(profiles.description).toMatch(/region:<sketch id>:<region id>/);
    expect(profiles.description).toMatch(/thin_curves/);
    const pattern = def("linear_pattern");
    expect(featureSchema(pattern).required).toEqual(expect.arrayContaining(["targets", "direction"]));
  });

  it("takes a thin wall from open curves alone, as the dialog does, and still wants something to build from", () => {
    for (const kind of ["extrude", "revolve"]) {
      const extra = kind === "revolve" ? { axis: "axis:x" } : {};
      const open = coerceParams(def(kind), { profiles: [], thin: "one_side", thickness: 2, thin_curves: ["sline:s1:l1"], ...extra }, { variables: {}, evaluate });
      expect(open.issues, kind).toEqual([]);
      expect(open.params.profiles, kind).toEqual({ t: "refs", v: [] });
      const nothing = coerceParams(def(kind), { profiles: [], thin: "one_side", thickness: 2, ...extra }, { variables: {}, evaluate });
      expect(nothing.issues.map((i) => i.path), kind).toContain("profiles");
      expect(nothing.issues.find((i) => i.path === "profiles")?.message, kind).toMatch(/thin_curves/);
      // Open curves only count with thin on: a full-profile extrude can't use them.
      const off = coerceParams(def(kind), { profiles: [], thin_curves: ["sline:s1:l1"], ...extra }, { variables: {}, evaluate });
      expect(off.issues.map((i) => i.path), kind).toContain("profiles");
    }
  });

  it("coerces numbers with units, labels to ids, and loose refs", () => {
    const c = coerceParams(def("extrude"), { profiles: "region:s1:a", depth: 12.5, end: "Through all", operation: "Remove", draft: 2 }, { variables: {}, evaluate });
    expect(c.issues).toEqual([]);
    expect(c.params.depth).toEqual({ t: "expr", v: "12.5 mm" });
    expect(c.params.draft).toEqual({ t: "expr", v: "2 deg" });
    expect(c.params.end).toEqual({ t: "choice", v: "through_all" });
    expect(c.params.operation).toEqual({ t: "choice", v: "remove" });
    expect(c.params.profiles).toEqual({ t: "refs", v: ["region:s1:a"] });
    expect(c.notes).toEqual(["depth is ignored unless end is blind or symmetric."]);
    const lp = coerceParams(def("linear_pattern"), { targets: ["e1"], direction: "+X", count: 3 }, { variables: {}, evaluate });
    expect(lp.issues).toEqual([]);
    expect(lp.params.targets).toEqual({ t: "refs", v: ["feature:e1"] });
    expect(lp.params.direction).toEqual({ t: "refs", v: ["axis:x"] });
    expect(lp.params.count).toEqual({ t: "expr", v: "3" });
  });

  it("rejects bad expressions, wrong dimensions and wrong reference kinds", () => {
    const c = coerceParams(def("extrude"), { profiles: ["edge:a|b"], depth: "#width * 2", draft: "5 mm" }, { variables: { height: "10 mm" }, evaluate });
    const byPath = Object.fromEntries(c.issues.map((i) => [i.path, i.message]));
    expect(byPath.depth).toMatch(/variable "width", which does not exist \(variables: height\)/);
    expect(byPath.draft).toMatch(/is a length; expected an angle/);
    expect(byPath["profiles[0]"]).toMatch(/not accepted here/);
  });

  it("accepts #variables and keeps the expression", () => {
    const c = coerceParams(def("extrude"), { profiles: ["region:s1:a"], depth: "#width / 2" }, { variables: { width: "40 mm" }, evaluate });
    expect(c.issues).toEqual([]);
    expect(c.params.depth).toEqual({ t: "expr", v: "width / 2" });
  });

  it("checks references against the model through the host", () => {
    const c = coerceParams(def("fillet"), { edges: ["edge:x|y"], radius: 1 }, { variables: {}, evaluate, checkRef: (r) => (r === "edge:x|y" ? "edge:x|y does not exist" : null) });
    expect(c.issues).toEqual([{ path: "edges[0]", message: "edge:x|y does not exist" }]);
  });

  it("fills empty reference fields from the selection, else says what is needed", () => {
    const sel = coerceParams(def("fillet"), { radius: 1 }, { variables: {}, evaluate, selection: ["edge:a|b", "body:x"] });
    expect(sel.params.edges).toEqual({ t: "refs", v: ["edge:a|b"] });
    const none = coerceParams(def("fillet"), { radius: 1 }, { variables: {}, evaluate });
    expect(none.issues[0].path).toBe("edges");
  });

  it("stamps a new extrude with flip_rule 2 and never lets a caller set it", () => {
    // gc-features reads an extrude without the stamp with the old rule, where Remove's flip meant along the normal.
    const c = coerceParams(def("extrude"), { profiles: ["region:s1:a"], operation: "remove", flip: true }, { variables: {}, evaluate });
    expect(c.issues).toEqual([]);
    expect(c.params.flip_rule).toEqual({ t: "json", v: 2 });
    expect(paramForModel(c.params.flip_rule)).toBe(2);
    const given = coerceParams(def("extrude"), { profiles: ["region:s1:a"], flip_rule: 1 }, { variables: {}, evaluate });
    expect(given.issues.map((i) => i.path)).toContain("flip_rule");
    // An edit leaves an old extrude's rule alone.
    expect(coerceParams(def("extrude"), { flip: true }, { variables: {}, evaluate }, { partial: true }).params).toEqual({ flip: { t: "bool", v: true } });
  });

  it("stamps draft_rule on extrudes and plane_rule on planes the same way", () => {
    // Saved features without them keep the old draft taper and the old offset-then-turn plane.
    for (const [kind, key] of [["extrude", "draft_rule"], ["plane", "plane_rule"]] as const) {
      expect(RULE_STAMPS.has(key)).toBe(true);
      if (!def(kind).params.some((p) => p.key === key)) continue; // WASM built before the stamp
      expect(offeredParams(def(kind)).some((p) => p.key === key)).toBe(false);
      const c = coerceParams(def(kind), kind === "extrude" ? { profiles: ["region:s1:a"] } : {}, { variables: {}, evaluate });
      expect(c.params[key]).toEqual({ t: "json", v: 2 });
    }
  });

  it("edits only what is given", () => {
    const c = coerceParams(def("extrude"), { depth: 20 }, { variables: {}, evaluate }, { partial: true });
    expect(c.params).toEqual({ depth: { t: "expr", v: "20 mm" } });
  });

  it("finds kinds by label and suggests near misses", () => {
    expect(findKind(defs, "Linear pattern").def?.kind).toBe("linear_pattern");
    expect(findKind(defs, "extrusion").error).toMatch(/did you mean "extrude"/);
  });
});
