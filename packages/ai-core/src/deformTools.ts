/**
 * Free-form deform for agents (AI-native parity with the viewport's cage):
 *
 * - `inspect_face_uv`: whether a face can take a cage and why not, which way
 *   its u and v run in the world, every grid node with its indices, position
 *   and normal, and each border's neighbour and crease (G2 needs a tangent one);
 * - `deform`: add (or edit) a Deform feature with validated arguments and
 *   return the rebuild's report (faces_changed, max_deviation_mm, per-border
 *   tangent gaps, refit_ok, warnings); `dry_run` rebuilds with the feature
 *   on top on the server and reports the same numbers without saving.
 *
 * The parameter shape is the catalogue's `deform` (gc-core features.rs);
 * `buildDeformParams` is exported so the Component panel saves exactly
 * what an agent would.
 */
import type { ChangeInfo, ToolDef, ToolResult } from "./engine";
import type { JsonSchema } from "./schema";
import type { Document, Feature, Op, ParamValue, RegenView } from "./types";
import { partStudioTab } from "./pmi";

export interface DeformHost {
  doc(): Document;
  apply(op: Op, change: ChangeInfo): Promise<{ ok: true } | { ok: false; error: string }>;
  regenTab(tab: string, configuration?: string | null): Promise<RegenView | null>;
  orderKeyBetween(a: string | null, b: string | null): string;
  newId(prefix: string): string;
  /** POST …/analysis (face_uv, feature_status with preview ops). */
  analyze?(req: Record<string, unknown>): Promise<Record<string, unknown>>;
  readOnlyReason?(): string | null;
}

export const NEEDS_KERNEL_DEFORM = "Deform needs a Thrivima server (its geometry kernel); this session has none.";

export interface DeformMove {
  face?: number;
  u: number;
  v: number;
  dn?: number;
  xyz?: [number, number, number];
}
export interface LatticeMove {
  i: number;
  j: number;
  k: number;
  xyz: [number, number, number];
}
export interface DeformArgs {
  mode?: "face_cage" | "body_cage";
  faces?: string[];
  grid?: [number, number];
  moves?: DeformMove[];
  falloff_mm?: number;
  falloff_profile?: "cosine" | "cubic";
  continuity?: "g0" | "g1" | "g2";
  lock_border?: boolean;
  symmetry?: { plane: string } | string | null;
  lattice?: [number, number, number];
  lattice_moves?: LatticeMove[];
  refit_tolerance_mm?: number;
}

const XYZ: JsonSchema = { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 } as JsonSchema;
const INDEX: JsonSchema = { type: "integer", minimum: 0, maximum: 11 } as JsonSchema;
const MOVE: JsonSchema = {
  type: "object",
  properties: {
    face: { type: "integer", minimum: 0, description: "Index into faces (default 0)" },
    u: { ...INDEX, description: "Grid index along the face's u (0 … grid[0] − 1)" },
    v: { ...INDEX, description: "Grid index along the face's v (0 … grid[1] − 1)" },
    dn: { type: "number", description: "Move along the outward normal, mm (negative pushes in)" },
    xyz: { ...XYZ, description: "Move in world mm, [x, y, z]" },
  },
  required: ["u", "v"],
  additionalProperties: false,
} as JsonSchema;
const LATTICE_MOVE: JsonSchema = {
  type: "object",
  properties: {
    i: { type: "integer", minimum: 0, maximum: 5 },
    j: { type: "integer", minimum: 0, maximum: 5 },
    k: { type: "integer", minimum: 0, maximum: 5 },
    xyz: { ...XYZ, description: "Move in mm" },
  },
  required: ["i", "j", "k", "xyz"],
  additionalProperties: false,
} as JsonSchema;

export const DEFORM_PROPS: Record<string, JsonSchema> = {
  mode: { type: "string", enum: ["face_cage", "body_cage"], description: "face_cage (default): a cage on picked faces; body_cage: a lattice around the whole part" },
  faces: { type: "array", items: { type: "string", minLength: 1 }, description: 'face_cage: faces to push (find_faces; each four-sided, no holes: inspect_face_uv says). body_cage: any face of the part (optional with one part). Example: ["face:F1.end"]' },
  grid: { type: "array", items: { type: "integer", minimum: 2, maximum: 12 }, minItems: 2, maxItems: 2, description: "Cage points per side [u, v], 2–12 (default [4, 4]); the outer ring sits on the border" } as JsonSchema,
  moves: { type: "array", items: MOVE, description: 'Moved cage points, each with dn or xyz. Example: [{"u": 1, "v": 1, "dn": 5}, {"u": 2, "v": 1, "dn": 5}, {"u": 1, "v": 2, "xyz": [0, 0, 3]}]' } as JsonSchema,
  falloff_mm: { type: "number", minimum: 0, description: "Radius over which neighbouring points follow each move (default 0: only the listed points)" },
  falloff_profile: { type: "string", enum: ["cosine", "cubic"], description: "How the follow fades (default cosine)" },
  continuity: { type: "string", enum: ["g0", "g1", "g2"], description: "Border: g0 keeps it in place (may kink), g1 (default) keeps its angle, g2 also its curvature (needs a tangent neighbour, else built g1 with a warning)" },
  lock_border: { type: "boolean", description: "Default true: border points stay, only the face changes. false: border moves too and the neighbours stretch" },
  symmetry: { description: 'Mirror every move across a plane: {"plane": "plane:right"} (X = 0), a plane ref string, or null', anyOf: [{ type: "object", properties: { plane: { type: "string", minLength: 1 } }, required: ["plane"], additionalProperties: false }, { type: "string", minLength: 1 }, { type: "null" }] } as JsonSchema,
  lattice: { type: "array", items: { type: "integer", minimum: 2, maximum: 6 }, minItems: 3, maxItems: 3, description: "body_cage: lattice points per axis [nx, ny, nz], 2–6 (default [3, 3, 3]) over the part's bounding box" } as JsonSchema,
  lattice_moves: { type: "array", items: LATTICE_MOVE, description: 'body_cage: moved lattice points (i, j, k from the box\'s low corner). Example: [{"i": 0, "j": 0, "k": 1, "xyz": [3, 3, 0]}]' } as JsonSchema,
  refit_tolerance_mm: { type: "number", exclusiveMinimum: 0, description: "How far the rebuilt surfaces may stray from the exact deformation (default 0.05)" },
};

/** What the schema cannot say: indices inside the grid, one of dn / xyz, a mode's own fields. Null when fine. */
export function checkDeformArgs(a: DeformArgs): string | null {
  const mode = a.mode ?? "face_cage";
  if (mode === "face_cage") {
    if (!a.faces?.length) return "faces is empty: pick the face to deform (find_faces lists them; inspect_face_uv shows its grid).";
    if (a.lattice_moves?.length) return "lattice_moves belong to mode body_cage; for a face use moves.";
    const [gu, gv] = a.grid ?? [4, 4];
    for (const [k, m] of (a.moves ?? []).entries()) {
      if ((m.dn == null) === (m.xyz == null)) return `moves[${k}] needs exactly one of dn (mm along the normal) or xyz ([x, y, z] mm).`;
      if (m.u >= gu || m.v >= gv) return `moves[${k}] is at u ${m.u}, v ${m.v}, outside the ${gu} × ${gv} grid (indices 0 … ${gu - 1} and 0 … ${gv - 1}).`;
      if ((m.face ?? 0) >= a.faces.length) return `moves[${k}].face is ${m.face}, but only ${a.faces.length} face(s) are listed.`;
    }
  } else {
    if (a.moves?.length) return "moves belong to mode face_cage; for body_cage use lattice_moves.";
    const [nx, ny, nz] = a.lattice ?? [3, 3, 3];
    for (const [k, m] of (a.lattice_moves ?? []).entries()) {
      if (m.i >= nx || m.j >= ny || m.k >= nz) return `lattice_moves[${k}] (${m.i}, ${m.j}, ${m.k}) is outside the ${nx} × ${ny} × ${nz} lattice.`;
    }
  }
  return null;
}

const mm = (n: number) => ({ t: "expr", v: `${Math.round(n * 1e6) / 1e6} mm` }) as ParamValue;

/** The feature parameters for a deform, as the catalogue stores them. */
export function buildDeformParams(a: DeformArgs): Record<string, ParamValue> {
  const mode = a.mode ?? "face_cage";
  const plane = typeof a.symmetry === "string" ? a.symmetry : a.symmetry?.plane;
  const p: Record<string, ParamValue> = {
    mode: { t: "choice", v: mode },
    faces: { t: "refs", v: a.faces ?? [] },
    symmetry: { t: "refs", v: plane ? [plane] : [] },
    refit_tolerance_mm: mm(a.refit_tolerance_mm ?? 0.05),
  };
  if (mode === "face_cage") {
    p.grid = { t: "json", v: a.grid ?? [4, 4] };
    p.moves = { t: "json", v: (a.moves ?? []).map((m) => ({ ...(m.face ? { face: m.face } : {}), u: m.u, v: m.v, ...(m.xyz ? { xyz: m.xyz } : { dn: m.dn }) })) };
    p.falloff_mm = mm(a.falloff_mm ?? 0);
    p.falloff_profile = { t: "choice", v: a.falloff_profile ?? "cosine" };
    p.continuity = { t: "choice", v: a.continuity ?? "g1" };
    p.lock_border = { t: "bool", v: a.lock_border ?? true };
  } else {
    p.lattice = { t: "json", v: a.lattice ?? [3, 3, 3] };
    p.lattice_moves = { t: "json", v: a.lattice_moves ?? [] };
  }
  return p;
}

/** The report without the cage geometry the viewport draws (a model reads numbers, not samples). */
export function deformReport(data: unknown): Record<string, unknown> | undefined {
  if (!data || typeof data !== "object") return undefined;
  const { cages, lattice, ...rest } = data as Record<string, unknown>;
  const out: Record<string, unknown> = { ...rest };
  if (Array.isArray(cages)) {
    out.cages = cages.map((c: Record<string, unknown>) => {
      const offsets = (c.offsets as number[][] | undefined) ?? [];
      const [gu] = (c.grid as number[]) ?? [0];
      const moved = offsets.flatMap((o, q) => (Math.hypot(o[0], o[1], o[2]) > 0 ? [{ u: q % gu, v: Math.floor(q / gu), offset_mm: o }] : []));
      return { face: c.face, grid: c.grid, closed: c.closed, surface: c.surface, moved_points: moved };
    });
  }
  if (lattice && typeof lattice === "object") {
    const { moves: _m, ...l } = lattice as Record<string, unknown>;
    out.lattice = l;
  }
  return out;
}

/** A one-line verdict from a report: green, amber or red, with the numbers. */
export function deformVerdict(data: Record<string, unknown> | undefined): { level: "good" | "warn" | "bad"; text: string } {
  if (!data) return { level: "warn", text: "No rebuild report yet." };
  const dev = Number(data.max_deviation_mm ?? 0);
  const tol = Number(data.refit_tolerance_mm ?? 0.05);
  const gap = data.worst_border_gap_deg == null ? null : Number(data.worst_border_gap_deg);
  const warnings = Array.isArray(data.warnings) ? data.warnings.length : 0;
  const text = `Deviation ${dev.toFixed(3)} mm${gap == null ? "" : ` · border gap ${gap.toFixed(2)}°`}`;
  if (data.refit_ok === false || dev > tol || (gap != null && gap > 2)) return { level: "bad", text };
  if (warnings || (gap != null && gap > 0.5)) return { level: "warn", text };
  return { level: "good", text };
}

const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });
const TAB: JsonSchema = { type: "string", minLength: 1, description: "Component tab id or name; default the first Component" };

export function deformTools(host: DeformHost): ToolDef[] {
  return [
    {
      name: "inspect_face_uv",
      description:
        "Before deform: how a face takes a control cage. Returns cage_ok (false with why_not for a face with holes or a trimmed outline), which way u and v run in the world (u_runs_along, v_runs_along), every grid node {u, v, xyz, normal, border}, the face's closed directions (a cylinder wall closes in u), and per border (u0, u1, v0, v1) the neighbouring face, its type, the crease angle and g2_possible. Read-only.",
      parameters: obj({ tab: TAB, face: { type: "string", minLength: 1, description: 'Face ref, e.g. "face:F1.end" (find_faces)' }, grid: { type: "array", items: { type: "integer", minimum: 2, maximum: 12 }, minItems: 2, maxItems: 2, description: "Cage size [u, v] to lay out (default [4, 4])" } as JsonSchema }, ["face"]),
      async run(args) {
        if (!host.analyze) return { ok: false, error: NEEDS_KERNEL_DEFORM };
        const { tab, error } = partStudioTab(host.doc(), args.tab);
        if (!tab) return { ok: false, error: error! };
        try {
          const out = await host.analyze({ tab: tab.id, kind: "face_uv", face: args.face, ...(args.grid ? { grid: args.grid } : {}) });
          return { ok: true, ...out };
        } catch (e) {
          return { ok: false, error: e instanceof Error ? e.message : String(e) };
        }
      },
    },
    {
      name: "deform",
      description:
        'Push a face into shape with a control cage, or bend a whole part with a lattice (one Deform feature, one undo step). face_cage: a grid × grid cage on each face; moves push points along the normal (dn) or in xyz; the face stays joined with its border kept at g0/g1/g2. body_cage: lattice points around the part\'s box move by lattice_moves (a waist, a flare, a palm swell). Call inspect_face_uv first to see the grid. Returns report: faces_changed, max_deviation_mm, refit_ok, border_tangent_gap_deg (per border: requested, achieved, gap_deg), warnings — a g2 ask beside a sharp edge comes back achieved g1 with a warning. dry_run rebuilds on the server and reports without saving. feature edits an existing Deform instead of adding one. Example: {"faces": ["face:F1.end"], "grid": [4, 4], "moves": [{"u": 1, "v": 1, "dn": 5}, {"u": 2, "v": 1, "dn": 5}, {"u": 1, "v": 2, "dn": 5}, {"u": 2, "v": 2, "dn": 5}], "continuity": "g1"}',
      parameters: obj({ tab: TAB, feature: { type: "string", minLength: 1, description: "An existing Deform feature to change (id or name); default: add a new one" }, name: { type: "string", minLength: 1, description: "Feature name" }, ...DEFORM_PROPS, dry_run: { type: "boolean", description: "Rebuild and report without saving (default false)" } }),
      mutates: true,
      async run(raw) {
        const a = raw as DeformArgs & { tab?: string; feature?: string; name?: string; dry_run?: boolean };
        const bad = checkDeformArgs(a);
        if (bad) return { ok: false, error: bad };
        const { tab, error } = partStudioTab(host.doc(), a.tab);
        if (!tab || tab.kind.type !== "part_studio") return { ok: false, error: error ?? "Not a Component." };
        const ps = tab.kind as unknown as { features: Record<string, Feature> };
        const params = buildDeformParams(a);
        let op: Op;
        let id: string;
        let label: string;
        if (a.feature) {
          const f = ps.features[a.feature] ?? Object.values(ps.features).find((x) => x.name.toLowerCase() === a.feature!.toLowerCase());
          if (!f) return { ok: false, error: `No feature ${JSON.stringify(a.feature)} in ${tab.name}.` };
          if (f.kind !== "deform") return { ok: false, error: `${f.name} is a ${f.kind}, not a Deform.` };
          id = f.id;
          const ops: Op[] = Object.entries(params).map(([key, value]) => ({ op: "set_param", tab: tab.id, feature: f.id, key, value }) as Op);
          op = { op: "batch", ops } as Op;
          label = `Edited ${f.name}`;
        } else {
          const list = Object.values(ps.features).sort((x, y) => (x.order < y.order ? -1 : x.order > y.order ? 1 : 0));
          const n = list.filter((f) => f.kind === "deform").length + 1;
          id = host.newId("deform");
          const feature: Feature = { id, name: a.name ?? `Deform ${n}`, kind: "deform", order: host.orderKeyBetween(list.at(-1)?.order ?? null, null), params, suppressed: false };
          op = { op: "add_feature", tab: tab.id, feature } as Op;
          label = `Added ${feature.name}`;
        }
        if (a.dry_run) {
          if (!host.analyze) return { ok: false, error: NEEDS_KERNEL_DEFORM };
          try {
            const st = await host.analyze({ tab: tab.id, kind: "feature_status", feature: id, preview: [op] });
            return { ok: st.status !== "error", status: "dry_run", summary: `${label} (not saved: dry run)`, feature_status: st.status, ...(st.message ? { message: st.message } : {}), report: deformReport(st.data) };
          } catch (e) {
            return { ok: false, error: e instanceof Error ? e.message : String(e) };
          }
        }
        const res = await host.apply(op, { kind: a.feature ? "edit" : "add", features: [id], label } as ChangeInfo);
        if (!res.ok) return { ok: false, error: res.error };
        const view = await host.regenTab(tab.id);
        const st = view?.features[id];
        const out: ToolResult = { ok: st?.status !== "error", summary: label, feature: { id, kind: "deform" }, status: st?.status ?? "unknown" };
        if (st?.message) out.message = st.message;
        const report = deformReport(st?.data);
        if (report) {
          out.report = report;
          out.verdict = deformVerdict(st?.data as Record<string, unknown>).text;
        }
        return out;
      },
    },
  ];
}
