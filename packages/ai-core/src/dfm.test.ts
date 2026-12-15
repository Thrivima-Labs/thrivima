/**
 * R7-I: the manufacturability tools headless through the document engine.
 * gc-core (wasm) applies the ops; the server is a stand-in that answers
 * like gc-features regen/dfm.rs from the document it is asked about (with
 * the preview ops on top), so these tests are about the tools' rules:
 * planning, merging, previewing, rolling back, one batch op per fix set,
 * waivers and the profile. The checks' numbers are proven in gc-features
 * (tests/dfm.rs) and live in the MCP e2e.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { createDocEngine, type DocHost } from "./docEngine";
import { runTool, type ToolResult } from "./engine";
import { dfmCsv, dfmGateMode, dfmProfileOf, dfmWaiversOf, madeByOf, planDfmFixes, type DfmIssue } from "./dfm";
import { docApply, loadWasm } from "./testing/wasmHost";
import type { Document, Op, PartStudio } from "./types";

function testDoc(): Document {
  return {
    id: "d1", name: "Box", units: "mm",
    tabs: {
      ps: {
        id: "ps", name: "Box", order: "a",
        kind: {
          type: "part_studio", variables: {},
          features: {
            sk: { id: "sk", name: "Sketch 1", order: "A", kind: "sketch", suppressed: false, params: { plane: { t: "refs", v: ["plane:top"] }, geometry: { t: "json", v: { points: [{ id: "k0", x: 50, y: 20 }], entities: [{ type: "circle", id: "c0", center: "k0", r: 2 }], constraints: [] } } } },
            ex: { id: "ex", name: "Extrude 1", order: "B", kind: "extrude", suppressed: false, params: { draft: { t: "expr", v: "0 deg" }, profiles: { t: "refs", v: ["region:sk:l1-c0"] } } },
          },
        },
      },
    },
  };
}

const base = (o: Partial<DfmIssue>): DfmIssue => ({
  id: "dfm-x", check: "im.draft", check_label: "Draft", process: "injection_molding", part: "b1", part_name: "Box", severity: "error", title: "t", message: "m",
  measured: 0, limit: 0.5, unit: "deg", bound: "min", faces: [], edges: [], at: null, features: [], rule: "draft_min_deg", rule_label: "Minimum draft",
  rule_pack: "injection_molding@1", material: "ABS", guideline: "g", source: { id: "protolabs_im", publisher: "Protolabs", title: "Design Guidelines", url: "https://protolabs.com" },
  fix: null, waived: false, ...o,
});

/** What the server finds on a document: the stand-in rules. */
function findIssues(doc: Document, opts: { negativeDraft: boolean; undercutOnPositive?: boolean }): DfmIssue[] {
  const ps = doc.tabs.ps.kind as PartStudio;
  const fs = Object.values(ps.features);
  const out: DfmIssue[] = [];
  const draft = String((ps.features.ex.params.draft as { v: string }).v);
  const want = opts.negativeDraft ? "-2 deg" : "2 deg";
  const drafted = draft === want || (!!opts.undercutOnPositive && draft === "-2 deg");
  if (!drafted)
    out.push(base({ id: "dfm-draft1", faces: ["face:ex.side.l1"], fix: { kind: "set_param", feature: "ex", key: "draft", value: "2 deg", alternatives: [{ value: "-2 deg" }], label: "Draft 2° on Extrude 1", merge: "param:ex:draft" } }));
  if (!drafted)
    out.push(base({ id: "dfm-draft2", faces: ["face:ex.side.l2"], fix: { kind: "set_param", feature: "ex", key: "draft", value: "2 deg", alternatives: [{ value: "-2 deg" }], label: "Draft 2° on Extrude 1", merge: "param:ex:draft" } }));
  const filleted = fs.filter((f) => f.kind === "fillet").flatMap((f) => (f.params.edges as { v: string[] }).v);
  for (const [id, e] of [["dfm-c1", "edge:a|b"], ["dfm-c2", "edge:b|c"]] as const)
    if (!filleted.includes(e))
      out.push(base({ id, check: "cnc.corner", process: "cnc_milling", title: "Sharp inside corner", measured: 0, limit: 3, unit: "mm", edges: [e], fix: { kind: "add_feature", feature_kind: "fillet", params: { edges: [e], radius: "3.2 mm" }, label: "Fillet R3.2", merge: "fillet:3.2" } }));
  if (!fs.some((f) => f.kind === "offset_face"))
    out.push(base({ id: "dfm-w1", check: "im.wall", title: "Wall 0.6 < 1.143", measured: 0.6, limit: 1.143, unit: "mm", faces: ["face:ex.side.l3"], fix: { kind: "add_feature", feature_kind: "offset_face", direct: true, params: { faces: ["face:ex.side.l3"], distance: "0.6 mm" }, label: "Thicken wall" } }));
  const k = ((ps.features.sk.params.geometry as { v: { points: { x: number }[] } }).v.points[0].x);
  if (k > 46.95) out.push(base({ id: "dfm-h1", check: "sm.hole_bend", process: "sheet_metal", title: "Hole 4 mm from bend", measured: 4, limit: 7, unit: "mm", faces: ["face:ex.side.c0"], fix: { kind: "move_hole", faces: ["face:ex.side.c0"], direction: [-1, 0, 0], distance: 3.1, label: "Move hole 3.1 mm" } }));
  if (opts.undercutOnPositive && draft === "2 deg") out.push(base({ id: "dfm-u1", check: "im.undercut", severity: "warning", title: "Undercut 655 mm²", faces: ["face:sh.offset.ex.side.l1"], fix: { kind: "advice", text: "Side action." } }));
  out.push(base({ id: "dfm-o1", check: "fdm.overhang", process: "fdm", severity: "warning", title: "Overhang 90°", fix: { kind: "advice", text: "Turn the part." } }));
  const waived = new Set(Object.keys((ps.collections?.dfm ?? {}) as object).filter((x) => x.startsWith("waiver:")).map((x) => x.slice(7)));
  return out.map((i) => (waived.has(i.id) ? { ...i, waived: true, waiver: { issue: i.id, reason: "ok", author: "a", at: "" } } : i));
}

interface Host extends DocHost {
  working: Document;
  ops: Op[];
  asked: Record<string, unknown>[];
  negativeDraft: boolean;
  undercutOnPositive?: boolean;
}

function host(): Host {
  let n = 0;
  const h: Host = {
    working: testDoc(),
    ops: [],
    asked: [],
    negativeDraft: false,
    doc: () => h.working,
    async apply(op) {
      h.working = docApply(h.working, op);
      h.ops.push(op);
      return { ok: true };
    },
    regenTab: async () => null,
    orderKeyBetween: (a) => `${a ?? "A"}V`,
    newId: (p) => `${p}${++n}`,
    author: () => "Ada",
    async dfm(req) {
      h.asked.push(req);
      if (req.action === "catalog")
        return { processes: [{ id: "injection_molding" }, { id: "fdm" }], checks: [{ id: "im.draft", process: "injection_molding" }, { id: "fdm.overhang", process: "fdm" }], packs: [{ process: "injection_molding", version: 1 }, { process: "fdm", version: 1 }] };
      let doc = h.working;
      for (const op of (req.preview as Op[] | undefined) ?? []) doc = docApply(doc, op);
      const issues = findIssues(doc, { negativeDraft: h.negativeDraft, undercutOnPositive: h.undercutOnPositive });
      const fs = Object.values((doc.tabs.ps.kind as PartStudio).features);
      const open = issues.filter((i) => !i.waived);
      return {
        ok: true, tab: "ps", tier: "all", parts: [{ id: "b1", name: "Box", kind: "solid", processes: ["injection_molding"], process_source: "made_by", made_by: "injection_molding", material: "ABS", suggested: { process: "injection_molding", reason: "ABS" } }],
        checks: [], issues, matrix: [],
        summary: { errors: open.filter((i) => i.severity === "error").length, warnings: open.filter((i) => i.severity === "warning").length, waived: issues.length - open.length, passed: 0, stale: 0, not_applicable: 0 },
        gate: { mode: "warn", declared: true, blocks: false, warns: true }, profile: {}, cutters: [],
        // An Offset face breaks this model's rebuild.
        rebuild_errors: fs.filter((f) => f.kind === "offset_face").map((f) => ({ feature: f.id, message: "offset failed" })),
        timings: { total_ms: 1, first_row_ms: 1 },
      };
    },
  };
  return h;
}

function tools(h: Host) {
  const all = createDocEngine(h).tools();
  return (name: string, args: unknown): Promise<ToolResult> => runTool(h, all.find((t) => t.name === name)!, args);
}

beforeAll(() => loadWasm());

describe("run_dfm", () => {
  it("returns issues with merged fix plans, preferring parameters", async () => {
    const h = host();
    const r = await tools(h)("run_dfm", {});
    expect(r.ok).toBe(true);
    const plans = r.fix_plans as { id: string; label: string; kind: string; issues: string[] }[];
    // One draft edit for both walls, one Fillet for both corners, the offset, the hole move; the overhang is advice only.
    expect(plans.map((p) => p.kind)).toEqual(["set_param", "move_hole", "add_feature", "add_feature"]);
    expect(plans[0].issues).toEqual(["dfm-draft1", "dfm-draft2"]);
    expect(plans.find((p) => p.label === "Fillet R3.2")!.issues).toEqual(["dfm-c1", "dfm-c2"]);
    const issues = r.issues as { id: string; fix_plans: unknown[]; fix_advice?: string; source: { publisher: string } }[];
    expect(issues.find((i) => i.id === "dfm-o1")!.fix_advice).toBe("Turn the part.");
    expect(issues[0].source.publisher).toBe("Protolabs");
    expect(r.no_automatic_fix).toBe(1);
    expect(h.ops).toHaveLength(0);
    expect(h.asked[0]).toEqual({ tab: "ps" });
  });

  it("says what is missing without a kernel", async () => {
    const h = host();
    delete h.dfm;
    const r = await tools(h)("run_dfm", {});
    expect(r.ok).toBe(false);
    expect(String(r.error)).toContain("Thrivima server");
  });

  it("lists checks and packs for one process", async () => {
    const h = host();
    const r = await tools(h)("list_dfm_checks", { process: "fdm" });
    expect(r.checks).toEqual([{ id: "fdm.overhang", process: "fdm" }]);
  });
});

describe("apply_dfm_fix", () => {
  it("previews, rolls back a fix that breaks the rebuild, and applies the rest as one batch op", async () => {
    const h = host();
    const call = tools(h);
    const r = await call("apply_dfm_fix", { all: true });
    expect(r.ok).toBe(true);
    expect(h.ops).toHaveLength(1);
    const op = h.ops[0] as { op: string; ops: Op[] };
    expect(op.op).toBe("batch");
    expect(op.ops.map((o) => o.op)).toEqual(["set_param", "set_param", "add_feature"]);
    const fillet = op.ops.find((o) => o.op === "add_feature") as { feature: { kind: string; params: Record<string, { v: unknown }> } };
    expect(fillet.feature.kind).toBe("fillet");
    expect(fillet.feature.params.edges.v).toEqual(["edge:a|b", "edge:b|c"]);
    expect(fillet.feature.params.radius.v).toBe("3.2 mm");
    // The hole moved 3.1 mm along -X in the sketch.
    const geo = (h.working.tabs.ps.kind as PartStudio).features.sk.params.geometry as { v: { points: { x: number }[] } };
    expect(geo.v.points[0].x).toBeCloseTo(46.9, 6);
    const rolled = r.rolled_back as { label: string; reason: string }[];
    expect(rolled).toHaveLength(1);
    expect(rolled[0].label).toBe("Thicken wall");
    expect(rolled[0].reason).toContain("rebuild failed");
    expect((r.before as { errors: number }).errors).toBe(6);
    expect((r.after as { errors: number }).errors).toBe(1);
    expect((r.remaining as { id: string }[]).map((x) => x.id)).toEqual(["dfm-w1", "dfm-o1"]);
  });

  it("tries the alternative when the first value does not clear the issue", async () => {
    const h = host();
    h.negativeDraft = true;
    const r = await tools(h)("apply_dfm_fix", { issues: ["dfm-draft1"] });
    expect(r.ok).toBe(true);
    expect(h.ops).toHaveLength(1);
    expect((h.ops[0] as { value: { v: string } }).value.v).toBe("-2 deg");
    expect((r.applied as { issues: string[] }[])[0].issues).toEqual(["dfm-draft1", "dfm-draft2"]);
  });

  it("takes the other way when the first clears the issue but traps the part (new issues on it)", async () => {
    const h = host();
    h.undercutOnPositive = true;
    const r = await tools(h)("apply_dfm_fix", { issues: ["dfm-draft1"] });
    expect(r.ok).toBe(true);
    expect((h.ops[0] as { value: { v: string } }).value.v).toBe("-2 deg");
    expect((r.applied as { variant?: number }[])[0].variant).toBe(1);
    expect(r.new_issues).toBeUndefined();
  });

  it("refuses unknown ids and issues without an automatic fix, changing nothing", async () => {
    const h = host();
    const call = tools(h);
    expect(String((await call("apply_dfm_fix", { issues: ["dfm-nope"] })).error)).toContain("Not current");
    expect(String((await call("apply_dfm_fix", { issues: ["dfm-o1"] })).error)).toContain("Turn the part.");
    expect(String((await call("apply_dfm_fix", {})).error)).toContain("all: true");
    expect(h.ops).toHaveLength(0);
  });
});

describe("waivers and the profile", () => {
  it("waive and unwaive by issue id, one op each, with reason and author", async () => {
    const h = host();
    const call = tools(h);
    const w = await call("waive_dfm_issue", { issue: "dfm-c1", reason: "EDM corner" });
    expect(w.ok).toBe(true);
    const ws = dfmWaiversOf(h.working.tabs.ps);
    expect(ws).toMatchObject([{ issue: "dfm-c1", check: "cnc.corner", refs: ["edge:a|b"], reason: "EDM corner", author: "Ada" }]);
    const r = await call("run_dfm", {});
    expect((r.issues as { id: string; waived: boolean }[]).find((i) => i.id === "dfm-c1")!.waived).toBe(true);
    expect((r.summary as { waived: number }).waived).toBe(1);
    expect((await call("unwaive_dfm_issue", { issue: "dfm-c1" })).ok).toBe(true);
    expect(dfmWaiversOf(h.working.tabs.ps)).toEqual([]);
    expect(h.ops).toHaveLength(2);
    expect((await call("waive_dfm_issue", { issue: "dfm-c1" })).ok).toBe(false);
  });

  it("sets processes, overrides and the gate in one op, pinning the pack version", async () => {
    const h = host();
    const call = tools(h);
    expect(dfmGateMode(h.working.tabs.ps)).toBe("off");
    const r = await call("set_dfm_profile", { processes: { b1: "injection_molding" }, overrides: { "injection_molding.wall_min": 1.5 }, gate: "block" });
    expect(r.ok).toBe(true);
    expect(h.ops).toHaveLength(1);
    expect(madeByOf(h.working.tabs.ps)).toEqual({ b1: "injection_molding" });
    expect(dfmProfileOf(h.working.tabs.ps)).toEqual({ overrides: { "injection_molding.wall_min": 1.5 }, gate: "block", packs: { injection_molding: 1 } });
    expect(dfmGateMode(h.working.tabs.ps)).toBe("block");
    const bad = await call("set_dfm_profile", { overrides: { "casting.wall": 1 } });
    expect(bad.ok).toBe(false);
    expect(String(bad.error)).toContain("<process>.<rule>");
    const reset = await call("set_dfm_profile", { processes: { b1: null }, gate: null });
    expect(reset.ok).toBe(true);
    expect(dfmGateMode(h.working.tabs.ps)).toBe("off");
  });

  it("plans offline and writes a CSV with sources", () => {
    const doc = testDoc();
    const issues = [base({ id: "dfm-a", faces: ["face:ex.side.l1"], fix: { kind: "set_param", feature: "ex", key: "draft", value: "2 deg", merge: "param:ex:draft", label: "Draft" } }), base({ id: "dfm-b", waived: true, waiver: { issue: "dfm-b", reason: "texture, \"fine\"", author: "a", at: "" } })];
    const { plans } = planDfmFixes(doc, "ps", issues, { newId: (p) => `${p}1`, orderKeyBetween: () => "Z" });
    expect(plans).toHaveLength(1);
    const csv = dfmCsv({ issues });
    expect(csv.split("\n")[0]).toContain("measured,limit,unit");
    expect(csv).toContain("Protolabs — Design Guidelines — https://protolabs.com");
    expect(csv).toContain('"texture, ""fine"""');
  });
});
