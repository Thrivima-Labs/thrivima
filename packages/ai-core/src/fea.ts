/**
 * Structural analysis (FEA) tools, shared by the MCP server and the in-app
 * assistant. The set-up lives in the Component tab's `fea` collection: one
 * `study` entry (part, material, print settings, element size) and one entry
 * per fixture and load, each saved as one `set_entry` op (one undo step)
 * after the server has resolved it against the model. Solving, results and
 * the print-orientation study are the server's (gc-fea through
 * gc_features regen/fea.rs); nothing here solves anything.
 */
import type { ChangeInfo, ToolDef, ToolResult } from "./engine";
import { partStudioTab } from "./pmi";
import type { JsonSchema } from "./schema";
import type { Document, Op, Tab } from "./types";
import { DEFAULT_TARGET_SF, feaAdvice, feaWords, plain, trustOf } from "./verdict";
import { strengthTool } from "./strength";

export const FEA_COLLECTION = "fea";
export const FEA_MATERIALS = ["pla", "petg", "abs", "asa", "pa", "resin", "al6061", "steel1018"] as const;
export const FEA_TOOL_NAMES = ["fea_material", "add_fea_fixture", "add_fea_load", "fea_setup", "remove_fea_item", "run_fea", "fea_results", "print_orientation_study", "check_strength"] as const;

export interface FeaHost {
  doc(): Document;
  apply(op: Op, change: ChangeInfo): Promise<{ ok: true } | { ok: false; error: string }>;
  newId(prefix: string): string;
  readOnlyReason?(): string | null;
  /** POST …/fea (gc_features regen/fea.rs): run, check, orientation, materials. */
  feaRequest?(req: Record<string, unknown>): Promise<Record<string, unknown>>;
  /**
   * The Component the user is working in: a call that names no tab means it. Without one (MCP, which has no
   * current tab) it is the document's first, which in a document with several is usually not the one meant.
   */
  currentTab?(): string | undefined;
}

export const NEEDS_FEA_SERVER = "Structural analysis runs on a Thrivima server (its geometry kernel and solver); this session has none.";

export type FeaEntry = Record<string, unknown> & { kind: "study" | "fixture" | "load" };

/** The study entry's key for the safety factor the user wants: how results are read, never a solve input. */
export const TARGET_KEY = "target_sf";

function rawSetup(tab: Tab | undefined): Record<string, FeaEntry> {
  if (!tab || tab.kind.type !== "part_studio") return {};
  return (tab.kind.collections?.[FEA_COLLECTION] ?? {}) as Record<string, FeaEntry>;
}

/** The set-up as the solver sees it: without the target, so changing the target neither re-solves nor dates a result. */
export function feaSetupOf(tab: Tab | undefined): Record<string, FeaEntry> {
  const s = rawSetup(tab);
  if (!s.study || s.study[TARGET_KEY] == null) return s;
  const { [TARGET_KEY]: _, ...study } = s.study;
  return { ...s, study: study as FeaEntry };
}

/** The safety factor the user wants this part to reach (default 2), saved with the study. */
export function feaTargetOf(tab: Tab | undefined): number {
  const v = Number(rawSetup(tab).study?.[TARGET_KEY]);
  return v > 0 ? v : DEFAULT_TARGET_SF;
}

/** The plain-words reading of a run reply, the same sentences the Analysis panel shows. */
export function feaInWords(out: Record<string, unknown>, target: number): Record<string, unknown> {
  const sf = out.min_safety_factor as Record<string, unknown> | undefined;
  const band = out.critical_layer_band as Record<string, unknown> | undefined;
  const applied = (out.equilibrium as { applied_n?: number[] } | undefined)?.applied_n;
  const trust = trustOf(out);
  const w = feaWords({
    trust,
    sf: Number(sf?.value), target, governedBy: String(sf?.governed_by ?? ""), heightMm: Number(band?.height_mm),
    deflectionMm: Number((out.max_deflection as Record<string, unknown> | undefined)?.mm), appliedN: applied ? Math.hypot(...applied) : undefined,
  });
  const advice = feaAdvice({ sf: Number(sf?.value), target, governedBy: String(sf?.governed_by ?? ""), trust });
  return { target_safety_factor: target, verdict: w.label, verdict_sentence: w.sentence, in_words: { headline: w.headline, consequence: w.consequence, where: w.where, what_to_change: advice.text } };
}

/** A set-up item in a few words ("Base: fixed, 1 face", "Push: 50 N along [0, -1, 0]"). */
export function describeFeaItem(e: FeaEntry): string {
  const nm = typeof e.name === "string" && e.name ? `${e.name}: ` : "";
  const faces = Array.isArray(e.faces) ? e.faces.length : 0;
  const f = `${faces} face${faces === 1 ? "" : "s"}`;
  if (e.kind === "study") return `Material ${String(e.material ?? "not set")}`;
  if (e.kind === "fixture") {
    const fix = Array.isArray(e.fix) && e.fix.length && e.fix.length < 3 ? `held in ${(e.fix as string[]).join(", ")}` : "fixed";
    return `${nm}${fix}, ${f}`;
  }
  switch (e.type) {
    case "pressure":
      return `${nm}pressure ${e.mpa} MPa on ${f}`;
    case "gravity":
      return `${nm}gravity ${e.g_m_s2 ?? 9.80665} m/s²`;
    case "acceleration":
      return `${nm}acceleration ${JSON.stringify(e.vector_m_s2)} m/s²`;
    default:
      return `${nm}${e.force_n} N on ${f}${e.direction != null ? ` along ${JSON.stringify(e.direction)}` : " into the face"}`;
  }
}

export const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });
export const TAB: JsonSchema = { type: "string", minLength: 1, description: "Component tab id or name; default the first Component" };
export const FACES: JsonSchema = {
  description: 'Face refs from find_faces ("face:…"); one string or a list. All on the part being analysed',
  anyOf: [{ type: "string", minLength: 1 }, { type: "array", items: { type: "string", minLength: 1 }, minItems: 1 }],
} as JsonSchema;
const XYZ: JsonSchema = { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 } as JsonSchema;
export const DIRECTION: JsonSchema = {
  description: 'An axis ("-z", "+x"), a face or plane ref (its normal), or [x, y, z]. Leave out to push straight into the face',
  anyOf: [{ type: "string", minLength: 1 }, XYZ],
} as JsonSchema;
const UP: JsonSchema = {
  description: 'Part direction up on the printer (layer normal): "+z" (as modelled, default), "-z", "+x", "-x", "+y", "-y", or [x, y, z]',
  anyOf: [{ type: "string", enum: ["+z", "-z", "+x", "-x", "+y", "-y", "z", "x", "y"] }, XYZ],
} as JsonSchema;
const REPLACES: JsonSchema = { type: "string", minLength: 1, description: "Id of an existing one to change in place (fea_setup); it becomes what is given here" };
const nullable = (s: JsonSchema): JsonSchema => ({ description: s.description, anyOf: [{ ...s, description: undefined }, { type: "null" }] }) as JsonSchema;

const OVERRIDES: JsonSchema = obj({
  e_mpa: nullable({ type: "number", exclusiveMinimum: 0, description: "Young's modulus in the layer plane, MPa (2 GPa = 2000)" }),
  poisson: nullable({ type: "number", minimum: -0.99, maximum: 0.499, description: "Poisson's ratio" }),
  density_g_cm3: nullable({ type: "number", exclusiveMinimum: 0, maximum: 30, description: "Density, g/cm³" }),
  yield_mpa: nullable({ type: "number", exclusiveMinimum: 0, description: "Strength in the layer plane (yield, or tensile strength for brittle plastics), MPa" }),
  e_z_mpa: nullable({ type: "number", exclusiveMinimum: 0, description: "Modulus across layers, MPa (default 0.8 × e_mpa for filaments)" }),
  yield_z_mpa: nullable({ type: "number", exclusiveMinimum: 0, description: "Strength across layers (the layer bond), MPa (default 0.5 × yield for filaments)" }),
});
const PRINT: JsonSchema = obj({
  up: UP,
  rotate_deg: { type: "number", description: "Turn about the up direction on the bed, degrees (no effect: layers are the same in every in-plane direction)" },
  walls: nullable({ type: "integer", minimum: 0, maximum: 50, description: "Perimeter walls; used only with infill" }),
  line_width: nullable({ type: "number", exclusiveMinimum: 0, maximum: 3, description: "Extrusion width, mm (default 0.4); used only with infill" }),
  infill: nullable({ type: "number", minimum: 0.05, maximum: 1, description: "Infill fraction 0.05…1 (0.2 = 20 %); turns on the approximate wall/infill model. Leave out for solid" }),
});

const NULL_CLEARS = "null clears a field";

export function tabOf(host: FeaHost, key: unknown): { tab?: Tab; error?: string } {
  const named = typeof key === "string" && key.trim() ? key : host.currentTab?.();
  return partStudioTab(host.doc(), named);
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export async function ask(host: FeaHost, req: Record<string, unknown>): Promise<{ out?: Record<string, unknown>; error?: string }> {
  if (!host.feaRequest) return { error: NEEDS_FEA_SERVER };
  try {
    return { out: await host.feaRequest(req) };
  } catch (e) {
    return { error: errText(e) };
  }
}

/** An entry with what each of its faces looks like now, so a face a later edit renames can be found again. */
export function withAnchors(e: FeaEntry, item: Record<string, unknown> | undefined): FeaEntry {
  return item?.anchors && (e.kind === "fixture" || e.kind === "load") ? { ...e, anchors: item.anchors } : e;
}

/** The id an edit in place keeps, checked: changing a load must not quietly add a second one. */
function editedId(tab: Tab, id: unknown, kind: "fixture" | "load"): { id?: string; error?: string } {
  if (id == null) return {};
  const e = feaSetupOf(tab)[String(id)];
  return e?.kind === kind ? { id: String(id) } : { error: `No ${kind} ${JSON.stringify(id)} in the set-up: fea_setup lists the ids.` };
}

/** Check `setup` on the server, then save `value` under `id` as one op. */
async function saveChecked(host: FeaHost, tab: Tab, id: string, value: FeaEntry | null, label: string): Promise<ToolResult> {
  const reason = host.readOnlyReason?.();
  if (reason) return { ok: false, error: reason };
  const setup: Record<string, unknown> = { ...feaSetupOf(tab) };
  if (value) setup[id] = value;
  else delete setup[id];
  const hasStudy = Object.values(setup).some((e) => (e as FeaEntry).kind === "study");
  let check: Record<string, unknown> | undefined;
  if (hasStudy) {
    const r = await ask(host, { tab: tab.id, action: "check", setup });
    if (r.error) return { ok: false, error: `Nothing was saved: ${r.error}` };
    check = r.out;
  } else if (!host.feaRequest) {
    return { ok: false, error: NEEDS_FEA_SERVER };
  }
  const item = (check?.items as Record<string, unknown>[] | undefined)?.find((i) => i.id === id);
  if (value) value = withAnchors(value, item);
  const applied = await host.apply({ op: "set_entry", tab: tab.id, collection: FEA_COLLECTION, id, value }, { kind: "other", label });
  if (!applied.ok) return { ok: false, error: applied.error };
  const { anchors: _, ...resolved } = item ?? {};
  return {
    ok: true,
    id,
    summary: label,
    ...(item ? { resolved } : {}),
    ...(check ? { part: check.part, material: summarizeMaterial(check.material as Record<string, unknown> | undefined), ready_to_run: check.ready, fixtures: check.fixtures, loads: check.loads, auto_element_size_mm: check.auto_element_size_mm } : { note: "Set a material with fea_material to have fixtures and loads checked against the model." }),
  };
}

export function facesArg(v: unknown): string[] {
  return (Array.isArray(v) ? v : v == null ? [] : [v]).map(String);
}

/** Whether to believe the run, without the prose twice. */
export function trustView(out: Record<string, unknown>): Record<string, unknown> | undefined {
  const t = trustOf(out);
  if (!t) return undefined;
  return { level: t.level, summary: t.summary, cautious_safety_factor: t.cautious_safety_factor, ...(t.reasons.length ? { fixes: t.reasons.map((r) => r.fix) } : {}), ...(t.refine_to_mm ? { refine_to_mm: t.refine_to_mm } : {}) };
}

/** The run reply, trimmed to what a reader acts on (the full one is fea_results). */
function runView(out: Record<string, unknown>, target: number): ToolResult {
  const mesh = (out.mesh ?? {}) as Record<string, unknown>;
  return {
    ok: true,
    sentence: out.sentence,
    ...feaInWords(out, target),
    trust: trustView(out),
    part: out.part,
    max_von_mises: out.max_von_mises,
    max_deflection: out.max_deflection,
    min_safety_factor: out.min_safety_factor,
    critical_layer_band: out.critical_layer_band,
    material: summarizeMaterial(out.material as Record<string, unknown> | undefined),
    element_size_mm: out.element_size_mm,
    element_size_auto: out.element_size_auto,
    mesh: { tets: mesh.tets, nodes: mesh.nodes, element_size: mesh.element_size, volume_error_pct: mesh.volume_error_pct, snapped_nodes: mesh.snapped_nodes, boundary_nodes: mesh.boundary_nodes, max_surface_gap: mesh.max_surface_gap },
    equilibrium: out.equilibrium,
    timings_ms: out.timings_ms,
    reused: out.reused,
    result_id: out.result_id,
    notes: out.notes,
  };
}

function summarizeMaterial(m: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!m) return m;
  const v = (k: string) => {
    const x = m[k] as { value?: number; source?: string } | undefined;
    return x && typeof x === "object" ? { value: x.value, source: x.source } : x;
  };
  return {
    name: m.name,
    e_xy_mpa: v("e_xy_mpa"),
    e_z_mpa: v("e_z_mpa"),
    poisson: v("poisson_xy"),
    density_g_cm3: v("density_g_cm3"),
    yield_xy_mpa: v("yield_xy_mpa"),
    yield_z_mpa: v("yield_z_mpa"),
    note: m.note,
  };
}

export function feaTools(host: FeaHost): ToolDef[] {
  const tools: ToolDef[] = [
    {
      name: "fea_material",
      description:
        "Start (or change) a structural analysis: the part's material and how it is printed. Call first; fixtures and loads are checked against the model once a material is set. " +
        "Library values are typical for the class, not a datasheet: pass the user's datasheet numbers in overrides and they are used and reported as theirs. " +
        "Across layers, strength defaults to half the in-plane value and stiffness to 80 %. print.up: which way is up on the printer (default +z). " +
        "list: true (or no material) shows the library. " +
        'Example: {"material": "petg"} — or with a datasheet and a sideways print: {"material": "petg", "overrides": {"yield_mpa": 50}, "print": {"up": "+y"}}.',
      parameters: obj({
        tab: TAB,
        material: { type: "string", minLength: 1, description: `Library material: ${FEA_MATERIALS.join(", ")} (names such as "PETG" or "nylon" work too)` },
        part: { type: "string", minLength: 1, description: "Part (body) id or name to analyse; default the part the fixtures are on, or the only part" },
        overrides: { ...OVERRIDES, description: `Your own values in place of the library's (${NULL_CLEARS})` } as JsonSchema,
        print: { ...PRINT, description: "How the part is printed: up direction, and optionally walls and infill" } as JsonSchema,
        element_size: nullable({ type: "number", exclusiveMinimum: 0, description: "Element edge, mm; default automatic (about 40,000 elements). Smaller: more accurate, slower" }),
        target_safety_factor: nullable({ type: "number", exclusiveMinimum: 0, maximum: 20, description: "Safety factor the user wants at least (default 2); results are read against it: Safe, Marginal under 1.5 × it, Not safe below it. Not a solve input" }),
        list: { type: "boolean", description: "Only list the library" },
      }),
      example: { material: "petg", print: { up: "+z" } },
      mutates: true,
      async run(a) {
        if (a.list || (a.material == null && a.overrides == null && a.print == null && a.part == null && a.element_size === undefined && a.target_safety_factor === undefined)) {
          const r = await ask(host, { tab: tabOf(host, a.tab).tab?.id, action: "materials" });
          if (r.error) return { ok: false, error: r.error };
          return { ok: true, ...r.out, note: "Pick one with fea_material {material}; add overrides with your datasheet values." };
        }
        const { tab, error } = tabOf(host, a.tab);
        if (!tab) return { ok: false, error: error! };
        const prev = (rawSetup(tab).study ?? { kind: "study" }) as FeaEntry;
        if (a.material == null && prev.material == null) return { ok: false, error: `Name a material: ${FEA_MATERIALS.join(", ")}.` };
        const merge = (base: unknown, patch: unknown) => {
          if (patch == null) return base;
          const out: Record<string, unknown> = { ...((base as Record<string, unknown>) ?? {}) };
          for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
            if (v === null) delete out[k];
            else out[k] = v;
          }
          return Object.keys(out).length ? out : undefined;
        };
        const study: FeaEntry = { ...prev, kind: "study" };
        if (a.material != null) study.material = a.material;
        if (a.part != null) study.part = a.part;
        const ov = merge(prev.overrides, a.overrides);
        if (ov) study.overrides = ov;
        else delete study.overrides;
        const pr = merge(prev.print, a.print);
        if (pr) study.print = pr;
        else delete study.print;
        if (a.element_size === null) delete study.element_size;
        else if (a.element_size != null) study.element_size = a.element_size;
        if (a.target_safety_factor === null) delete study[TARGET_KEY];
        else if (a.target_safety_factor != null) study[TARGET_KEY] = a.target_safety_factor;
        const label = a.material == null && a.target_safety_factor != null ? `Set the target safety factor to ${plain(Number(a.target_safety_factor))}` : `Set analysis material ${String(study.material)}`;
        const r = await saveChecked(host, tab, "study", study, label);
        if (!r.ok) return r;
        return { ...r, print: study.print ?? { up: "+z" }, target_safety_factor: Number(study[TARGET_KEY] ?? DEFAULT_TARGET_SF), next: r.ready_to_run ? "Ready: run_fea." : "Next: add_fea_fixture on the faces that are held, then add_fea_load." };
      },
    },
    {
      name: "add_fea_fixture",
      description:
        "Hold faces still (a fixture): where the part is bolted, clamped or glued. Fixed in every direction by default; fix: [\"z\"] holds only along Z (a support it can slide on). " +
        "The part must not be able to slide or turn as a whole; run_fea says which motion is still free. " +
        'Example: {"faces": ["face:base.start"], "name": "Bolted base"}.',
      parameters: obj({
        tab: TAB,
        faces: FACES,
        fix: { type: "array", items: { type: "string", enum: ["x", "y", "z"] }, minItems: 1, uniqueItems: true, description: "Directions held (part frame); default all three" } as JsonSchema,
        name: { type: "string", minLength: 1, maxLength: 80, description: "What this support is, e.g. \"Bolted base\"" },
        id: REPLACES,
      }, ["faces"]),
      example: { faces: ["face:base.start"], name: "Bolted base" },
      mutates: true,
      async run(a) {
        const { tab, error } = tabOf(host, a.tab);
        if (!tab) return { ok: false, error: error! };
        const was = editedId(tab, a.id, "fixture");
        if (was.error) return { ok: false, error: was.error };
        const faces = facesArg(a.faces);
        const n = Object.values(feaSetupOf(tab)).filter((e) => e.kind === "fixture").length + 1;
        const entry: FeaEntry = { kind: "fixture", name: (a.name as string) ?? `Fixture ${n}`, faces, ...(Array.isArray(a.fix) && a.fix.length < 3 ? { fix: a.fix } : {}) };
        return saveChecked(host, tab, was.id ?? host.newId("fx"), entry, `${was.id ? "Changed" : "Added"} ${describeFeaItem(entry)}`);
      },
    },
    {
      name: "add_fea_load",
      description:
        "Load the part. force: force_n newtons in total, spread over the faces, along direction or straight into the face. " +
        "pressure: mpa on faces, pushing in (1 MPa = 1 N/mm² = 10 bar). gravity: its own weight (default 9.81 m/s² along -z). acceleration: vector_m_s2 in m/s²; the load is its inertia. " +
        "A mass is a force: 5 kg hanging = 49 N. " +
        'Example: {"type": "force", "faces": ["face:arm.end"], "force_n": 50, "direction": "-z", "name": "Shelf load"}.',
      parameters: obj({
        tab: TAB,
        type: { type: "string", enum: ["force", "pressure", "gravity", "acceleration"], description: "Kind of load" },
        faces: { ...FACES, description: "Loaded faces (force and pressure)" } as JsonSchema,
        force_n: { type: "number", exclusiveMinimum: 0, maximum: 1e8, description: "Force: total newtons" },
        direction: DIRECTION,
        mpa: { type: "number", description: "Pressure, MPa (N/mm²); positive pushes into the faces" },
        g_m_s2: { type: "number", exclusiveMinimum: 0, maximum: 1000, description: "Gravity: acceleration, m/s² (default 9.80665); with direction (default \"-z\")" },
        vector_m_s2: { ...XYZ, description: "Acceleration of the part, m/s², [x, y, z]" } as JsonSchema,
        name: { type: "string", minLength: 1, maxLength: 80, description: "What this load is, e.g. \"Shelf load\"" },
        id: REPLACES,
      }, ["type"]),
      example: { type: "force", faces: ["face:arm.end"], force_n: 50, direction: "-z", name: "Shelf load" },
      mutates: true,
      async run(a) {
        const { tab, error } = tabOf(host, a.tab);
        if (!tab) return { ok: false, error: error! };
        const was = editedId(tab, a.id, "load");
        if (was.error) return { ok: false, error: was.error };
        const t = a.type as string;
        const faces = facesArg(a.faces);
        const entry: FeaEntry = { kind: "load", type: t, ...(a.name ? { name: a.name } : {}) };
        if (t === "force") {
          if (!faces.length) return { ok: false, error: "A force needs faces: the faces it acts on (find_faces)." };
          if (a.force_n == null) return { ok: false, error: "A force needs force_n, in newtons (5 kg hanging ≈ 49 N)." };
          Object.assign(entry, { faces, force_n: a.force_n, ...(a.direction != null ? { direction: a.direction } : {}) });
        } else if (t === "pressure") {
          if (!faces.length) return { ok: false, error: "A pressure needs faces." };
          if (a.mpa == null) return { ok: false, error: "A pressure needs mpa (N/mm²; 1 bar = 0.1 MPa)." };
          Object.assign(entry, { faces, mpa: a.mpa });
        } else if (t === "gravity") {
          Object.assign(entry, { ...(a.g_m_s2 != null ? { g_m_s2: a.g_m_s2 } : {}), ...(a.direction != null ? { direction: a.direction } : {}) });
        } else if (t === "acceleration") {
          if (!Array.isArray(a.vector_m_s2)) return { ok: false, error: "An acceleration needs vector_m_s2: [x, y, z] in m/s²." };
          Object.assign(entry, { vector_m_s2: a.vector_m_s2 });
        }
        if (!entry.name) entry.name = `Load ${Object.values(feaSetupOf(tab)).filter((e) => e.kind === "load").length + 1}`;
        return saveChecked(host, tab, was.id ?? host.newId("ld"), entry, `${was.id ? "Changed" : "Added"} ${describeFeaItem(entry)}`);
      },
    },
    {
      name: "fea_setup",
      description:
        "The analysis set-up: material (which numbers are typical, which yours), print direction, each fixture and load with what it landed on (part, face area in mm², force direction). Changes nothing. " +
        'Example: {}.',
      parameters: obj({ tab: TAB }),
      example: {},
      async run(a) {
        const { tab, error } = tabOf(host, a.tab);
        if (!tab) return { ok: false, error: error! };
        const setup = feaSetupOf(tab);
        const items = Object.entries(setup).map(([id, { anchors: _, ...e }]) => ({ id, ...(e as FeaEntry), description: describeFeaItem(e as FeaEntry) }));
        if (!items.length) return { ok: true, items: [], note: "No analysis yet: fea_material starts one." };
        const target_safety_factor = feaTargetOf(tab);
        if (!setup.study) return { ok: true, items, target_safety_factor, note: "No material yet: fea_material." };
        const r = await ask(host, { tab: tab.id, action: "check", setup });
        if (r.error) return { ok: true, items, target_safety_factor, problem: r.error };
        const resolved = (r.out!.items as Record<string, unknown>[] | undefined)?.map(({ anchors: _, ...i }) => i);
        return { ok: true, items, target_safety_factor, check: { ...r.out, items: resolved } };
      },
    },
    {
      name: "remove_fea_item",
      description: "Remove fixtures or loads from the analysis set-up by id or name (from fea_setup); all: true clears the whole set-up, material included. One undo step. " + 'Example: {"items": ["Shelf load"]}.',
      parameters: obj({ tab: TAB, items: { type: "array", items: { type: "string", minLength: 1 }, minItems: 1, description: "Ids or names" }, all: { type: "boolean", description: "Clear everything" }, confirmed: { type: "boolean", description: "The user agreed to the removal" } }),
      example: { items: ["Shelf load"] },
      mutates: true,
      destructive: true,
      async run(a) {
        const { tab, error } = tabOf(host, a.tab);
        if (!tab) return { ok: false, error: error! };
        const reason = host.readOnlyReason?.();
        if (reason) return { ok: false, error: reason };
        const setup = feaSetupOf(tab);
        const ids = a.all
          ? Object.keys(setup)
          : (a.items as string[] | undefined ?? []).map((k) => (setup[k] ? k : Object.keys(setup).find((id) => String(setup[id].name ?? "").toLowerCase() === k.toLowerCase())));
        const missing = (a.items as string[] | undefined ?? []).filter((_, i) => !ids[i]);
        if (missing.length) return { ok: false, error: `No ${missing.map((m) => JSON.stringify(m)).join(", ")} in the set-up; it has: ${Object.entries(setup).map(([id, e]) => `${e.name ?? id} (${id})`).join(", ") || "nothing"}.` };
        if (!ids.length) return { ok: false, error: "Name items to remove, or all: true." };
        const ops: Op[] = (ids as string[]).map((id) => ({ op: "set_entry", tab: tab.id, collection: FEA_COLLECTION, id, value: null }));
        const label = a.all ? "Cleared the analysis set-up" : `Removed ${(ids as string[]).map((id) => setup[id].name ?? id).join(", ")} from the analysis`;
        const r = await host.apply(ops.length === 1 ? ops[0] : { op: "batch", ops }, { kind: "other", label });
        return r.ok ? { ok: true, removed: ids, summary: label } : { ok: false, error: r.error };
      },
    },
    {
      name: "run_fea",
      description:
        "Solve (linear static: small deflections, stress below strength) and report: the lowest safety factor and where, the critical layer band (\"weakest at 24.6 mm of print height\"), max von Mises (MPa) and deflection (mm) with coordinates, the mesh and its stated error. " +
        "Safety factor = strength ÷ stress in the layer frame (below 1 it breaks; aim for 2+ when printed). Quote numbers with units, never \"strong\" or \"weak\". " +
        "The reply's verdict and in_words are the Analysis panel's sentences, read against the user's target (fea_material target_safety_factor): quote them. " +
        "Capped at 60 s; a too-fine element_size is refused with the element count. An unchanged repeat is reused, not re-solved. " +
        "trust says whether the mesh carries the claim (it is compared with a coarser one): on poor, do what fixes says before quoting the number. " +
        'Example: {} or {"element_size": 1.5}.',
      parameters: obj({ tab: TAB, element_size: { type: "number", exclusiveMinimum: 0, description: "Element edge, mm, for this run (default the study's or automatic)" } }),
      example: {},
      async run(a) {
        const { tab, error } = tabOf(host, a.tab);
        if (!tab) return { ok: false, error: error! };
        const r = await ask(host, { tab: tab.id, action: "run", setup: feaSetupOf(tab), ...(a.element_size != null ? { element_size: a.element_size } : {}) });
        if (r.error) return { ok: false, error: r.error };
        return runView(r.out!, feaTargetOf(tab));
      },
    },
    {
      name: "fea_results",
      description:
        "Every number of the last analysis (re-solved only if the set-up or model changed): max von Mises and deflection with location, min safety factor with location and what governs it (layer bond in tension or shear, or the material along the layers), critical layer band, five worst elements, equilibrium (reaction = applied load), faces each load landed on, material constants with source, mesh and solver statistics, timings. " +
        'Example: {}.',
      parameters: obj({ tab: TAB, element_size: { type: "number", exclusiveMinimum: 0, description: "Element edge, mm (as run_fea)" } }),
      example: {},
      async run(a) {
        const { tab, error } = tabOf(host, a.tab);
        if (!tab) return { ok: false, error: error! };
        const r = await ask(host, { tab: tab.id, action: "run", setup: feaSetupOf(tab), ...(a.element_size != null ? { element_size: a.element_size } : {}) });
        if (r.error) return { ok: false, error: r.error };
        const { legends, ...rest } = r.out!;
        return { ...rest, ...feaInWords(r.out!, feaTargetOf(tab)), legends, ok: true };
      },
    },
    {
      name: "print_orientation_study",
      description:
        "Which way to print: the safety factor for each way on the bed (as modelled, 90° about X and Y), the best, and a sentence to quote. Stress is re-read in each layer frame, not re-solved; the best is re-solved once, the gap reported as verified.difference_pct. " +
        "Own candidates: {\"about\": \"x\", \"deg\": 45} or {\"up\": [0, 1, 1]}. Quote numbers: \"rotating 90° about X takes the critical band out of tension across layers: 1.4 → 3.1\". " +
        'Example: {} or {"candidates": [{"about": "x", "deg": 45}]}.',
      parameters: obj({
        tab: TAB,
        candidates: { type: "array", items: { anyOf: [obj({ about: { type: "string", enum: ["x", "y", "z"] }, deg: { type: "number" }, label: { type: "string" } }, ["about", "deg"]), obj({ up: UP, label: { type: "string" } }, ["up"])] }, description: "Extra orientations to compare" } as JsonSchema,
        verify: { type: "boolean", description: "Re-solve the best one to measure the stiffness effect (default true)" },
        element_size: { type: "number", exclusiveMinimum: 0, description: "Element edge, mm (as run_fea)" },
      }),
      example: { candidates: [{ about: "x", deg: 45 }] },
      async run(a) {
        const { tab, error } = tabOf(host, a.tab);
        if (!tab) return { ok: false, error: error! };
        const r = await ask(host, {
          tab: tab.id,
          action: "orientation",
          setup: feaSetupOf(tab),
          ...(a.candidates ? { candidates: a.candidates } : {}),
          ...(a.verify != null ? { verify: a.verify } : {}),
          ...(a.element_size != null ? { element_size: a.element_size } : {}),
        });
        if (r.error) return { ok: false, error: r.error };
        const o = r.out!;
        const best = o.best as Record<string, unknown> | undefined;
        const cur = o.current as Record<string, unknown> | undefined;
        const advice = feaAdvice({ sf: Number(cur?.min_safety_factor), target: feaTargetOf(tab), governedBy: String(cur?.governed_by ?? ""), orientation: best ? { label: String(best.label), sf: Number(best.min_safety_factor), current: Number(cur?.min_safety_factor) } : null });
        return { ...o, what_to_change: advice.text, ok: true };
      },
    },
    strengthTool(host),
  ];
  return tools;
}
