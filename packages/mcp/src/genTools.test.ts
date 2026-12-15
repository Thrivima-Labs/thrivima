/** The MCP generative-design tools against a fake gc-server (Rest with an injected fetch). */
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runTool } from "@graphicad/ai-core";
import { stlCheck, studyBody } from "@graphicad/ai-core/src/gen/tools";
import { genMcpTools } from "./genTools";
import { Rest } from "./rest";

function tetra(): Uint8Array {
  const p = [[0, 0, 0], [10, 0, 0], [0, 10, 0], [0, 0, 10]];
  const tris = [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]];
  const dv = new DataView(new ArrayBuffer(84 + 200));
  dv.setUint32(80, 4, true);
  tris.forEach((t, i) => t.forEach((v, k) => p[v].forEach((c, a) => dv.setFloat32(84 + 50 * i + 12 + 12 * k + 4 * a, c, true))));
  return new Uint8Array(dv.buffer);
}

function server() {
  const seen: { method: string; path: string; body?: unknown }[] = [];
  let polls = 0;
  const status = (s: string) => ({ study_id: "gs9", status: s, phase: s, progress: s === "done" ? 1 : 0.5, solves_used: 100, planned_solves: 700, max_solves: 1500, material: "PETG", density_g_cm3: 1.27, source_mass_g: 150, target_mass_g: 90, target_safety_factor: 2, voxels: { elements: 12000, design_elements: 7000, keep_elements: 400, element_mm: 2.5 } });
  const cand = { id: "c1", rank: 1, algorithm: "Topology (SIMP), filter 1.5 elements", mass_g: (1000 / 6) * 1.27 / 1000, volume_mm3: 1000 / 6, safety_factor: 3.1, target_safety_factor: 2, safe: true, flags: [], rejected: false, watertight: true, triangles: 4, keep_removed_elements: 0 };
  const shape = (s: string) => ({ study_id: "ss9", kind: "shape", status: s, phase: s, progress: s === "done" ? 1 : 0.3, solves_used: 40, planned_solves: 259, max_solves: 600, density_g_cm3: 1.27, source_mass_g: 155.39, target_safety_factor: 2, variables: 31, cage: { dims: [3, 3, 3] }, max_move_mm: 12.81, symmetry: { mode: "auto", axis: "y" }, pinned_handles: [{ handle: [2, 0, 0], pinned_by: ["face:a"] }], element_mm: 3, cma: { sigma_monotone: true } });
  const shapeCand = (id: string, mass: number, sf: number) => ({ id, rank: id === "c1" ? 1 : 2, algorithm: "CMA-ES + Nelder–Mead polish", kind: "solid", mass_g: mass, mass_reduction_pct: 100 * (1 - mass / 155.39), volume_mm3: (1000 / 6) * (mass / ((1000 / 6) * 1.27 / 1000)), safety_factor: sf, safety_factor_at_mm: [53, -27, 25], target_safety_factor: 2, safe: true, feasible: true, rejected: false, max_move_mm: 9.4, stl_triangles: 4, solid: { valid: true, shells: 1, self_intersections: 0 }, pinned_move_mm: 0, flags: [] });
  const param = (s: string) => ({
    study_id: "ps9", kind: "parametric", status: s, phase: s, progress: s === "done" ? 1 : 0.4,
    evals_used: s === "done" ? 20 : 8, planned_evals: 20, feasible_count: 12, pareto_count: 2,
    material: "Aluminium 6061-T6", material_key: "al6061", process: "cnc_milling", quantity: 100,
    has_fea: true, run_dfm: true, can_save_config: true, objectives: ["mass", "cost", "deflection"],
    variables: [{ id: "var:wall", label: "#wall", min: 2, max: 8, baseline: 5, step: 0.5, kind: "continuous", unit: "mm" }],
    constraints: { min_safety_factor: 2 },
  });
  const paramCand = (id: string, mass: number, cost: number, sf: number, t: number | null, badges: string[]) => ({
    id, index: id === "base" ? 0 : 1, origin: "surrogate_nsga2", values: [id === "base" ? 5 : 3],
    parameters: { "var:wall": { label: "#wall", value: id === "base" ? 5 : 3, expr: `${id === "base" ? 5 : 3} mm`, baseline: 5, delta: id === "base" ? 0 : -2, delta_pct: id === "base" ? 0 : -40, unit: "mm" } },
    rebuild_ok: true, feasible: true, violation: 0, violation_reasons: [], pareto: t != null, pareto_rank: 0, slider_t: t, badges,
    mass_g: mass, mass_delta_pct: Math.round(((mass - 100) / 100) * 10000) / 100, volume_mm3: mass * 370, area_mm2: 5000,
    unit_cost_usd: cost, cost_delta_pct: Math.round(((cost - 20) / 20) * 10000) / 100,
    cost_split: { material: 2, machine: cost - 4, setup: 1, programming: 1 }, setups: 2,
    safety_factor: sf, max_von_mises_mpa: 276 / sf, max_deflection_mm: 0.25 / (sf / 2), deflection_delta_pct: -10,
    dfm_errors: 0, dfm_warnings: 0, dfm_clean: true, dfm_issues: [], eval_ms: 150,
  });
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const path = u.pathname.replace(/^\/api/, "");
    const method = init?.method ?? "GET";
    seen.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const json = (v: unknown, st = 200) => new Response(JSON.stringify(v), { status: st });
    if (path === "/documents/d1") return json({ id: "d1", name: "D", default_branch: "main", branches: [], role: "owner" });
    if (path === "/documents/d1/branches/main") return json({ id: "b", name: "main", seq: 3, doc: { id: "d1", name: "D", tabs: { ps1: { id: "ps1", name: "Bracket", order: "a", kind: { type: "part_studio", variables: {}, features: {} } } } } });
    if (path.endsWith("/gen/studies")) {
      const b = JSON.parse(String(init!.body));
      if (b.element_mm < 1) return json({ error: { message: "invalid study: design space has 1568000 elements, over the cap of 40000" } }, 400);
      return json(status("planned"));
    }
    if (path === "/documents/d1/shape-studies/ss9/run") return json(shape("running"));
    if (path === "/documents/d1/parametric-studies/ps9/run") return json(param("running"));
    if (path.endsWith("/run")) return json(status("running"));
    if (path === "/documents/d1/gen-studies/gs9") {
      polls++;
      return json({ ...status("done"), candidates: [cand] });
    }
    if (path.endsWith("/gen/shape-studies")) {
      const b = JSON.parse(String(init!.body));
      if (b.max_solves === 50) return json({ error: { message: "study plans up to 379 solves, over the budget of 50; run fewer algorithms or lower the iteration limits" } }, 400);
      return json(shape("planned"));
    }
    if (path === "/documents/d1/shape-studies/ss9") return json({ ...shape("done"), candidates: [shapeCand("c1", 128.3, 2.4), shapeCand("c2", 140.0, 3.9)] });
    if (path === "/documents/d1/shape-studies/ss9/candidates/c1/apply") return json({ ok: true, tab_id: "ps2", tab_name: "Shape c1 (128.3 g)", feature_id: "f1", seq: 4 });
    if (path.endsWith("/parametric/discover")) return json({ ok: true, tab: "ps1", variables: [{ id: "var:wall", source: "variable", label: "#wall", baseline: 5, min: 2.5, max: 8, step: 0.5 }], fea: { has_setup: false }, default_process: "cnc_milling" });
    if (path.endsWith("/gen/parametric-studies")) return json(param("planned"));
    if (path === "/documents/d1/parametric-studies/ps9") {
      const b = paramCand("base", 100, 20, 4.0, null, ["baseline"]);
      const p1 = paramCand("p4", 62, 16.5, 2.2, 0, ["lightest", "cheapest"]);
      const p2 = paramCand("p9", 74, 17.8, 3.1, 1, ["balanced", "stiffest", "strongest"]);
      return json({ ...param("done"), baseline: b, pareto: [p1, p2], all_points: [b, p1, p2], presets: { lightest: "p4", cheapest: "p4", balanced: "p9", stiffest: "p9", strongest: "p9" }, has_strict_feasible: true, sensitivity: [{ var_id: "var:wall", label: "#wall", mass_corr: 0.96, cost_corr: 0.85, importance: 1, summary: "Strongly increases mass (+0.96)" }] });
    }
    if (path === "/documents/d1/parametric-studies/ps9/candidates/p9/apply") return json({ ok: true, mode: "variables", tab_id: "ps1", seq: 5, parameters: { "var:wall": { expr: "3 mm" } } });
    if (path.endsWith("/stl")) return new Response(tetra() as unknown as BodyInit, { status: 200, headers: { "content-disposition": 'attachment; filename="gs9-c1.stl"' } });
    return json({ error: { message: `no ${method} ${path}` } }, 404);
  }) as unknown as typeof fetch;
  return { rest: new Rest({ url: "http://srv", token: "t", fetch: fetchFn }), seen };
}

const tool = (rest: Rest, name: string) => genMcpTools(rest).find((t) => t.name === name)!;

describe("gen MCP tools", () => {
  it("every tool takes document_id and has a worked example", () => {
    const { rest } = server();
    const tools = genMcpTools(rest);
    expect(tools.map((t) => t.name)).toEqual([
      "create_gen_study", "run_gen_study", "list_gen_candidates", "compare_gen_candidates", "apply_gen_candidate", "export_gen_candidate", "explain_gen_candidate",
      "create_shape_study", "run_shape_study", "list_shape_candidates", "compare_shape_candidates", "apply_shape_candidate", "export_shape_candidate",
      "discover_parametric_vars", "create_parametric_study", "run_parametric_study", "list_parametric_candidates", "compare_parametric_candidates", "apply_parametric_candidate",
    ]);
    for (const t of tools) {
      expect((t.parameters as { required: string[] }).required[0]).toBe("document_id");
      expect(t.description).toMatch(/Example: \{/);
      expect(t.example?.document_id).toBe("<document_id>");
    }
  });

  it("plans on the named tab, answers a long run with progress, then lists, then writes and checks the STL", async () => {
    const { rest, seen } = server();
    const plan = await runTool({}, tool(rest, "create_gen_study"), { document_id: "d1", tab: "Bracket", fixtures: ["face:a"], loads: [{ faces: ["face:b"], force_n: [0, 0, -50] }], min_member_mm: 1.2 });
    expect(plan).toMatchObject({ ok: true, study_id: "gs9", status: "planned", planned_solves: 700, elements: 12000 });
    const body = seen.find((s) => s.path.endsWith("/gen/studies"))!.body as Record<string, unknown>;
    expect(body.tab).toBe("ps1");
    expect((body.rules as { min_member_mm: number }).min_member_mm).toBe(1.2);
    const run = await runTool({}, tool(rest, "run_gen_study"), { document_id: "d1", study_id: "gs9", wait_s: 1 });
    expect(run).toMatchObject({ ok: true, status: "running", progress_pct: 50, solves_used: 100 });
    expect(seen.find((s) => s.path.endsWith("/run"))!.path).toContain("/gen-studies/gs9/run");
    const list = await runTool({}, tool(rest, "list_gen_candidates"), { document_id: "d1", study_id: "gs9" });
    expect(list).toMatchObject({ ok: true, status: "done" });
    expect(String(list.recommendation)).toContain("safety factor 3.10 (target 2)");
    const dir = mkdtempSync(join(tmpdir(), "gen-"));
    const exp = await runTool({}, tool(rest, "export_gen_candidate"), { document_id: "d1", study_id: "gs9", candidate: "c1", path: join(dir, "c1.stl") });
    expect(exp).toMatchObject({ ok: true, triangles: 4, watertight: true, bad_edges: 0, mass_match_pct: 0 });
    expect(readFileSync(join(dir, "c1.stl")).length).toBe(284);
  });

  it("shape studies: plan, run, list a solid, compare, apply, export (mass from the file)", async () => {
    const { rest, seen } = server();
    const plan = await runTool({}, tool(rest, "create_shape_study"), { document_id: "d1", tab: "Bracket", fixtures: ["face:a"], loads: [{ faces: ["face:b"], force_n: [0, 0, -50] }], lattice: [3, 3, 3], symmetry: "auto" });
    expect(plan).toMatchObject({ ok: true, study_id: "ss9", kind: "shape", variables: 31, planned_solves: 259 });
    expect((seen.find((s) => s.path.endsWith("/gen/shape-studies"))!.body as Record<string, unknown>).tab).toBe("ps1");
    const run = await runTool({}, tool(rest, "run_shape_study"), { document_id: "d1", study_id: "ss9", wait_s: 1 });
    expect(run).toMatchObject({ ok: true, status: "running", progress_pct: 30 });
    const list = await runTool({}, tool(rest, "list_shape_candidates"), { document_id: "d1", study_id: "ss9" });
    expect(list).toMatchObject({ ok: true, status: "done" });
    expect(String(list.recommendation)).toMatch(/c1 .* ranks first: 128\.3 g, 17\.4 % lighter, safety factor 2\.40 at \(53, -27, 25\) mm .*a solid \(valid\)/);
    const cmp = await runTool({}, tool(rest, "compare_shape_candidates"), { document_id: "d1", study_id: "ss9", candidates: ["c1", "c2"] });
    expect((cmp.compared as { delta_mass_g: number }[])[1].delta_mass_g).toBe(11.7);
    const ap = await runTool({}, tool(rest, "apply_shape_candidate"), { document_id: "d1", study_id: "ss9", candidate: "c1" });
    expect(ap).toMatchObject({ ok: true, tab_id: "ps2" });
    const dir = mkdtempSync(join(tmpdir(), "shape-"));
    const exp = await runTool({}, tool(rest, "export_shape_candidate"), { document_id: "d1", study_id: "ss9", candidate: "c1", path: join(dir, "c1.stl") });
    expect(exp).toMatchObject({ ok: true, triangles: 4, watertight: true, solid: { valid: true } });
    expect(exp.mass_from_file_g).toBeCloseTo((1000 / 6) * 1.27 / 1000, 2);
    expect(typeof exp.mass_match_pct).toBe("number");
    const refused = await runTool({}, tool(rest, "create_shape_study"), { document_id: "d1", fixtures: ["face:a"], loads: [{ faces: ["face:b"], force_n: [0, 0, -50] }], max_solves: 50 });
    expect(refused.ok).toBe(false);
    expect(String(refused.error)).toContain("over the budget of 50");
  });

  it("parametric inverse studies: discover, create, run, list Pareto, compare presets, apply to live feature tree", async () => {
    const { rest, seen } = server();
    const disc = await runTool({}, tool(rest, "discover_parametric_vars"), { document_id: "d1", tab: "Bracket" });
    expect(disc).toMatchObject({ ok: true, tab: "ps1" });
    const plan = await runTool({}, tool(rest, "create_parametric_study"), {
      document_id: "d1", tab: "Bracket", variables: [{ id: "var:wall", min: 2, max: 8, step: 0.5 }],
      objectives: ["mass", "cost", "deflection"], min_safety_factor: 2, material: "al6061", process: "cnc_milling", quantity: 100,
    });
    expect(plan).toMatchObject({ ok: true, study_id: "ps9", kind: "parametric", planned_evals: 20 });
    const createBody = seen.find((s) => s.path.endsWith("/gen/parametric-studies"))!.body as Record<string, unknown>;
    expect(createBody.tab).toBe("ps1");
    expect((createBody.constraints as { min_safety_factor: number }).min_safety_factor).toBe(2);
    const run = await runTool({}, tool(rest, "run_parametric_study"), { document_id: "d1", study_id: "ps9", wait_s: 1 });
    expect(run).toMatchObject({ ok: true, status: "running", progress_pct: 40 });
    const list = await runTool({}, tool(rest, "list_parametric_candidates"), { document_id: "d1", study_id: "ps9" });
    expect(list).toMatchObject({ ok: true, status: "done", has_strict_feasible: true });
    expect(String(list.recommendation)).toContain("Recommended balanced knee point is p9");
    const cmp = await runTool({}, tool(rest, "compare_parametric_candidates"), { document_id: "d1", study_id: "ps9", candidates: ["base", "lightest", "balanced"] });
    expect((cmp.compared as { id: string; delta_vs_first_mass_g: number }[])[1]).toMatchObject({ id: "p4", delta_vs_first_mass_g: -38 });
    // Applying by preset name ("balanced") resolves to "p9" cleanly.
    const ap = await runTool({}, tool(rest, "apply_parametric_candidate"), { document_id: "d1", study_id: "ps9", candidate: "balanced", mode: "variables" });
    expect(ap).toMatchObject({ ok: true, mode: "variables", tab_id: "ps1", seq: 5 });
  });

  it("passes the element-cap refusal through with its count", async () => {
    const { rest } = server();
    const r = await runTool({}, tool(rest, "run_gen_study"), { document_id: "d1", fixtures: ["face:a"], loads: [{ faces: ["face:b"], force_n: [0, 0, -50] }], element_mm: 0.5 });
    expect(r.ok).toBe(false);
    expect(String(r.error)).toContain("1568000 elements");
  });

  it("rejects bad arguments before anything runs", async () => {
    const { rest, seen } = server();
    const r = await runTool({}, tool(rest, "create_gen_study"), { document_id: "d1", fixtures: [], loads: [{ faces: ["face:b"] }], material: "steel" });
    expect(r.ok).toBe(false);
    expect(String(r.error)).toMatch(/was not run/);
    expect(seen).toHaveLength(0);
  });

  it("stlCheck finds an open mesh, studyBody maps the print rules", () => {
    const open = tetra().slice(0, 84 + 150);
    new DataView(open.buffer).setUint32(80, 3, true);
    expect(stlCheck(open)).toMatchObject({ triangles: 3, watertight: false, bad_edges: 3 });
    expect(studyBody({ max_solves: 99, overhang_deg: 40 })).toMatchObject({ max_evals: 99, rules: { overhang_deg: 40, min_member_mm: 0.8 } });
  });
});
