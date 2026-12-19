/**
 * The relationship tools on a wasm-backed host (gc-core applies the ops):
 * get_relationships (compact graph, focus, trace, versions from the host),
 * mark_scaffold and waive_relation_issue (one set_entry op each, refusals that
 * change nothing), and get_dependencies' document scope.
 */
import * as gc from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { createDocEngine, type DocHost } from "./docEngine";
import { createEngine, runTool, type ToolResult } from "./engine";
import { RELATIONS_COLLECTION, ROLE_ENTRY, waiverEntry, type RelOptions } from "./relations/graph";
import { docApply, loadWasm, wasmHost } from "./testing/wasmHost";
import type { Document, Feature, Op, Tab } from "./types";

const T = (v: string) => ({ t: "text" as const, v });
const E = (v: string) => ({ t: "expr" as const, v });
let order = 0;
const key = () => String(order++).padStart(4, "0");
const feature = (id: string, kind: string, params: Feature["params"] = {}, name = id): Feature => ({ id, name, order: key(), kind, params, suppressed: false });
const derived = (id: string, tab: string) => feature(id, "derived", { tab: T(tab) }, `Derived ${tab}`);
const studio = (id: string, name: string, features: Feature[], variables: Record<string, string> = {}, scaffold = false): Tab => ({
  id,
  name,
  order: key(),
  kind: { type: "part_studio", variables, features: Object.fromEntries(features.map((f) => [f.id, f])), collections: scaffold ? { [RELATIONS_COLLECTION]: { [ROLE_ENTRY]: { scaffold: true } } } : {} },
});
const tabOf = (id: string, name: string, type: "assembly" | "drawing" | "bom", collections: Record<string, Record<string, unknown>>): Tab => ({ id, name, order: key(), kind: { type, collections } });

/** A test bench: a Scaffold chain, a sideways and a skipped link, a pinned bearing from another document. */
function benchDoc(): Document {
  return {
    id: "D",
    name: "Test bench",
    units: "mm",
    variables: { wheel_d: "400 mm", hole_count: "8", half: "wheel_d / 2", width: "120 mm" },
    tabs: Object.fromEntries(
      [
        studio("top", "Top scaffold", [feature("e0", "extrude", { depth: E("half + hole_count * 1 mm") })], {}, true),
        studio("wheelS", "Wheel scaffold", [derived("d1", "top")]),
        studio("plate", "Wheel plate", [derived("d2", "wheelS"), feature("e1", "extrude", { depth: E("width / 10") })]),
        studio("hook", "Hook", [derived("d3", "wheelS"), derived("d4", "plate")], { hook_w: "12 mm" }),
        tabOf("asm", "Main assembly", "assembly", {
          instances: {
            i1: { id: "i1", name: "Plate", source: { document: "D", tab: "plate", part: "b1" } },
            i2: { id: "i2", name: "Hook", source: { document: "D", tab: "hook", part: "b1" } },
            i3: { id: "i3", name: "Bearing", source: { document: "B", tab: "bt", part: "b1", version: "v3", document_name: "Bearing 6204" } },
          },
        }),
        tabOf("dwg", "Assembly drawing", "drawing", { sheets: { s1: { name: "Sheet 1", views: [{ id: "v1", kind: { type: "base", source: { tab: "asm" } } }] } } }),
      ].map((t) => [t.id, t]),
    ),
  };
}

const OPTS: RelOptions = { versions: { B: [{ id: "v3", name: "V3", created_at: 3 }, { id: "v5", name: "V5", created_at: 5 }] } };

interface Host extends DocHost {
  working: Document;
  ops: Op[];
  labels: string[];
  ro: string | null;
}

function host(doc = benchDoc(), opts: RelOptions | null = OPTS): Host {
  let n = 0;
  const h: Host = {
    working: doc,
    ops: [],
    labels: [],
    ro: null,
    doc: () => h.working,
    async apply(op, change) {
      try {
        h.working = docApply(h.working, op);
      } catch (e) {
        return { ok: false, error: String(e) };
      }
      h.ops.push(op);
      h.labels.push(change.label);
      return { ok: true };
    },
    regenTab: async () => null,
    orderKeyBetween: (a, b) => gc.order_key_between(a ?? "", b ?? ""),
    newId: (p) => `${p}_${++n}`,
    readOnlyReason: () => h.ro,
    ...(opts ? { relationOptions: async () => opts } : {}),
  };
  return h;
}

function runner(h: Host) {
  const tools = createDocEngine(h).tools();
  return (name: string, args: unknown): Promise<ToolResult> => runTool(h, tools.find((t) => t.name === name)!, args);
}

const collection = (d: Document, tab: string) => ((d.tabs[tab].kind as { collections?: Record<string, Record<string, unknown>> }).collections ?? {})[RELATIONS_COLLECTION] ?? {};

beforeAll(() => loadWasm());

describe("get_relationships", () => {
  it("answers the whole graph compactly, with versions from the host and rule issues", async () => {
    const run = runner(host());
    const r = await run("get_relationships", {});
    expect(r.ok).toBe(true);
    expect(r.rules).toBe("on");
    const nodes = r.nodes as Record<string, unknown>[];
    expect(nodes.find((n) => n.id === "top")).toMatchObject({ kind: "part_studio", scaffold: true, reads: expect.arrayContaining(["half", "hole_count", "wheel_d"]) });
    expect(nodes.find((n) => n.id === "hook")).toMatchObject({ owns: ["hook_w"] });
    expect(nodes.find((n) => n.id === "vars")).toMatchObject({ owns: ["wheel_d", "hole_count", "half", "width"] });
    const edges = r.edges as Record<string, unknown>[];
    expect(edges.find((e) => e.from === "doc:B")).toMatchObject({ to: "asm", kind: "instance", version: "V3 (pinned)", status: "newer", holders: ["Bearing"] });
    expect(edges.find((e) => e.from === "vars" && e.to === "plate")).toMatchObject({ kind: "variable", version: "live", names: ["width"] });
    const issues = r.issues as { rule: string; edge?: string }[];
    expect(issues.map((i) => i.rule).sort()).toEqual(["newer", "sideways", "sideways", "sideways"]);
    expect(issues.filter((i) => i.rule === "sideways").map((i) => i.edge)).toContain("derived:plate->hook");
    expect(r.note).toBeUndefined();
    // Compact: no raw holders, ids or version objects.
    expect(JSON.stringify(r)).not.toContain("\"mode\"");
    expect(JSON.stringify(r).length).toBeLessThan(5000);
  });

  it("focuses on a tab, traces a variable and says when linked versions are unknown", async () => {
    const run = runner(host(benchDoc(), null));
    const r = await run("get_relationships", { tab: "Wheel plate", depth: 1, variable: "wheel_d" });
    expect(r.ok).toBe(true);
    expect(new Set((r.nodes as { id: string }[]).map((n) => n.id))).toEqual(new Set(["plate", "wheelS", "hook", "asm", "vars"]));
    expect(r.omitted).toMatchObject({ nodes: 3 });
    expect(r.trace).toMatchObject({ name: "wheel_d", owner: "document", direct: ["Top scaffold"] });
    expect((r.trace as { summary: string }).summary).toMatch(/^rebuilds 4 Components, 1 assembly, 1 drawing$/);
    expect(r.note).toMatch(/not known here/);
    // The bearing's pin is unknown without versions: ok, not newer.
    expect((await run("get_relationships", {})).issues).not.toContainEqual(expect.objectContaining({ rule: "newer" }));
    // A Component's own variable, and refusals with hints.
    const own = await run("get_relationships", { variable: "hook_w", variable_tab: "Hook" });
    expect(own.trace).toMatchObject({ name: "hook_w", tab: "Hook", rebuilds: ["Main assembly", "Assembly drawing"] });
    expect((await run("get_relationships", { variable: "wheel_dd" })).error).toMatch(/did you mean "wheel_d"/);
    expect((await run("get_relationships", { tab: "Hoook" })).error).toMatch(/did you mean "Hook"/);
    expect((await run("get_relationships", { include_parts: "yes" })).ok).toBe(false);
  });
});

describe("mark_scaffold", () => {
  it("marks and unmarks with one set_entry op each, and reports the rules", async () => {
    const h = host();
    const run = runner(h);
    const r = await run("mark_scaffold", { tab: "Wheel scaffold", scaffold: true });
    expect(r).toMatchObject({ ok: true, summary: "Marked Wheel scaffold as a Scaffold", rules: "on" });
    expect(h.ops).toEqual([{ op: "set_entry", tab: "wheelS", collection: RELATIONS_COLLECTION, id: ROLE_ENTRY, value: { scaffold: true } }]);
    // Wheel scaffold is a Scaffold now: only the link between the two parts is still sideways.
    expect((r.issues as { rule: string }[]).map((i) => i.rule).sort()).toEqual(["newer", "sideways"]);
    expect(await run("mark_scaffold", { tab: "wheelS", scaffold: true })).toMatchObject({ ok: true, unchanged: true });
    expect(h.ops).toHaveLength(1);
    for (const id of ["wheelS", "top"]) expect((await run("mark_scaffold", { tab: id, scaffold: false })).ok).toBe(true);
    expect(collection(h.working, "top")[ROLE_ENTRY]).toBeUndefined();
    expect(h.labels.at(-1)).toBe("Top scaffold is no longer a Scaffold");
    expect((await run("get_relationships", {})).rules).toMatch(/^off/);
  });

  it("refuses what is not a Component, and on a read-only document", async () => {
    const h = host();
    const run = runner(h);
    expect((await run("mark_scaffold", { tab: "Main assembly", scaffold: true })).error).toMatch(/not a Component/);
    h.ro = "You have viewer access.";
    expect((await run("mark_scaffold", { tab: "Hook", scaffold: true })).error).toMatch(/viewer access/);
    expect(h.ops).toEqual([]);
  });
});

describe("waive_relation_issue", () => {
  it("waives on the consuming tab, then removes the waiver with an empty reason", async () => {
    const h = host();
    const run = runner(h);
    const r = await run("waive_relation_issue", { edge: "derived:plate->hook", reason: "The hook hangs on the plate edge" });
    expect(r).toMatchObject({ ok: true, rule: "sideways", summary: "Waived Sideways link: Wheel plate → Hook" });
    expect(h.ops).toHaveLength(1);
    expect(h.ops[0]).toMatchObject({ op: "set_entry", tab: "hook", collection: RELATIONS_COLLECTION, id: waiverEntry("derived:plate->hook"), value: { reason: "The hook hangs on the plate edge" } });
    const after = await run("get_relationships", {});
    expect((after.issues as { edge?: string; waived?: string }[]).find((i) => i.edge === "derived:plate->hook")?.waived).toBe("The hook hangs on the plate edge");
    expect(await run("waive_relation_issue", { edge: "derived:plate->hook", reason: "The hook hangs on the plate edge" })).toMatchObject({ unchanged: true });
    // By issue id, and removal.
    expect(await run("waive_relation_issue", { edge: "sideways:derived:plate->hook", reason: null })).toMatchObject({ ok: true, summary: "Removed the waiver on Sideways link: Wheel plate → Hook" });
    expect(collection(h.working, "hook")[waiverEntry("derived:plate->hook")]).toBeUndefined();
    expect(await run("waive_relation_issue", { edge: "derived:plate->hook", reason: "" })).toMatchObject({ ok: true, unchanged: true });
    expect(h.ops).toHaveLength(2);
  });

  it("refuses unknown edges with the edges that have issues, and broken links", async () => {
    const doc = benchDoc();
    (doc.tabs.hook.kind as { features: Record<string, Feature> }).features.dx = derived("dx", "gone");
    const h = host(doc);
    const run = runner(h);
    const r = await run("waive_relation_issue", { edge: "derived:top->wheelS", reason: "fine" });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/Edges with issues: .*derived:plate->hook/);
    expect(r.error).not.toMatch(/missing:gone/);
    expect((await run("waive_relation_issue", { edge: "derived:missing:gone->hook", reason: "later" })).error).toMatch(/cannot be waived/);
    expect((await run("waive_relation_issue", { edge: "derived:plate->hook" })).ok).toBe(false);
    expect(h.ops).toEqual([]);
  });
});

describe("get_dependencies scope document", () => {
  const engineRun = (doc: Document, tab = "plate") => {
    const h = wasmHost(doc);
    h.tabId = () => tab;
    const engine = createEngine(h);
    return (args: Record<string, unknown>) => engine.run("get_dependencies", args);
  };

  it("answers for a tab across links, a variable's trace, and a summary", async () => {
    const run = engineRun(benchDoc());
    const r = await run({ scope: "document", target: "Wheel plate" });
    expect(r).toMatchObject({ ok: true, scope: "document", tab: { id: "plate", kind: "part_studio" }, variables: { reads: ["width"] } });
    expect((r.upstream as { id: string; kind: string }[]).map((u) => `${u.kind}:${u.id}`).sort()).toEqual(["derived:wheelS", "variable:vars"]);
    expect(r.upstream_all).toEqual(expect.arrayContaining(["Top scaffold", "Document variables"]));
    expect((r.downstream as { id: string; kind: string; via?: unknown }[]).map((d) => `${d.kind}:${d.id}`).sort()).toEqual(["derived:hook", "instance:asm"]);
    expect(r.downstream_all).toContain("Assembly drawing");
    expect((r.issues as { rule: string }[]).map((i) => i.rule)).toContain("sideways");
    const asm = await run({ scope: "document", target: "asm" });
    expect((asm.upstream as { id: string; version: string }[]).find((u) => u.id === "doc:B")?.version).toBe("v3 (pinned)");
    const v = await run({ scope: "document", target: "#width" });
    expect(v).toMatchObject({ ok: true, kind: "variable", trace: { name: "width", direct: ["Wheel plate"] } });
    const s = await run({ scope: "document", target: "summary" });
    expect(s).toMatchObject({ ok: true, rules: "on" });
    expect(s.ends).toEqual(expect.arrayContaining(["Assembly drawing (dwg)"]));
    expect((await run({ scope: "document", target: "Nothing here" })).ok).toBe(false);
  });

  it("keeps the Component scope as the default", async () => {
    const run = engineRun(benchDoc());
    const r = await run({ target: "#width" });
    expect(r).toMatchObject({ ok: true, kind: "variable", variable: "width" });
    expect(r.scope).toBeUndefined();
  });
});
