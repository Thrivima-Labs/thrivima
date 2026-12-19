import { describe, expect, it } from "vitest";
import type { Document, Feature, Tab } from "../types";
import { buildRelations, downstream, pathsBetween, RELATIONS_COLLECTION, ROLE_ENTRY, upstream, waiverEntry } from "./graph";
import { relationIssues, rulesActive } from "./rules";
import { variableTrace } from "./trace";
import { componentVariables, exprIdentifiers, variableUses } from "./vars";

const T = (v: string) => ({ t: "text" as const, v });
const E = (v: string) => ({ t: "expr" as const, v });

let order = 0;
const feature = (id: string, kind: string, params: Feature["params"] = {}, name = id): Feature => ({ id, name, order: String(order++).padStart(4, "0"), kind, params, suppressed: false });
const studio = (id: string, name: string, features: Feature[], variables: Record<string, string> = {}, scaffold = false, extra: Record<string, Record<string, unknown>> = {}): Tab => ({
  id,
  name,
  order: String(order++).padStart(4, "0"),
  kind: { type: "part_studio", variables, features: Object.fromEntries(features.map((f) => [f.id, f])), collections: { ...(scaffold ? { [RELATIONS_COLLECTION]: { [ROLE_ENTRY]: { scaffold: true } } } : {}), ...extra } },
});
const derived = (id: string, tab: string, more: Record<string, string> = {}) => feature(id, "derived", { tab: T(tab), ...Object.fromEntries(Object.entries(more).map(([k, v]) => [k, T(v)])) }, `Derived ${tab}`);
const tabOf = (id: string, name: string, type: "assembly" | "drawing" | "bom", collections: Record<string, Record<string, unknown>>): Tab => ({ id, name, order: String(order++).padStart(4, "0"), kind: { type, collections } });

function scaffoldDoc(): Document {
  return {
    id: "D",
    name: "Test bench",
    variables: { wheel_d: "400 mm", hole_count: "8", half: "wheel_d / 2", width: "120 mm" },
    tabs: Object.fromEntries(
      [
        studio("top", "Top scaffold", [feature("s1", "sketch", { geometry: { t: "json", v: { dims: [{ expr: "half" }, { expr: "hole_count" }] } } })], {}, true),
        studio("wheelS", "Wheel scaffold", [derived("d1", "top")], {}, true),
        studio("plate", "Wheel plate", [derived("d2", "wheelS"), feature("e1", "extrude", { depth: E("width / 10") })]),
        studio("hook", "Hook", [derived("d3", "wheelS"), derived("d4", "plate")]),
        studio("steel", "Frame steel", [derived("d5", "top"), derived("d6", "wheelS")], { width: "100 mm" }),
        tabOf("asm", "Main assembly", "assembly", {
          instances: {
            i1: { name: "Plate", source: { document: "D", tab: "plate", part: "b1" } },
            i2: { name: "Hook", source: { document: "D", tab: "hook", part: "b1" } },
            i3: { name: "Bearing", source: { document: "B", tab: "bt", part: "b1", version: "v3", document_name: "Bearing 6204" } },
            i4: { name: "Bearing 2", source: { document: "B", tab: "bt", part: "b1", version: "v3", document_name: "Bearing 6204" } },
          },
        }),
        tabOf("dwg", "Assembly drawing", "drawing", { sheets: { s1: { name: "Sheet 1", views: [{ id: "v1", kind: { type: "base", source: { tab: "asm" } } }] } } }),
        tabOf("bom", "BOM", "bom", { settings: { main: { assembly: "asm" } } }),
      ].map((t) => [t.id, t]),
    ),
  };
}

const versions = { B: [{ id: "v3", name: "V3", created_at: 3 }, { id: "v5", name: "V5", created_at: 5 }] };

describe("relationship graph", () => {
  it("names identifiers like the Variables panel", () => {
    expect(exprIdentifiers("wheel_d / 2 + 10 mm")).toEqual(["wheel_d"]);
    expect(exprIdentifiers("1e5 * hole_count")).toEqual(["hole_count"]);
  });

  it("collects every link, with versions and holders", () => {
    const g = buildRelations(scaffoldDoc(), { versions });
    const kinds = (from: string, to: string) => g.edges.filter((e) => e.from === from && e.to === to).map((e) => e.kind);
    expect(kinds("vars", "top")).toEqual(["variable"]);
    expect(kinds("top", "wheelS")).toEqual(["derived"]);
    expect(kinds("plate", "asm")).toEqual(["instance"]);
    expect(kinds("asm", "dwg")).toEqual(["drawing"]);
    expect(kinds("asm", "bom")).toEqual(["bom"]);
    const bearing = g.edges.find((e) => e.from === "doc:B")!;
    expect(bearing.version).toMatchObject({ mode: "pinned", version: "v3", versionName: "V3" });
    expect(bearing.status).toBe("newer");
    expect(bearing.latest).toEqual({ id: "v5", name: "V5" });
    expect(bearing.holders.map((h) => h.id)).toEqual(["i3", "i4"]);
    expect(g.nodes.find((n) => n.id === "doc:B")?.name).toBe("Bearing 6204");
  });

  it("follows document variables through others and marks shadows", () => {
    const doc = scaffoldDoc();
    const top = componentVariables(doc, doc.tabs.top.kind as never);
    expect(top.reads.map((r) => r.name).sort()).toEqual(["half", "hole_count", "wheel_d"]);
    const steel = componentVariables(doc, doc.tabs.steel.kind as never);
    expect(steel.shadows).toEqual(["width"]);
    expect(variableUses(doc, "width").map((u) => `${u.tab}:${u.label}`)).toEqual(["plate:e1"]);
  });

  it("traces a variable to everything it rebuilds", () => {
    const doc = scaffoldDoc();
    const g = buildRelations(doc);
    const t = variableTrace(doc, g, "wheel_d");
    expect(t.direct).toEqual(["top"]);
    expect(new Set(t.reach)).toEqual(new Set(["top", "wheelS", "plate", "hook", "steel", "asm", "dwg", "bom"]));
    expect(t.summary).toBe("rebuilds 5 Components, 1 assembly, 1 drawing, 1 bill of materials");
    const w = variableTrace(doc, g, "width");
    expect(w.direct).toEqual(["plate"]);
    expect(variableTrace(doc, g, "width", "steel").summary).toContain("1 Component");
  });

  it("walks up, down and between", () => {
    const g = buildRelations(scaffoldDoc());
    expect(upstream(g, ["hook"])).toEqual(new Set(["wheelS", "plate", "top", "vars"]));
    expect(downstream(g, ["steel"]).size).toBe(0);
    expect(pathsBetween(g, "top", "hook").length).toBe(2);
  });

  it("checks the top-down rules only once a Scaffold exists, and honours waivers", () => {
    const doc = scaffoldDoc();
    const g = buildRelations(doc, { versions });
    expect(rulesActive(g)).toBe(true);
    const issues = relationIssues(doc, g);
    const rules = issues.map((i) => i.rule).sort();
    expect(rules).toEqual(["newer", "shadow", "sideways", "skip"]);
    expect(issues.find((i) => i.rule === "sideways")?.message).toMatch(/Hook derives from Wheel plate/);
    expect(issues.find((i) => i.rule === "skip")?.message).toMatch(/Frame steel reads Top scaffold directly, skipping Wheel scaffold/);
    // Upward: a Scaffold reading a part.
    const up = scaffoldDoc();
    (up.tabs.wheelS.kind as { features: Record<string, Feature> }).features.d9 = derived("d9", "plate");
    expect(relationIssues(up, buildRelations(up)).some((i) => i.rule === "upward")).toBe(true);
    // A waiver on the consuming tab.
    const side = g.edges.find((e) => e.from === "plate" && e.to === "hook")!;
    const waived = scaffoldDoc();
    (waived.tabs.hook.kind as { collections: Record<string, Record<string, unknown>> }).collections[RELATIONS_COLLECTION] = { [waiverEntry(side.id)]: { reason: "hook hangs on the plate edge" } };
    expect(relationIssues(waived, buildRelations(waived)).find((i) => i.rule === "sideways")?.waived?.reason).toBe("hook hangs on the plate edge");
    // No Scaffold: no rule warnings.
    const plain = scaffoldDoc();
    for (const id of ["top", "wheelS"]) (plain.tabs[id].kind as { collections: Record<string, unknown> }).collections = {};
    const pg = buildRelations(plain);
    expect(rulesActive(pg)).toBe(false);
    expect(relationIssues(plain, pg).filter((i) => ["sideways", "skip", "upward"].includes(i.rule))).toEqual([]);
    expect(pg.nodes.find((n) => n.id === "wheelS")?.scaffoldSuggested).toBe(true);
    expect(pg.nodes.find((n) => n.id === "plate")?.scaffoldSuggested).toBeFalsy();
    expect(pg.nodes.find((n) => n.id === "top")?.scaffoldSuggested).toBe(true);
  });

  it("marks broken sources, stale contexts and documents that use this one", () => {
    const doc = scaffoldDoc();
    (doc.tabs.hook.kind as { features: Record<string, Feature> }).features.dx = derived("dx", "gone");
    (doc.tabs.plate.kind as { collections: Record<string, Record<string, unknown>> }).collections.contexts = { c1: { name: "Main assembly", assembly: "asm", captured: "2026-12-01T00:00:00Z" } };
    const g = buildRelations(doc, {
      contextState: () => "stale",
      usedBy: [{ document: "X", name: "Bench v2", source_tab: "plate", consumer_tab: "a", kind: "instance", version: "" }],
      usedByHidden: 1,
    });
    expect(g.edges.find((e) => e.from === "missing:gone")?.status).toBe("broken");
    expect(g.edges.find((e) => e.kind === "context")).toMatchObject({ from: "asm", to: "plate", status: "stale" });
    expect(g.edges.find((e) => e.to === "used:X")).toMatchObject({ from: "plate", kind: "uses_this" });
    expect(g.nodes.find((n) => n.id === "used:hidden")?.name).toBe("1 document you cannot open");
    const issues = relationIssues(doc, g).map((i) => i.rule);
    expect(issues).toContain("broken");
    expect(issues).toContain("stale");
    expect(issues).toContain("context");
  });

  it("treats cross-document instances without a version key as external, and records holder source metadata and partRefs", () => {
    const doc: Document = {
      id: "D1",
      name: "Holder test",
      tabs: Object.fromEntries(
        [
          studio("ps1", "Base", [derived("d1", "ps2")], {}, false, { parts: { p_named: { name: "Named plate" } } }),
          studio("ps2", "Master", []),
          tabOf("asm", "Asm", "assembly", {
            instances: {
              i_local: { name: "Named plate inst", source: { document: "D1", tab: "ps1", part: "p_named" } },
              i_extra: { name: "Fallback bracket", source: { document: "D1", tab: "ps1", part: "p_extra" } },
              i_other: { name: "Legacy linked", source: { document: "OTHER", tab: "ext_tab", part: "b9" } },
            },
          }),
          tabOf("dwg", "Dwg", "drawing", { sheets: { s1: { views: [{ id: "v1", kind: { source: { tab: "asm" } } }] } } }),
          tabOf("cam", "Cam", "cam", { setups: { st1: { source: { tab: "ps1" } } } }),
        ].map((t) => [t.id, t]),
      ),
    };
    const g = buildRelations(doc);
    const other = g.edges.find((e) => e.from === "doc:OTHER");
    expect(other).toBeDefined();
    expect(other?.version.mode).toBe("workspace");
    expect(other?.holders[0]).toMatchObject({ sourceTab: "ext_tab", sourcePart: "b9" });
    expect(g.nodes.some((n) => n.id.startsWith("missing:"))).toBe(false);
    expect(g.edges.find((e) => e.kind === "derived")?.holders[0].sourceTab).toBe("ps2");
    expect(g.edges.find((e) => e.kind === "drawing")?.holders[0].sourceTab).toBe("asm");
    expect(g.edges.find((e) => e.kind === "cam")?.holders[0].sourceTab).toBe("ps1");
    expect(g.edges.find((e) => e.from === "ps1" && e.to === "asm")?.holders.map((h) => h.sourcePart)).toEqual(["p_named", "p_extra"]);
    expect(g.nodes.find((n) => n.id === "ps1")?.partRefs).toEqual([
      { id: "p_named", name: "Named plate" },
      { id: "p_extra", name: "Fallback bracket" },
    ]);
  });

  it("checks the wheel-and-frame scaffold lesson document has zero rule warnings, and flags a sideways Derived link", () => {
    const wheelAndFrame = (): Document => ({
      id: "WF",
      name: "Wheel and Frame",
      variables: { wheel_d: "100 mm", frame_w: "140 mm", plate_t: "6 mm" },
      tabs: Object.fromEntries(
        [
          studio("scaffold", "Component 1", [feature("s1", "extrude", { depth: E("plate_t") })], {}, true),
          studio("wheel", "Wheel", [derived("d1", "scaffold"), feature("e1", "extrude", { depth: E("plate_t") }), feature("r1", "remove_parts", {})]),
          studio("frame", "Frame", [derived("d2", "scaffold"), feature("e2", "extrude", { depth: E("plate_t") }), feature("r2", "remove_parts", {})]),
          tabOf("asm", "Wheel & Frame", "assembly", {
            instances: {
              i1: { name: "Wheel", source: { document: "WF", tab: "wheel", part: "e1" } },
              i2: { name: "Frame", source: { document: "WF", tab: "frame", part: "e2" } },
            },
          }),
        ].map((t) => [t.id, t]),
      ),
    });

    const cleanDoc = wheelAndFrame();
    const cleanGraph = buildRelations(cleanDoc);
    expect(rulesActive(cleanGraph)).toBe(true);
    const ruleWarnings = relationIssues(cleanDoc, cleanGraph).filter((i) => ["upward", "sideways", "skip"].includes(i.rule));
    expect(ruleWarnings).toEqual([]);

    const sidewaysDoc = wheelAndFrame();
    (sidewaysDoc.tabs.frame.kind as { features: Record<string, Feature> }).features.d_side = derived("d_side", "wheel");
    const sidewaysIssues = relationIssues(sidewaysDoc, buildRelations(sidewaysDoc));
    expect(sidewaysIssues.some((i) => i.rule === "sideways")).toBe(true);
  });
});
