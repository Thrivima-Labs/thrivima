/**
 * The Assistant runs a structural analysis in one conversation, through the
 * real agent loop, toolset, transaction and LocalSession, with a scripted
 * model: "check this bracket at 50 N, it's printed PETG" → material,
 * fixture, load, run, results, quoted as numbers; then "which way should I
 * print it?" → the orientation study, quoted as numbers. The server is a
 * stand-in that answers with the numbers gc-features gave for the L-bracket
 * (crates/gc-features/tests/fea.rs) and records what it was sent.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { runAgent } from "./loop";
import { blankDoc, fakeStudio, loadWasm } from "./fakeStudio";
import { scriptedModel, type ScriptTurn } from "./scripted";
import { FEA_COLLECTION, FEA_TOOL_NAMES } from "@graphicad/ai-core/src/fea";

beforeAll(loadWasm);

/** What the server said for the bracket (gc-features fea.rs, 2 mm elements). */
const RUN = {
  ok: true,
  sentence: "Lowest safety factor 5.31 at 6.5 mm of print height (band 6.0–8.0 mm, at (23.5, 39.0, 6.5) mm), governed by the layer bond in tension across layers. Max von Mises 3.1 MPa, max deflection 0.487 mm.",
  part: { id: "base", name: "Bracket" },
  min_safety_factor: { value: 5.31, at_mm: [23.5, 39, 6.5], governed_by: "layer_tension" },
  critical_layer_band: { from_mm: 6, to_mm: 8, height_mm: 6.5, governed_by: "layer_tension", safety_factor: 5.31 },
  max_von_mises: { mpa: 3.1, at_mm: [23.5, 39, 6.5] },
  max_deflection: { mm: 0.487, at_mm: [0, 34, 46] },
  worst_elements: [{ element: 11226 }, { element: 11227 }, { element: 11228 }, { element: 11229 }, { element: 11230 }],
  mesh: { tets: 21600, nodes: 5084, volume_error_pct: 0 },
  equilibrium: { applied_n: [0, 0, -50], reaction_n: [0, 0, 50], imbalance_n: 3.8e-9 },
  timings_ms: { total: 1008.8 },
  notes: ["Solid (100 % infill) assumed: no wall/infill correction applied."],
  legends: {},
};
const ORIENT = {
  ok: true,
  sentence: "Best orientation: rotate 90° about Y (part −X up). The safety factor goes 5.31 → 11.79 (×2.22); the weakest spot moves to 34.5 mm of print height, governed by the layer bond in tension across layers (it was the layer bond in tension across layers).",
  current: { min_safety_factor: 5.312 },
  best: { label: "rotate 90° about Y (part −X up)", min_safety_factor: 11.795, improvement: 2.22 },
  verified: { re_solved_safety_factor: 13.309, difference_pct: 12.84 },
};

function withServer(studio: ReturnType<typeof fakeStudio>) {
  const asked: Record<string, unknown>[] = [];
  studio.host.feaRequest = async (req) => {
    asked.push(req);
    const setup = (req.setup ?? {}) as Record<string, Record<string, unknown>>;
    if (req.action === "check") {
      if (setup.study?.material !== "petg") throw new Error(`no material \`${setup.study?.material}\``);
      const items: Record<string, unknown>[] = Object.entries(setup).filter(([, e]) => e.kind !== "study").map(([id, e]) => ({ id, ...e, area_mm2: 2400 }));
      const fixtures = items.filter((i) => i.kind === "fixture").length, loads = items.filter((i) => i.kind === "load").length;
      return { ok: true, part: RUN.part, material: { name: "PETG", yield_xy_mpa: { value: 45, source: "typical" }, yield_z_mpa: { value: 22.5, source: "typical" } }, items, fixtures, loads, ready: fixtures > 0 && loads > 0 };
    }
    if (req.action === "run") return RUN;
    if (req.action === "orientation") return ORIENT;
    throw new Error(`unexpected ${String(req.action)}`);
  };
  return asked;
}

const PLATE: ScriptTurn[] = [
  { calls: [{ name: "create_sketch", args: { plane: "plane:top", name: "Base sketch", entities: [{ type: "rectangle", id: "plate", center: [0, 0], width: 60, height: 40, fixed: true }] } }] },
  { calls: [{ name: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: 10, name: "Bracket" } }] },
  { say: "Made the bracket." },
];

describe("structural analysis through the Assistant", () => {
  it("checks a PETG bracket at 50 N, then says which way to print it, quoting numbers", async () => {
    const studio = fakeStudio({ doc: blankDoc() });
    const asked = withServer(studio);
    await runAgent({ host: studio.host, model: scriptedModel(PLATE), history: [], prompt: "a 60 x 40 x 10 bracket" });
    const ex = studio.features().find((f) => f.kind === "extrude")!.id;
    const historyBefore = studio.session.history().length;

    const check: ScriptTurn[] = [
      { calls: [{ name: "fea_material", args: { material: "petg" } }] },
      { calls: [{ name: "add_fea_fixture", args: { faces: [`face:${ex}.start`], name: "Bolted base" } }] },
      { calls: [{ name: "add_fea_load", args: { type: "force", faces: [`face:${ex}.end`], force_n: 50, direction: "-z", name: "50 N load" } }] },
      { calls: [{ name: "run_fea", args: {} }] },
      { calls: [{ name: "fea_results", args: {} }] },
      { say: "At 50 N in PETG the lowest safety factor is ${4.min_safety_factor.value}, at ${4.critical_layer_band.height_mm} mm of print height where the layers are pulled apart; max stress ${4.max_von_mises.mpa} MPa, max deflection ${4.max_deflection.mm} mm." },
    ];
    const out = await runAgent({ host: studio.host, model: scriptedModel(check), history: [], prompt: "check this bracket at 50 N, it's printed PETG" });
    expect(out.rolledBack).toBeUndefined();
    expect(out.steps.map((s) => [s.tool, s.status])).toEqual([
      ["fea_material", "ok"], ["add_fea_fixture", "ok"], ["add_fea_load", "ok"], ["run_fea", "ok"], ["fea_results", "ok"],
    ]);
    expect(out.reply).toBe("At 50 N in PETG the lowest safety factor is 5.31, at 6.5 mm of print height where the layers are pulled apart; max stress 3.1 MPa, max deflection 0.487 mm.");
    // The set-up is one undo step, saved in the Component's fea collection.
    expect(studio.session.history().length).toBe(historyBefore + 1);
    const ps = studio.session.doc().tabs.ps1.kind as { collections?: Record<string, Record<string, Record<string, unknown>>> };
    const setup = ps.collections![FEA_COLLECTION];
    expect(Object.values(setup).map((e) => e.kind).sort()).toEqual(["fixture", "load", "study"]);
    expect(Object.values(setup).find((e) => e.kind === "load")).toMatchObject({ type: "force", force_n: 50, direction: "-z", faces: [`face:${ex}.end`] });
    // The run was asked with the whole set-up (staged in this request) and the staged ops as a preview.
    const run = asked.find((r) => r.action === "run")!;
    expect(Object.keys(run.setup as object)).toHaveLength(3);
    expect(Array.isArray(run.preview)).toBe(true);

    const study: ScriptTurn[] = [
      { calls: [{ name: "print_orientation_study", args: {} }] },
      { say: "Print it ${0.best.label}: the safety factor goes ${0.current.min_safety_factor} → ${0.best.min_safety_factor} (×${0.best.improvement}); re-solved in that orientation it is ${0.verified.re_solved_safety_factor}." },
    ];
    const before = studio.session.history().length;
    const out2 = await runAgent({ host: studio.host, model: scriptedModel(study), history: [{ role: "user", content: "check this bracket at 50 N, it's printed PETG" }, { role: "assistant", content: out.reply }], prompt: "which way should I print it?" });
    expect(out2.steps.map((s) => s.status)).toEqual(["ok"]);
    expect(out2.reply).toBe("Print it rotate 90° about Y (part −X up): the safety factor goes 5.312 → 11.795 (×2.22); re-solved in that orientation it is 13.309.");
    // The study changes nothing.
    expect(studio.session.history().length).toBe(before);
    expect(out2.changes).toBeNull();

    // One Undo takes the whole set-up back.
    studio.session.undo();
    const after = studio.session.doc().tabs.ps1.kind as { collections?: Record<string, unknown> };
    expect(after.collections?.[FEA_COLLECTION]).toBeUndefined();
  });

  it("the tool descriptions read as instructions with a worked example", async () => {
    const studio = fakeStudio();
    withServer(studio);
    const { buildToolset } = await import("./toolset");
    const { AgentTransaction } = await import("./transaction");
    const tools = buildToolset(new AgentTransaction(studio.host)).tools.filter((t) => (FEA_TOOL_NAMES as readonly string[]).includes(t.name));
    expect(tools.map((t) => t.name).sort()).toEqual(["add_fea_fixture", "add_fea_load", "check_strength", "fea_material", "fea_results", "fea_setup", "print_orientation_study", "remove_fea_item", "run_fea"]);
    for (const t of tools) {
      expect(t.description, t.name).toMatch(/Example: \{/);
      expect(t.description.length, t.name).toBeGreaterThan(120);
    }
  });
});
