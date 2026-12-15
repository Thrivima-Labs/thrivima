/**
 * Generative design as agent tools: create_gen_study, run_gen_study,
 * list_gen_candidates, compare_gen_candidates, apply_gen_candidate,
 * export_gen_candidate, explain_gen_candidate. The study runs on the server
 * (gc-gen behind services/gc-server api/gen.rs); these tools only plan,
 * poll, read and apply. Every call returns within GEN_CALL_CAP_MS: a study
 * that is still running answers with its progress and the solves it has
 * used, never a hang.
 *
 * The host knows the document (and branch); the MCP server adds document_id
 * to each schema, the app's Assistant uses the open document.
 */
import type { ToolDef, ToolResult } from "../engine";
import type { JsonSchema } from "../schema";
import { recommend } from "../verdict";

/** No tool call may take longer than this. */
export const GEN_CALL_CAP_MS = 60_000;
/** Longest a tool waits on the server for a running study. */
export const GEN_MAX_WAIT_S = 45;

export type GenStatus = Record<string, unknown> & {
  study_id: string;
  status: "planned" | "queued" | "running" | "done" | "failed" | "cancelled";
  candidates?: GenCandidate[];
};

export type GenCandidate = Record<string, unknown> & {
  id: string;
  rank: number;
  algorithm: string;
  mass_g: number;
  safety_factor: number;
  target_safety_factor: number;
  safe: boolean;
  flags: string[];
  rejected: boolean;
  watertight: boolean;
  triangles: number;
};

export interface GenHost {
  /** Plan a study on a Component tab (server: POST …/gen/studies). */
  createStudy(body: Record<string, unknown>): Promise<GenStatus>;
  /** Start it (or join the run) and wait up to `waitMs` for it to finish. */
  run(studyId: string, waitMs: number): Promise<GenStatus>;
  /** Status, waiting up to `waitMs` while it runs; `full` adds traces and every number. */
  status(studyId: string, waitMs: number, full?: boolean): Promise<GenStatus>;
  explain(studyId: string, candidate: string): Promise<{ explanation: string; candidate: GenCandidate; trace: Record<string, unknown> }>;
  /** Apply as a new tab with a mesh body: one undo step. */
  apply(studyId: string, candidate: string, name?: string): Promise<Record<string, unknown>>;
  /** The candidate's binary STL. */
  stl(studyId: string, candidate: string): Promise<{ bytes: Uint8Array; filename?: string }>;
  /** Writes a file and returns where it went (the MCP server's machine); absent in the app. */
  writeFile?(path: string, bytes: Uint8Array): string;
  /** The app: hands the file to the browser as a download. */
  download?(bytes: Uint8Array, name: string): void;
  /** Tests make waiting instant. */
  sleep?(ms: number): Promise<void>;
}

export const o = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });
export const str = (description: string, extra: Partial<JsonSchema> = {}): JsonSchema => ({ type: "string", minLength: 1, description, ...extra });
export const num = (description: string, extra: Partial<JsonSchema> = {}): JsonSchema => ({ type: "number", description, ...extra });
export const refs = (description: string, min = 1): JsonSchema => ({ type: "array", items: { type: "string", minLength: 1 }, minItems: min, description });

const STUDY_ID = str("Study id from create_gen_study or run_gen_study (\"gs…\")");
const CANDIDATE = str("Candidate id from list_gen_candidates (\"c1\", \"c2\", …)");
export const WAIT: JsonSchema = num(`Seconds to wait for a running study before answering with progress (0–${GEN_MAX_WAIT_S}, default 40)`, { minimum: 0, maximum: GEN_MAX_WAIT_S });
const ALGOS = ["simp", "bimodal", "lattice", "ga"];
const MATERIALS = ["PLA", "PETG", "ABS", "ASA", "PA-CF", "aluminium"];

export const LOAD: JsonSchema = o(
  {
    faces: refs("Face refs the force acts on (\"face:…\"; spread over them)"),
    force_n: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: "Force vector in N, e.g. [0, 0, -50] for 50 N down" },
    magnitude_n: num("Force magnitude in N (with direction instead of force_n)", { exclusiveMinimum: 0 }),
    direction: str("Direction of magnitude_n: +x, -x, +y, -y, +z or -z"),
  },
  ["faces"],
);

const STUDY_PROPS: Record<string, JsonSchema> = {
  tab: str("Component tab id or name holding the part; default the first Component"),
  body: str("Part to lighten (\"body:<id>\", id or name), also the design space. Default: the first solid"),
  fixtures: refs("Faces that are bolted or clamped (fixed in all directions), e.g. the screw-hole faces"),
  loads: { type: "array", items: LOAD, minItems: 1, description: "Loads: faces and a force in N" },
  keep: { type: "array", items: o({ faces: refs("Faces whose surrounding material must survive (bosses, mating faces)"), wall_mm: num("Wall kept around them, mm (default 3)", { minimum: 0, maximum: 50 }) }, ["faces"]), description: "Material that must not be removed; losing any is a hard fail" },
  keep_bodies: refs("Bodies whose volume must stay solid", 0),
  avoid_bodies: refs("Bodies no material may enter (clearance for bought parts)", 0),
  symmetry: { type: "array", items: o({ axis: { type: "string", enum: ["x", "y", "z"], description: "The mirror plane's normal" }, position_mm: num("Plane position along that axis, mm") }, ["axis", "position_mm"]), description: "Mirror planes: the result is made exactly symmetric about them" },
  material: { type: "string", enum: MATERIALS, description: "Sets density, stiffness and layer strengths. Default PETG" },
  target_safety_factor: num("Safety factor every recommended candidate must reach (layer criterion), default 2", { exclusiveMinimum: 0, maximum: 20 }),
  mass_reduction_pct: num("\"40 % lighter\" = 40: target mass = (1 − 0.40) × the part's mass. Default 40", { minimum: 0, maximum: 95 }),
  target_mass_g: num("Target mass in g instead of a reduction", { exclusiveMinimum: 0 }),
  algorithms: { type: "array", items: { type: "string", enum: ALGOS }, minItems: 1, description: "simp: topology (SIMP + optimality criteria); bimodal: 0/1 update with a perimeter term; lattice: graded gyroid/Schwarz-P/honeycomb/octet fill; ga: genetic search over ribs, pads, boss walls, Nelder-Mead polish. Default all four" },
  element_mm: num("Voxel size, mm. Default: about 14,000 elements. Smaller: finer, slower", { exclusiveMinimum: 0 }),
  max_elements: { type: "integer", minimum: 100, maximum: 200000, description: "Refuse a design space with more elements (default 40,000)" },
  max_solves: { type: "integer", minimum: 10, maximum: 5000, description: "Refuse a study planning more structural solves (default 1500)" },
  min_member_mm: num("Thinnest printable member, mm (default 0.8 = 2 × 0.4 mm nozzle)", { minimum: 0, maximum: 20 }),
  overhang_deg: num("Overhang limit, degrees from vertical (default 45)", { minimum: 0, maximum: 89 }),
  build_volume_mm: { type: "array", items: { type: "number", exclusiveMinimum: 0 }, minItems: 3, maxItems: 3, description: "Printer envelope x, y, z in mm (default [340, 320, 340])" },
  seed: { type: "integer", minimum: 0, description: "Random seed of the genetic search (same seed, same result)" },
  candidates: { type: "integer", minimum: 6, maximum: 12, description: "How many ranked candidates to keep (6–12, default 8)" },
};

/** Arguments of create_gen_study → the server's request body. */
export function studyBody(a: Record<string, unknown>): Record<string, unknown> {
  const rules: Record<string, unknown> = {};
  if (a.min_member_mm !== undefined) rules.min_member_mm = a.min_member_mm;
  if (a.overhang_deg !== undefined) rules.overhang_deg = a.overhang_deg;
  if (a.build_volume_mm !== undefined) rules.build_volume = a.build_volume_mm;
  const body: Record<string, unknown> = {};
  for (const k of ["tab", "body", "fixtures", "loads", "keep", "keep_bodies", "avoid_bodies", "symmetry", "material", "target_safety_factor", "mass_reduction_pct", "target_mass_g", "algorithms", "element_mm", "max_elements", "seed", "candidates"]) {
    if (a[k] !== undefined) body[k] = a[k];
  }
  if (a.max_solves !== undefined) body.max_evals = a.max_solves;
  if (Object.keys(rules).length) {
    body.rules = { min_member_mm: 0.8, overhang_deg: 45, overhang_area_frac: 0.05, build_dir: [0, 0, 1], build_volume: [340, 320, 340], auto_orient: true, ...rules };
  }
  return body;
}

const EXAMPLE_STUDY = {
  tab: "Bracket",
  fixtures: ["face:<hole 1 face>", "face:<hole 2 face>"],
  loads: [{ faces: ["face:<load hole face>"], force_n: [0, 0, -50] }],
  keep: [{ faces: ["face:<hole 1 face>", "face:<hole 2 face>", "face:<load hole face>"], wall_mm: 3 }],
  material: "PETG",
  target_safety_factor: 2,
  mass_reduction_pct: 40,
};

export const waitMs = (a: { wait_s?: number }) => Math.round(1000 * Math.min(GEN_MAX_WAIT_S, Math.max(0, a.wait_s ?? 40)));

/** Never longer than the cap, whatever the server does. */
export async function capped<T>(p: Promise<T>, what: string, again = "list_gen_candidates"): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cap = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took longer than ${GEN_CALL_CAP_MS / 1000} s; the study keeps running on the server: ask again with ${again}`)), GEN_CALL_CAP_MS - 2000);
  });
  try {
    return await Promise.race([p, cap]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function brief(s: GenStatus): Record<string, unknown> {
  const v = (s.voxels ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {
    study_id: s.study_id,
    status: s.status,
    ...(s.message ? { message: s.message } : {}),
    phase: s.phase,
    progress_pct: Math.round(100 * Number(s.progress ?? 0)),
    solves_used: s.solves_used,
    planned_solves: s.planned_solves,
    max_solves: s.max_solves,
    elapsed_s: s.elapsed_ms != null ? Math.round(Number(s.elapsed_ms) / 100) / 10 : null,
    material: s.material,
    source_mass_g: s.source_mass_g,
    target_mass_g: s.target_mass_g,
    target_safety_factor: s.target_safety_factor,
    elements: v.elements,
    design_elements: v.design_elements,
    keep_elements: v.keep_elements,
    element_mm: v.element_mm,
  };
  if (s.status === "running" || s.status === "queued") {
    out.next = "Still running: call list_gen_candidates with this study_id to wait for the ranked candidates.";
  }
  return out;
}

function table(cs: GenCandidate[]): Record<string, unknown>[] {
  return cs.map((c) => ({
    id: c.id,
    rank: c.rank,
    algorithm: c.algorithm,
    mass_g: c.mass_g,
    volume_mm3: c.volume_mm3,
    ...(c.target_mass_g != null ? { target_mass_g: c.target_mass_g, mass_error_pct: c.mass_error_pct } : {}),
    safety_factor: c.safety_factor,
    safe: c.safe,
    printable: c.printable,
    flags: c.flags,
    orientation: c.orientation,
    thinnest_member_mm: c.thinnest_member_mm,
    overhang_pct: c.overhang_pct,
    watertight: c.watertight,
    triangles: c.triangles,
    keep_removed_elements: c.keep_removed_elements,
    solves: c.solves,
    iterations: c.iterations,
    rejected: c.rejected,
  }));
}

function recommendation(cs: GenCandidate[]): string {
  const best = cs.find((c) => !c.rejected);
  if (!best) return "No candidate can be applied: every one is rejected.";
  const sf = `safety factor ${best.safety_factor.toFixed(2)} (target ${best.target_safety_factor})`;
  if (!best.safe) return `No candidate reaches the safety target; the best is ${best.id} at ${sf}: do not treat it as safe.`;
  const flags = best.flags.length ? ` Flags: ${best.flags.join("; ")}.` : " It passes every print check.";
  return `${best.id} (${best.algorithm}) ranks first: ${best.mass_g.toFixed(1)} g, ${sf}.${flags}`;
}

/** Edges used by exactly two triangles after welding identical vertices: the STL is closed. */
export function stlCheck(bytes: Uint8Array): { triangles: number; watertight: boolean; bad_edges: number; volume_mm3: number } {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = bytes.byteLength >= 84 ? dv.getUint32(80, true) : 0;
  if (bytes.byteLength < 84 + 50 * n) return { triangles: 0, watertight: false, bad_edges: -1, volume_mm3: 0 };
  const ids = new Map<string, number>();
  const id = (o: number) => {
    const k = `${dv.getUint32(o, true)},${dv.getUint32(o + 4, true)},${dv.getUint32(o + 8, true)}`;
    let v = ids.get(k);
    if (v === undefined) ids.set(k, (v = ids.size));
    return v;
  };
  const edges = new Map<string, number>();
  let vol = 0;
  for (let t = 0; t < n; t++) {
    const b = 84 + 50 * t + 12;
    const v = [id(b), id(b + 12), id(b + 24)];
    const p = [0, 1, 2].map((k) => [dv.getFloat32(b + 12 * k, true), dv.getFloat32(b + 12 * k + 4, true), dv.getFloat32(b + 12 * k + 8, true)]);
    vol += (p[0][0] * (p[1][1] * p[2][2] - p[1][2] * p[2][1]) - p[0][1] * (p[1][0] * p[2][2] - p[1][2] * p[2][0]) + p[0][2] * (p[1][0] * p[2][1] - p[1][1] * p[2][0])) / 6;
    for (let e = 0; e < 3; e++) {
      const a = v[e], c = v[(e + 1) % 3];
      const k = a < c ? `${a},${c}` : `${c},${a}`;
      edges.set(k, (edges.get(k) ?? 0) + 1);
    }
  }
  let bad = 0;
  for (const c of edges.values()) if (c !== 2) bad++;
  return { triangles: n, watertight: n > 0 && bad === 0, bad_edges: bad, volume_mm3: vol };
}

export function genTools(host: GenHost): ToolDef[] {
  const create = async (a: Record<string, unknown>): Promise<GenStatus> => capped(host.createStudy(studyBody(a)), "create_gen_study");
  const done = async (id: string, wait: number): Promise<GenStatus> => capped(host.status(id, wait), "list_gen_candidates");
  return [
    {
      name: "create_gen_study",
      description:
        "Plan a generative-design study: the part's body is the design space; fixtures are bolted faces; loads are faces with a force in N; keep: faces whose surrounding material must survive (screw bosses, mating faces). Refuses, with the numbers, a voxel count over max_elements or planned solves over max_solves. Nothing runs yet and the document is not changed: call run_gen_study with the study_id. Face refs: find_faces / list_faces. " +
        `Example: ${JSON.stringify(EXAMPLE_STUDY)}`,
      parameters: o(STUDY_PROPS, ["fixtures", "loads"]),
      example: EXAMPLE_STUDY,
      async run(args) {
        const s = await create(args);
        return { ok: true, ...brief(s), algorithms: s.algorithms, next: `Run it: run_gen_study {"study_id": "${s.study_id}"}` };
      },
    },
    {
      name: "run_gen_study",
      description:
        "Run a planned study, or plan and run in one call (give the create_gen_study arguments instead of study_id). A study longer than wait_s keeps running on the server; this answers with its progress, solves used and study_id (then call list_gen_candidates). A design space over the element cap is refused with its element count. " +
        'Example: {"study_id": "gs1a2b3c4d5e", "wait_s": 40}',
      parameters: o({ study_id: STUDY_ID, wait_s: WAIT, ...STUDY_PROPS }),
      example: { study_id: "gs1a2b3c4d5e", wait_s: 40 },
      async run(args) {
        const a = args as { study_id?: string; wait_s?: number };
        let id = a.study_id;
        if (!id) {
          if (!args.fixtures || !args.loads) return { ok: false, error: "Give study_id, or the study (fixtures and loads at least) to plan and run it now." };
          id = (await create(args)).study_id;
        }
        const s = await capped(host.run(id, waitMs(a)), "run_gen_study");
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
      name: "list_gen_candidates",
      description:
        "The ranked candidates with their numbers: mass in g (and error against the target mass), safety factor against the target (layer criterion), print flags with numbers (thinnest member, overhang area, build volume), triangles and watertightness, algorithm and its cost in solves. Ranking: safe before unsafe, printable before flagged, then lighter; rejected (a keep-out lost material) last. Waits up to wait_s while it runs. " +
        'Example: {"study_id": "gs1a2b3c4d5e"}',
      parameters: o({ study_id: STUDY_ID, wait_s: WAIT }, ["study_id"]),
      example: { study_id: "gs1a2b3c4d5e" },
      async run(args) {
        const a = args as { study_id: string; wait_s?: number };
        const s = await done(a.study_id, waitMs(a));
        if (s.status === "failed") return { ok: false, error: String(s.message ?? "the study failed"), ...brief(s) };
        if (!s.candidates) return { ok: true, ...brief(s), candidates: [] };
        return { ok: true, ...brief(s), eval_calls: s.eval_calls, wall_ms: s.wall_ms, candidates: table(s.candidates), recommendation: `${recommend(s.candidates).text} ${recommendation(s.candidates)}`, lattice_recommendation: s.lattice_recommendation };
      },
    },
    {
      name: "compare_gen_candidates",
      description:
        "Side-by-side numbers for two to six candidates: mass, safety factor, flags, orientation, thinnest member, overhang, solves; and the differences against the first one listed (Δ g and Δ safety factor). " +
        'Example: {"study_id": "gs1a2b3c4d5e", "candidates": ["c1", "c3"]}',
      parameters: o({ study_id: STUDY_ID, candidates: { type: "array", items: { type: "string", minLength: 1 }, minItems: 2, maxItems: 6, description: "Candidate ids to compare" } }, ["study_id", "candidates"]),
      example: { study_id: "gs1a2b3c4d5e", candidates: ["c1", "c3"] },
      async run(args) {
        const a = args as { study_id: string; candidates: string[] };
        const s = await done(a.study_id, 0);
        if (!s.candidates) return { ok: false, error: `Study ${a.study_id} is ${s.status}: no candidates yet.` };
        const pick = a.candidates.map((id) => s.candidates!.find((c) => c.id === id));
        const missing = a.candidates.filter((_, i) => !pick[i]);
        if (missing.length) return { ok: false, error: `No candidate ${missing.join(", ")}; this study has ${s.candidates.map((c) => c.id).join(", ")}.` };
        const cs = pick as GenCandidate[];
        const base = cs[0];
        const rows = table(cs).map((r, i) => ({ ...r, delta_mass_g: Math.round((cs[i].mass_g - base.mass_g) * 100) / 100, delta_safety_factor: Math.round((cs[i].safety_factor - base.safety_factor) * 100) / 100 }));
        const lightestSafe = cs.filter((c) => c.safe && !c.rejected).sort((x, y) => x.mass_g - y.mass_g)[0];
        return { ok: true, study_id: a.study_id, compared: rows, lightest_safe: lightestSafe ? `${lightestSafe.id}: ${lightestSafe.mass_g.toFixed(1)} g at safety factor ${lightestSafe.safety_factor.toFixed(2)}` : "none of these reaches the safety target" };
      },
    },
    {
      name: "apply_gen_candidate",
      description:
        "Add a candidate as a new Component tab holding a mesh body (faceted, from the study's watertight mesh; not a fitted B-rep). The source part is not changed; one undo removes the tab. A rejected candidate cannot be applied. Reports the added mass and safety factor. " +
        'Example: {"study_id": "gs1a2b3c4d5e", "candidate": "c1"}',
      parameters: o({ study_id: STUDY_ID, candidate: CANDIDATE, name: str("Name of the new tab (default \"Generated <id> (<algorithm>)\")") }, ["study_id", "candidate"]),
      example: { study_id: "gs1a2b3c4d5e", candidate: "c1" },
      mutates: true,
      async run(args) {
        const a = args as { study_id: string; candidate: string; name?: string };
        const r = await capped(host.apply(a.study_id, a.candidate, a.name), "apply_gen_candidate");
        return { ok: true, ...r };
      },
    },
    {
      name: "export_gen_candidate",
      description:
        "Write a candidate's mesh as binary STL (mm) for slicing, then re-read and check the file: triangles, every edge shared by exactly two (watertight), enclosed volume and its mass in the study's material against the candidate's. " +
        'Example: {"study_id": "gs1a2b3c4d5e", "candidate": "c1", "path": "~/prints/bracket-c1.stl"}',
      parameters: o({ study_id: STUDY_ID, candidate: CANDIDATE, path: str("Where to write the .stl (the MCP server's machine); in the app the file downloads instead") }, ["study_id", "candidate"]),
      example: { study_id: "gs1a2b3c4d5e", candidate: "c1", path: "~/prints/bracket-c1.stl" },
      async run(args) {
        const a = args as { study_id: string; candidate: string; path?: string };
        const [file, s] = await capped(Promise.all([host.stl(a.study_id, a.candidate), done(a.study_id, 0)]), "export_gen_candidate");
        const c = s.candidates?.find((x) => x.id === a.candidate);
        const check = stlCheck(file.bytes);
        const density = Number((s as { density_g_cm3?: number }).density_g_cm3 ?? NaN);
        const massFromFile = Number.isFinite(density) ? (check.volume_mm3 * density) / 1000 : c ? (check.volume_mm3 / Number(c.volume_mm3 ?? check.volume_mm3)) * c.mass_g : NaN;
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
        };
      },
    },
    {
      name: "explain_gen_candidate",
      description:
        "Why a candidate looks and ranks as it does, in plain language with numbers: its algorithm, trace (iterations, converged or why not, objective first → last, solves, seconds), mass against target, safety factor and where governed, print numbers, keep-outs, and why it outranks or trails the others. " +
        'Example: {"study_id": "gs1a2b3c4d5e", "candidate": "c1"}',
      parameters: o({ study_id: STUDY_ID, candidate: CANDIDATE }, ["study_id", "candidate"]),
      example: { study_id: "gs1a2b3c4d5e", candidate: "c1" },
      async run(args) {
        const a = args as { study_id: string; candidate: string };
        const r = await capped(host.explain(a.study_id, a.candidate), "explain_gen_candidate");
        const t = r.trace as { objective?: number[] };
        return { ok: true, explanation: r.explanation, candidate: r.candidate, trace: { ...r.trace, objective: (t.objective ?? []).map((v) => Math.round(v * 1e4) / 1e4) } };
      },
    },
  ];
}
