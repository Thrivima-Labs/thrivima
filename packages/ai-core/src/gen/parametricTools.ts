/**
 * Parametric inverse design (multi-objective Pareto optimisation) as agent tools:
 * discover_parametric_vars, create_parametric_study, run_parametric_study,
 * list_parametric_candidates, compare_parametric_candidates, apply_parametric_candidate.
 *
 * Unlike voxel topology (tools.ts) or mesh-cage deformation (shapeTools.ts),
 * these tools optimise the user's OWN editable parametric variables and numeric
 * feature parameters using surrogate-assisted NSGA-II on real OCCT B-rep rebuilds,
 * FEA, DFM, and manufacturing unit-cost estimation — then write winning parameters
 * straight back into the live editable feature tree (or a Design Table configuration).
 */
import type { ToolDef, ToolResult } from "../engine";
import type { JsonSchema } from "../schema";
import { capped as cap, LOAD, num, o, refs, str, WAIT, waitMs } from "./tools";

const capped = <T>(p: Promise<T>, what: string) => cap(p, what, "list_parametric_candidates");
const int = (description: string, minimum: number, maximum: number): JsonSchema => ({ type: "integer", minimum, maximum, description });

export interface ParametricVarDef {
  id: string;
  label: string;
  min: number;
  max: number;
  baseline: number;
  step?: number | null;
  kind?: "continuous" | "integer";
  unit?: string | null;
}

export interface ParametricCandidate extends Record<string, unknown> {
  id: string;
  index: number;
  origin: string;
  values: number[];
  parameters: Record<string, { label: string; value: number; expr: string; baseline: number; delta: number; delta_pct: number; unit?: string | null }>;
  rebuild_ok: boolean;
  error?: string | null;
  feasible: boolean;
  violation: number;
  violation_reasons: string[];
  pareto: boolean;
  pareto_rank: number;
  slider_t?: number | null;
  badges: string[];
  mass_g: number;
  mass_delta_pct: number;
  volume_mm3: number;
  area_mm2: number;
  unit_cost_usd: number;
  cost_delta_pct: number;
  cost_split: { material: number; machine: number; setup: number; programming: number };
  setups: number;
  safety_factor?: number | null;
  max_von_mises_mpa?: number | null;
  max_deflection_mm?: number | null;
  deflection_delta_pct?: number | null;
  dfm_errors: number;
  dfm_warnings: number;
  dfm_clean: boolean;
  dfm_issues: string[];
  eval_ms: number;
}

export interface ParametricSensitivity {
  var_id: string;
  label: string;
  mass_corr: number;
  cost_corr: number;
  deflection_corr?: number | null;
  safety_factor_corr?: number | null;
  importance: number;
  summary: string;
}

export interface ParametricStatus extends Record<string, unknown> {
  study_id: string;
  kind: "parametric";
  status: "planned" | "queued" | "running" | "done" | "failed" | "cancelled";
  message?: string | null;
  phase: string;
  progress: number;
  evals_used: number;
  planned_evals: number;
  feasible_count: number;
  pareto_count: number;
  elapsed_ms?: number | null;
  wall_ms?: number;
  material: string;
  material_key: string;
  process: string;
  quantity: number;
  has_fea: boolean;
  run_dfm: boolean;
  can_save_config: boolean;
  variables: ParametricVarDef[];
  objectives: string[];
  constraints: Record<string, unknown>;
  baseline?: ParametricCandidate;
  pareto?: ParametricCandidate[];
  all_points?: ParametricCandidate[];
  presets?: Record<string, string>;
  sensitivity?: ParametricSensitivity[];
  has_strict_feasible?: boolean;
  rebuild_failed_count?: number;
}

export interface ParametricHost {
  discoverParametricVars(tab?: string): Promise<Record<string, unknown>>;
  createParametricStudy(body: Record<string, unknown>): Promise<ParametricStatus>;
  runParametric(studyId: string, waitMs: number): Promise<ParametricStatus>;
  parametricStatus(studyId: string, waitMs: number, full?: boolean): Promise<ParametricStatus>;
  applyParametric(studyId: string, candidate: string, opts?: { mode?: "variables" | "configuration"; name?: string }): Promise<Record<string, unknown>>;
}

const STUDY_ID = str("Parametric study id from create_parametric_study (\"ps…\")");
const CANDIDATE = str("Candidate id (\"p7\", \"base\", …) or preset name (\"balanced\", \"lightest\", \"cheapest\", \"stiffest\", \"strongest\")");

const VAR_ITEM: JsonSchema = o(
  {
    id: str("Variable or parameter id from discover_parametric_vars (\"var:wall\", \"docvar:t\", \"param:<fid>.radius\", or bare variable name \"wall\")"),
    label: str("Optional display label"),
    min: num("Lower bound in the variable's physical unit"),
    max: num("Upper bound in the variable's physical unit"),
    step: num("Optional clean engineering snap step (e.g. 0.5 mm, 1 for integer counts)", { exclusiveMinimum: 0 }),
    kind: { type: "string", enum: ["continuous", "integer"], description: "continuous (default) or integer (counts, ribs, bolts)" },
  },
  ["id", "min", "max"],
);

const PROPS: Record<string, JsonSchema> = {
  tab: str("Component tab id or name; default the first Component"),
  body: str("Target solid body (\"body:<id>\", id or name); default the first solid"),
  variables: { type: "array", items: VAR_ITEM, minItems: 1, maxItems: 12, description: "1–12 editable CAD variables or numeric feature parameters to optimise" },
  objectives: {
    type: "array",
    items: { type: "string", enum: ["mass", "cost", "deflection", "safety_factor", "dfm"] },
    description: "Objectives to trade off on the Pareto frontier (default: mass + cost + deflection when FEA is active)",
  },
  min_safety_factor: num("Hard constraint: minimum FEA safety factor (e.g. 2.0)", { exclusiveMinimum: 0, maximum: 50 }),
  max_deflection_mm: num("Hard constraint: maximum FEA deflection in mm (e.g. 0.5)", { exclusiveMinimum: 0 }),
  max_mass_g: num("Hard constraint: maximum mass in g", { exclusiveMinimum: 0 }),
  max_cost_usd: num("Hard constraint: maximum estimated unit cost in USD", { exclusiveMinimum: 0 }),
  require_dfm_clean: { type: "boolean", description: "Hard constraint: reject designs with any DFM error (default false)" },
  material: { type: "string", enum: ["al6061", "steel1018", "petg", "pla", "abs", "asa", "pa", "resin"], description: "Material for mass, cost, and FEA (default al6061)" },
  process: { type: "string", enum: ["cnc_milling", "fdm", "sls", "sheet_metal", "injection_molding"], description: "Manufacturing process for DFM and unit-cost estimation (default cnc_milling)" },
  quantity: int("Batch production quantity for unit-cost amortisation (default 10)", 1, 1000000),
  run_dfm: { type: "boolean", description: "Run live DFM manufacturability checks on each candidate (default true)" },
  dfm_tier: { type: "string", enum: ["cheap", "all"], description: "cheap (fast B-rep DFM, default) or all (includes ray-cast thin-wall/access checks)" },
  fixtures: refs("Optional FEA fixed faces (\"face:…\"). Omit to reuse the tab's stored FEA setup or optimise Mass+Cost+DFM without FEA", 0),
  loads: { type: "array", items: LOAD, description: "Optional FEA loads. Omit to reuse the tab's stored FEA setup" },
  use_tab_fea: { type: "boolean", description: "Automatically reuse the tab's existing FEA setup if fixtures/loads are omitted (default true)" },
  element_mm: num("Optional FEA mesh element size in mm (default automatic)", { exclusiveMinimum: 0 }),
  max_evals: int("Total real B-rep evaluations including baseline (4–120, default 28)", 4, 120),
  seed: int("Deterministic random seed (default 42)", 0, 2147483647),
};

const EXAMPLE = {
  tab: "Bracket",
  variables: [
    { id: "var:wall", min: 2, max: 8, step: 0.5 },
    { id: "var:rib_h", min: 6, max: 20, step: 1 },
  ],
  objectives: ["mass", "cost", "deflection"],
  min_safety_factor: 2.0,
  require_dfm_clean: true,
  material: "al6061",
  process: "cnc_milling",
  quantity: 100,
  max_evals: 28,
};

export function parametricBody(a: Record<string, unknown>): Record<string, unknown> {
  const constraints: Record<string, unknown> = {};
  if (a.min_safety_factor !== undefined) constraints.min_safety_factor = a.min_safety_factor;
  if (a.max_deflection_mm !== undefined) constraints.max_deflection_mm = a.max_deflection_mm;
  if (a.max_mass_g !== undefined) constraints.max_mass_g = a.max_mass_g;
  if (a.max_cost_usd !== undefined) constraints.max_cost_usd = a.max_cost_usd;
  if (a.require_dfm_clean !== undefined) constraints.require_dfm_clean = a.require_dfm_clean;
  const body: Record<string, unknown> = {};
  for (const k of ["tab", "body", "variables", "objectives", "material", "process", "quantity", "run_dfm", "dfm_tier", "fixtures", "loads", "use_tab_fea", "element_mm", "max_evals", "seed"]) {
    if (a[k] !== undefined) body[k] = a[k];
  }
  if (Object.keys(constraints).length) body.constraints = constraints;
  return body;
}

function brief(s: ParametricStatus): Record<string, unknown> {
  const out: Record<string, unknown> = {
    study_id: s.study_id,
    kind: "parametric",
    status: s.status,
    ...(s.message ? { message: s.message } : {}),
    phase: s.phase,
    progress_pct: Math.round(100 * Number(s.progress ?? 0)),
    evals_used: s.evals_used,
    planned_evals: s.planned_evals,
    feasible_count: s.feasible_count,
    pareto_count: s.pareto_count,
    elapsed_s: s.elapsed_ms != null ? Math.round(Number(s.elapsed_ms) / 100) / 10 : null,
    material: s.material,
    process: s.process,
    quantity: s.quantity,
    has_fea: s.has_fea,
    objectives: s.objectives,
    can_save_config: s.can_save_config,
  };
  if (s.status === "running" || s.status === "queued") {
    out.next = "Still running: call list_parametric_candidates with this study_id to wait for the Pareto frontier.";
  }
  return out;
}

function paretoRows(cs: ParametricCandidate[]): Record<string, unknown>[] {
  return cs.map((c) => ({
    id: c.id,
    slider_t: c.slider_t,
    badges: c.badges,
    feasible: c.feasible,
    mass_g: c.mass_g,
    mass_delta_pct: c.mass_delta_pct,
    unit_cost_usd: c.unit_cost_usd,
    cost_delta_pct: c.cost_delta_pct,
    ...(c.safety_factor != null ? { safety_factor: c.safety_factor } : {}),
    ...(c.max_deflection_mm != null ? { max_deflection_mm: c.max_deflection_mm } : {}),
    dfm_errors: c.dfm_errors,
    dfm_warnings: c.dfm_warnings,
    parameters: Object.fromEntries(Object.entries(c.parameters ?? {}).map(([k, p]) => [k, p.expr])),
    ...(c.violation_reasons?.length ? { violation_reasons: c.violation_reasons } : {}),
  }));
}

function summarySentence(s: ParametricStatus): string {
  const pareto = s.pareto ?? [];
  if (!pareto.length) return "No valid rebuilt candidates were found.";
  const pickId = s.presets?.balanced ?? s.presets?.lightest ?? pareto[0].id;
  const pick = pareto.find((p) => p.id === pickId) ?? pareto[0];
  const base = s.baseline;
  const massTxt = base ? `${pick.mass_g.toFixed(1)} g (${pick.mass_delta_pct > 0 ? "+" : ""}${pick.mass_delta_pct.toFixed(1)}% vs baseline)` : `${pick.mass_g.toFixed(1)} g`;
  const costTxt = `$${pick.unit_cost_usd.toFixed(2)}/unit at qty ${s.quantity} (${pick.cost_delta_pct > 0 ? "+" : ""}${pick.cost_delta_pct.toFixed(1)}%)`;
  const sfTxt = pick.safety_factor != null ? `, SF ${pick.safety_factor.toFixed(2)}` : "";
  const deflTxt = pick.max_deflection_mm != null ? `, deflection ${pick.max_deflection_mm.toFixed(3)} mm` : "";
  const prefix = s.has_strict_feasible ? `${pareto.length} Pareto-optimal designs found.` : `No design satisfied every hard constraint; showing ${pareto.length} closest valid designs.`;
  return `${prefix} Recommended balanced knee point is ${pick.id}: ${massTxt}, ${costTxt}${sfTxt}${deflTxt}. Apply directly to your live feature tree with apply_parametric_candidate.`;
}

function resolveCandidateId(s: ParametricStatus, ref: string): string {
  const key = ref.trim().toLowerCase();
  if (s.presets && s.presets[key]) return s.presets[key];
  return ref.trim();
}

export function parametricTools(host: ParametricHost): ToolDef[] {
  const create = (a: Record<string, unknown>) => capped(host.createParametricStudy(parametricBody(a)), "create_parametric_study");
  const done = (id: string, wait: number) => capped(host.parametricStatus(id, wait), "list_parametric_candidates");
  return [
    {
      name: "discover_parametric_vars",
      description:
        "Inspect a Component tab to discover all editable parametric design variables (Component #variables, Document variables, and direct numeric feature parameters like Extrude depth, Shell thickness, Fillet radius, Rib thickness) with suggested min/max/step bounds, plus any existing FEA setup and DFM process. Call this before create_parametric_study. " +
        'Example: {"tab": "Bracket"}',
      parameters: o({ tab: str("Component tab id or name; default the first Component") }),
      example: { tab: "Bracket" },
      async run(args) {
        const a = args as { tab?: string };
        return capped(host.discoverParametricVars(a.tab), "discover_parametric_vars") as Promise<ToolResult>;
      },
    },
    {
      name: "create_parametric_study",
      description:
        "Plan a parametric inverse design study (multi-objective Pareto optimisation on the user's OWN editable feature tree — outputs real CAD parameters, never a dead mesh). Uses LHS exploration + cubic RBF surrogate-assisted NSGA-II over real OCCT B-rep rebuilds, unit-cost estimation, DFM checks, and optional structural FEA. Nothing runs yet: call run_parametric_study. " +
        `Example: ${JSON.stringify(EXAMPLE)}`,
      parameters: o(PROPS, ["variables"]),
      example: EXAMPLE,
      async run(args) {
        const s = await create(args);
        return {
          ok: true,
          ...brief(s),
          variables: s.variables,
          next: `Run it: run_parametric_study {"study_id": "${s.study_id}"}`,
        };
      },
    },
    {
      name: "run_parametric_study",
      description:
        "Run a planned parametric inverse study (surrogate-assisted NSGA-II Pareto optimisation), or plan and run in one call by passing variables and goals directly. Returns the ordered Pareto frontier (Lightest ↔ Balanced ↔ Cheapest ↔ Stiffest), quick presets, and parameter sensitivity. " +
        'Example: {"study_id": "ps1a2b3c4d5e", "wait_s": 40}',
      parameters: o({ study_id: STUDY_ID, wait_s: WAIT, ...PROPS }),
      example: { study_id: "ps1a2b3c4d5e", wait_s: 40 },
      async run(args) {
        const a = args as { study_id?: string; wait_s?: number };
        let id = a.study_id;
        if (!id) {
          if (!args.variables) return { ok: false, error: "Give study_id, or pass variables (from discover_parametric_vars) to plan and run now." };
          id = (await create(args)).study_id;
        }
        const s = await capped(host.runParametric(id, waitMs(a)), "run_parametric_study");
        const out: ToolResult = { ok: s.status !== "failed", ...brief(s) };
        if (s.status === "failed") out.error = String(s.message ?? "the study failed");
        if (s.pareto) {
          out.baseline = s.baseline ? paretoRows([s.baseline])[0] : undefined;
          out.pareto = paretoRows(s.pareto);
          out.presets = s.presets;
          out.sensitivity = s.sensitivity;
          out.recommendation = summarySentence(s);
        }
        return out;
      },
    },
    {
      name: "list_parametric_candidates",
      description:
        "Read the parametric inverse study's Pareto frontier (ordered from slider_t 0 to 1), presets (lightest, balanced, cheapest, stiffest, strongest), baseline comparison, and parameter sensitivity ranking. Waits up to wait_s while running. " +
        'Example: {"study_id": "ps1a2b3c4d5e"}',
      parameters: o({ study_id: STUDY_ID, wait_s: WAIT }, ["study_id"]),
      example: { study_id: "ps1a2b3c4d5e" },
      async run(args) {
        const a = args as { study_id: string; wait_s?: number };
        const s = await done(a.study_id, waitMs(a));
        if (s.status === "failed") return { ok: false, error: String(s.message ?? "the study failed"), ...brief(s) };
        if (!s.pareto) return { ok: true, ...brief(s), pareto: [] };
        return {
          ok: true,
          ...brief(s),
          wall_ms: s.wall_ms,
          has_strict_feasible: s.has_strict_feasible,
          rebuild_failed_count: s.rebuild_failed_count,
          baseline: s.baseline ? paretoRows([s.baseline])[0] : undefined,
          pareto: paretoRows(s.pareto),
          presets: s.presets,
          sensitivity: s.sensitivity,
          recommendation: summarySentence(s),
        };
      },
    },
    {
      name: "compare_parametric_candidates",
      description:
        "Side-by-side comparison of 2–6 parametric candidates (accepts candidate ids like \"p7\", \"base\", or preset names like \"lightest\", \"balanced\", \"cheapest\", \"stiffest\"), showing exact parameter diffs and Δ mass, Δ cost, Δ safety factor, Δ deflection. " +
        'Example: {"study_id": "ps1a2b3c4d5e", "candidates": ["base", "lightest", "balanced", "cheapest"]}',
      parameters: o(
        {
          study_id: STUDY_ID,
          candidates: { type: "array", items: { type: "string", minLength: 1 }, minItems: 2, maxItems: 6, description: "Candidate ids or preset names" },
        },
        ["study_id", "candidates"],
      ),
      example: { study_id: "ps1a2b3c4d5e", candidates: ["base", "lightest", "balanced", "cheapest"] },
      async run(args) {
        const a = args as { study_id: string; candidates: string[] };
        const s = await done(a.study_id, 0);
        const pool = s.all_points ?? s.pareto;
        if (!pool?.length) return { ok: false, error: `Study ${a.study_id} is ${s.status}: no candidates yet.` };
        const resolved = a.candidates.map((raw) => ({ raw, id: resolveCandidateId(s, raw) }));
        const picked = resolved.map((r) => pool.find((c) => c.id === r.id));
        const missing = resolved.filter((_, i) => !picked[i]).map((r) => r.raw);
        if (missing.length) {
          return { ok: false, error: `No candidate ${missing.join(", ")}; available Pareto ids: ${(s.pareto ?? []).map((p) => p.id).join(", ")}` };
        }
        const cs = picked as ParametricCandidate[];
        const ref = cs[0];
        const rows = paretoRows(cs).map((r, i) => ({
          ...r,
          delta_vs_first_mass_g: Math.round((cs[i].mass_g - ref.mass_g) * 100) / 100,
          delta_vs_first_cost_usd: Math.round((cs[i].unit_cost_usd - ref.unit_cost_usd) * 100) / 100,
          ...(cs[i].safety_factor != null && ref.safety_factor != null
            ? { delta_vs_first_sf: Math.round((cs[i].safety_factor! - ref.safety_factor!) * 100) / 100 }
            : {}),
        }));
        return { ok: true, study_id: a.study_id, presets: s.presets, compared: rows };
      },
    },
    {
      name: "apply_parametric_candidate",
      description:
        "Apply a winning Pareto candidate's exact parameter values directly back to the Component's live editable feature tree (mode \"variables\", default — one atomic undo step, 100% real B-rep!) or save them as a named Configuration in the Design Table (mode \"configuration\"). Accepts a candidate id (\"p12\") or preset name (\"balanced\", \"lightest\", \"cheapest\", \"stiffest\"). " +
        'Example: {"study_id": "ps1a2b3c4d5e", "candidate": "balanced", "mode": "variables"}',
      parameters: o(
        {
          study_id: STUDY_ID,
          candidate: CANDIDATE,
          mode: { type: "string", enum: ["variables", "configuration"], description: "variables (default: update live feature tree in 1 undo step) or configuration (save named row in Design Table)" },
          name: str("Configuration name when mode is configuration (e.g. \"Pareto Lightest\")"),
        },
        ["study_id", "candidate"],
      ),
      example: { study_id: "ps1a2b3c4d5e", candidate: "balanced", mode: "variables" },
      mutates: true,
      async run(args) {
        const a = args as { study_id: string; candidate: string; mode?: "variables" | "configuration"; name?: string };
        const s = await done(a.study_id, 0);
        const cid = resolveCandidateId(s, a.candidate);
        const r = await capped(host.applyParametric(a.study_id, cid, { mode: a.mode, name: a.name }), "apply_parametric_candidate");
        return { ok: true, ...r };
      },
    },
  ];
}
