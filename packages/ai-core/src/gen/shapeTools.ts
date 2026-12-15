/**
 * Shape studies as agent tools: create_shape_study, run_shape_study,
 * list_shape_candidates, compare_shape_candidates, apply_shape_candidate,
 * export_shape_candidate. A shape study bends the real solid with a lattice
 * of handles (the deform feature's body cage) until it is as light as it can
 * be at the target safety factor; every candidate is a B-rep analysed by
 * gc-fea, and applying one adds a tab whose history is the source's features
 * plus one deform feature (editable afterwards). The study runs on the
 * server (services/gc-server api/gen_shape.rs); these tools plan, poll, read
 * and apply, and every call returns within GEN_CALL_CAP_MS.
 */
import type { ToolDef, ToolResult } from "../engine";
import type { JsonSchema } from "../schema";
import { recommend } from "../verdict";
import { capped as cap, LOAD, num, o, refs, stlCheck, str, WAIT, waitMs } from "./tools";

const capped = <T>(p: Promise<T>, what: string) => cap(p, what, "list_shape_candidates");
const int = (description: string, minimum: number, maximum: number): JsonSchema => ({ type: "integer", minimum, maximum, description });

export type ShapeStatus = Record<string, unknown> & {
  study_id: string;
  status: "planned" | "queued" | "running" | "done" | "failed" | "cancelled";
  candidates?: ShapeCandidate[];
};

export type ShapeCandidate = Record<string, unknown> & {
  id: string;
  rank: number;
  algorithm: string;
  kind: "solid";
  mass_g: number;
  mass_reduction_pct: number;
  safety_factor: number;
  safety_factor_at_mm: number[];
  target_safety_factor: number;
  safe: boolean;
  rejected: boolean;
  stl_triangles: number;
  solid: { valid: boolean };
  flags: string[];
};

export interface ShapeHost {
  createShapeStudy(body: Record<string, unknown>): Promise<ShapeStatus>;
  runShape(studyId: string, waitMs: number): Promise<ShapeStatus>;
  shapeStatus(studyId: string, waitMs: number, full?: boolean): Promise<ShapeStatus>;
  /** A new tab: the source's features + one deform feature (one undo step). */
  applyShape(studyId: string, candidate: string, name?: string): Promise<Record<string, unknown>>;
  shapeStl(studyId: string, candidate: string): Promise<{ bytes: Uint8Array; filename?: string }>;
  writeFile?(path: string, bytes: Uint8Array): string;
  download?(bytes: Uint8Array, name: string): void;
}

const STUDY_ID = str("Shape study id from create_shape_study (\"ss…\")");
const CANDIDATE = str("Candidate id from list_shape_candidates (\"c1\", \"c2\", …)");

const PROPS: Record<string, JsonSchema> = {
  tab: str("Component tab id or name holding the part; default the first Component"),
  body: str("The part to lighten (\"body:<id>\", id or name); default the part the fixture faces are on"),
  fixtures: refs("Faces that are bolted or clamped (fixed). They are pinned: the deformation leaves them exactly where they are (0.000 mm)"),
  loads: { type: "array", items: LOAD, minItems: 1, description: "Loads: faces and a force in N" },
  keep: refs("Keep-out faces (mating faces, bosses): pinned like fixtures", 0),
  pin_loads: { type: "boolean", description: "Pin the loaded faces too (default true: what pushes on them is not moving)" },
  material: { type: "string", enum: ["PLA", "PETG", "ABS", "ASA", "PA", "resin", "al6061", "steel1018"], description: "Material (gc-fea library: density, stiffness, layer strengths). Default PETG" },
  target_safety_factor: num("Safety factor every candidate must reach (gc-fea's print criterion), default 2", { exclusiveMinimum: 0, maximum: 50 }),
  mass_reduction_pct: num("A mass target instead of \"as light as possible\": percent lighter than the source (within 1 %)", { minimum: 0, maximum: 90 }),
  lattice: { type: "array", items: { type: "integer", minimum: 2, maximum: 4 }, minItems: 3, maxItems: 3, description: "Handles per axis [nx, ny, nz], 2–4 each (default [3, 3, 3])" },
  max_move_mm: num("Bound on each handle's offset per axis, mm (default 12 % of the bounding-box diagonal)", { exclusiveMinimum: 0 }),
  symmetry: { description: "\"auto\" (default: the part's largest mirror plane, detected), \"none\", \"x\"/\"y\"/\"z\" (the plane's normal, through the middle), or {axis, position_mm}" },
  element_mm: num("FEA element size per candidate, mm (default: about 30,000 tetrahedra)", { exclusiveMinimum: 0 }),
  seed: { type: "integer", minimum: 0, description: "CMA-ES seed (same seed, same offsets bit for bit)" },
  max_solves: int("Refuse a study that plans more solves than this (default 600)", 10, 3000),
  generations: int("CMA-ES generations (default 16)", 1, 200),
  nm_evals: int("Nelder–Mead polish evaluations (default 60)", 0, 400),
  lambda_f: num("Fairness weight λ_f on Σ‖o_i − mean(neighbours)‖² (offsets as fractions of the bound), default 0.02", { minimum: 0 }),
};

const EXAMPLE = {
  tab: "Bracket",
  fixtures: ["face:<screw hole 1>", "face:<screw hole 2>"],
  loads: [{ faces: ["face:<load hole>"], force_n: [0, 0, -50] }],
  material: "PETG",
  target_safety_factor: 2,
};

export function shapeBody(a: Record<string, unknown>): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const k of Object.keys(PROPS)) if (a[k] !== undefined) body[k] = a[k];
  return body;
}

function brief(s: ShapeStatus): Record<string, unknown> {
  const out: Record<string, unknown> = {
    study_id: s.study_id,
    kind: "shape",
    status: s.status,
    ...(s.message ? { message: s.message } : {}),
    phase: s.phase,
    progress_pct: Math.round(100 * Number(s.progress ?? 0)),
    solves_used: s.solves_used,
    planned_solves: s.planned_solves,
    max_solves: s.max_solves,
    elapsed_s: s.elapsed_ms != null ? Math.round(Number(s.elapsed_ms) / 100) / 10 : null,
    source_mass_g: s.source_mass_g,
    target_safety_factor: s.target_safety_factor,
    variables: s.variables,
    cage: s.cage,
    max_move_mm: s.max_move_mm,
    symmetry: s.symmetry,
    pinned_handles: s.pinned_handles,
    element_mm: s.element_mm,
  };
  if (s.status === "running" || s.status === "queued") out.next = "Still running: call list_shape_candidates with this study_id to wait for the candidates.";
  return out;
}

function table(cs: ShapeCandidate[]): Record<string, unknown>[] {
  return cs.map((c) => ({
    id: c.id,
    rank: c.rank,
    algorithm: c.algorithm,
    kind: c.kind,
    mass_g: c.mass_g,
    mass_reduction_pct: c.mass_reduction_pct,
    safety_factor: c.safety_factor,
    safety_factor_at_mm: c.safety_factor_at_mm,
    governing: c.governing,
    safe: c.safe,
    feasible: c.feasible,
    max_move_mm: c.max_move_mm,
    stl_triangles: c.stl_triangles,
    dihedral: c.dihedral,
    solid_valid: c.solid?.valid,
    pinned_move_mm: c.pinned_move_mm,
    thinnest_member_mm: c.thinnest_member_mm,
    overhang_pct: c.overhang_pct,
    fairness: c.fairness,
    flags: c.flags,
    rejected: c.rejected,
  }));
}

function recommendation(cs: ShapeCandidate[]): string {
  const best = cs.find((c) => !c.rejected);
  if (!best) return "No candidate can be applied: every one is rejected.";
  const sf = `safety factor ${best.safety_factor.toFixed(2)} at (${best.safety_factor_at_mm.map((v) => v.toFixed(0)).join(", ")}) mm (target ${best.target_safety_factor})`;
  if (!best.safe) return `No candidate reaches the safety target; the best is ${best.id} at ${sf}: do not treat it as safe.`;
  return `${best.id} (${best.algorithm}) ranks first: ${best.mass_g.toFixed(1)} g, ${best.mass_reduction_pct.toFixed(1)} % lighter, ${sf}; a solid (${best.solid.valid ? "valid" : "INVALID"}), STL ${best.stl_triangles} triangles.${best.flags.length ? ` Flags: ${best.flags.join("; ")}.` : ""}`;
}

export function shapeTools(host: ShapeHost): ToolDef[] {
  const create = (a: Record<string, unknown>) => capped(host.createShapeStudy(shapeBody(a)), "create_shape_study");
  const done = (id: string, wait: number) => capped(host.shapeStatus(id, wait), "list_shape_candidates");
  return [
    {
      name: "create_shape_study",
      description:
        "Plan a shape study: lighten a part by bending its real solid with a lattice of handles (the deform feature's body cage) instead of carving voxels. Fixtures, loaded faces and keep faces are pinned (they move 0.000 mm). Symmetry defaults to the part's largest mirror plane. Refuses with the numbers: a plan over max_solves, a body the lattice cannot bend (a faceted mesh body), a pinned handle whose mirror is free. Nothing runs yet: call run_shape_study. Shape studies remove less mass than topology studies (create_gen_study) but give an editable solid. " +
        `Example: ${JSON.stringify(EXAMPLE)}`,
      parameters: o(PROPS, ["fixtures", "loads"]),
      example: EXAMPLE,
      async run(args) {
        const s = await create(args);
        return { ok: true, ...brief(s), planned_by_stage: s.planned_by_stage, why_these_algorithms: s.why_these_algorithms, next: `Run it: run_shape_study {"study_id": "${s.study_id}"}` };
      },
    },
    {
      name: "run_shape_study",
      description:
        "Run a planned shape study (stress-driven greedy pass, CMA-ES, Nelder–Mead polish), or plan and run one in a single call (give the create_shape_study arguments). Waits up to wait_s seconds; a longer study keeps running and this answers with its progress and solves used (then call list_shape_candidates). " +
        'Example: {"study_id": "ss1a2b3c4d5e", "wait_s": 40}',
      parameters: o({ study_id: STUDY_ID, wait_s: WAIT, ...PROPS }),
      example: { study_id: "ss1a2b3c4d5e", wait_s: 40 },
      async run(args) {
        const a = args as { study_id?: string; wait_s?: number };
        let id = a.study_id;
        if (!id) {
          if (!args.fixtures || !args.loads) return { ok: false, error: "Give study_id, or the study (fixtures and loads at least) to plan and run it now." };
          id = (await create(args)).study_id;
        }
        const s = await capped(host.runShape(id, waitMs(a)), "run_shape_study");
        const out: ToolResult = { ok: s.status !== "failed", ...brief(s) };
        if (s.status === "failed") out.error = String(s.message ?? "the study failed");
        if (s.candidates) {
          out.candidates = table(s.candidates);
          out.recommendation = `${recommend(s.candidates).text} ${recommendation(s.candidates)}`;
        }
        return out;
      },
    },
    {
      name: "list_shape_candidates",
      description:
        "The shape study's ranked candidates: mass in g (B-rep volume × density) and the reduction against the source, safety factor and where, the largest handle move, the exported STL's triangle count and dihedral angles, whether the solid is valid (one closed shell, no self-intersection), pinned-face movement (0.000 mm), fairness (λ_f and its term), and the CMA-ES σ trace. Waits up to wait_s while the study runs. " +
        'Example: {"study_id": "ss1a2b3c4d5e"}',
      parameters: o({ study_id: STUDY_ID, wait_s: WAIT }, ["study_id"]),
      example: { study_id: "ss1a2b3c4d5e" },
      async run(args) {
        const a = args as { study_id: string; wait_s?: number };
        const s = await done(a.study_id, waitMs(a));
        if (s.status === "failed") return { ok: false, error: String(s.message ?? "the study failed"), ...brief(s) };
        if (!s.candidates) return { ok: true, ...brief(s), candidates: [] };
        return { ok: true, ...brief(s), eval_calls: s.eval_calls, wall_ms: s.wall_ms, source_safety_factor: s.source_safety_factor, cma: s.cma, bound_checks: s.bound_checks, candidates: table(s.candidates), recommendation: `${recommend(s.candidates).text} ${recommendation(s.candidates)}` };
      },
    },
    {
      name: "compare_shape_candidates",
      description:
        "Side-by-side numbers for two to six shape candidates, with the differences against the first one listed (Δ g, Δ safety factor, Δ STL triangles). " +
        'Example: {"study_id": "ss1a2b3c4d5e", "candidates": ["c1", "c2"]}',
      parameters: o({ study_id: STUDY_ID, candidates: { type: "array", items: { type: "string", minLength: 1 }, minItems: 2, maxItems: 6, description: "Candidate ids" } }, ["study_id", "candidates"]),
      example: { study_id: "ss1a2b3c4d5e", candidates: ["c1", "c2"] },
      async run(args) {
        const a = args as { study_id: string; candidates: string[] };
        const s = await done(a.study_id, 0);
        if (!s.candidates) return { ok: false, error: `Study ${a.study_id} is ${s.status}: no candidates yet.` };
        const pick = a.candidates.map((id) => s.candidates!.find((c) => c.id === id));
        const missing = a.candidates.filter((_, i) => !pick[i]);
        if (missing.length) return { ok: false, error: `No candidate ${missing.join(", ")}; this study has ${s.candidates.map((c) => c.id).join(", ")}.` };
        const cs = pick as ShapeCandidate[];
        const b = cs[0];
        const rows = table(cs).map((r, i) => ({
          ...r,
          delta_mass_g: Math.round((cs[i].mass_g - b.mass_g) * 100) / 100,
          delta_safety_factor: Math.round((cs[i].safety_factor - b.safety_factor) * 100) / 100,
          delta_stl_triangles: cs[i].stl_triangles - b.stl_triangles,
        }));
        const lightest = cs.filter((c) => c.safe && !c.rejected).sort((x, y) => x.mass_g - y.mass_g)[0];
        return { ok: true, study_id: a.study_id, compared: rows, lightest_safe: lightest ? `${lightest.id}: ${lightest.mass_g.toFixed(1)} g at safety factor ${lightest.safety_factor.toFixed(2)}` : "none of these reaches the safety target" };
      },
    },
    {
      name: "apply_shape_candidate",
      description:
        "Add a shape candidate as a new Component tab: the source's features (same faces, same names) plus one deform feature carrying the winning lattice moves and pins — an editable solid, not a mesh. Also writes the study's fixtures and loads as the tab's FEA set-up, so run_fea reproduces the study's safety factor. The source tab is untouched; one undo removes the new tab. " +
        'Example: {"study_id": "ss1a2b3c4d5e", "candidate": "c1"}',
      parameters: o({ study_id: STUDY_ID, candidate: CANDIDATE, name: str("Name of the new tab (default \"Shape <id> (<mass> g)\")") }, ["study_id", "candidate"]),
      example: { study_id: "ss1a2b3c4d5e", candidate: "c1" },
      mutates: true,
      async run(args) {
        const a = args as { study_id: string; candidate: string; name?: string };
        const r = await capped(host.applyShape(a.study_id, a.candidate, a.name), "apply_shape_candidate");
        return { ok: true, ...r };
      },
    },
    {
      name: "export_shape_candidate",
      description:
        "Write a shape candidate as a binary STL (tessellated at 0.12 mm chord from the solid), then re-read the file: triangles, watertight (every edge in two triangles), volume and the mass it weighs, against the candidate's B-rep mass; plus the solid-validity result the server measured. " +
        'Example: {"study_id": "ss1a2b3c4d5e", "candidate": "c1", "path": "~/prints/bracket-shape-c1.stl"}',
      parameters: o({ study_id: STUDY_ID, candidate: CANDIDATE, path: str("Where to write the .stl (the MCP server's machine); in the app the file downloads instead") }, ["study_id", "candidate"]),
      example: { study_id: "ss1a2b3c4d5e", candidate: "c1", path: "~/prints/bracket-shape-c1.stl" },
      async run(args) {
        const a = args as { study_id: string; candidate: string; path?: string };
        const [file, s] = await capped(Promise.all([host.shapeStl(a.study_id, a.candidate), done(a.study_id, 0)]), "export_shape_candidate");
        const c = s.candidates?.find((x) => x.id === a.candidate);
        const check = stlCheck(file.bytes);
        const density = Number(s.density_g_cm3 ?? NaN);
        const massFromFile = (check.volume_mm3 * density) / 1000;
        const name = file.filename ?? `${a.study_id}-${a.candidate}.stl`;
        let where: Record<string, unknown>;
        if (a.path && host.writeFile) where = { path: host.writeFile(a.path, file.bytes) };
        else if (host.download) {
          host.download(file.bytes, name);
          where = { downloaded: name };
        } else return { ok: false, error: "This host cannot write files: give a path." };
        return {
          ok: true,
          ...where,
          bytes: file.bytes.byteLength,
          triangles: check.triangles,
          watertight: check.watertight,
          bad_edges: check.bad_edges,
          volume_mm3: Math.round(check.volume_mm3 * 10) / 10,
          mass_from_file_g: Math.round(massFromFile * 100) / 100,
          candidate_mass_g: c?.mass_g,
          mass_match_pct: c ? Math.round((10000 * (massFromFile - c.mass_g)) / c.mass_g) / 100 : null,
          solid: c?.solid,
          kind: "solid (STL tessellated from the B-rep)",
        };
      },
    },
  ];
}
