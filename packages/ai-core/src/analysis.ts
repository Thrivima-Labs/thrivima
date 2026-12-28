/**
 * R7-F: the analysis and 3D PMI tools, shared by the MCP server and the
 * in-app assistant. Analysis results come back as data (per-face draft
 * class, curvature ranges and min radius, wall thickness, deviation, edge
 * continuity) from the server's kernel, the same JSON the Analysis panel
 * colours the model with. PMI items are checked by the server against the
 * model before they are saved, as one `set_entry` op each (one undo step).
 */
import { partMaterial, partProperties, studioPart } from "./bomRows";
import type { ChangeInfo, ToolDef, ToolResult } from "./engine";
import { buildPmiItem, describePmi, nextDatumLetter, partStudioTab, PMI_COLLECTION, PMI_TYPES, PMI_VIEWS, DIM_KINDS, GDT_SYMBOLS, MATERIAL_MODIFIERS, pmiItemsOf, type PmiItem, type PmiRow } from "./pmi";
import type { JsonSchema } from "./schema";
import type { Document, Op } from "./types";

export interface AnalysisHost {
  doc(): Document;
  apply(op: Op, change: ChangeInfo): Promise<{ ok: true } | { ok: false; error: string }>;
  newId(prefix: string): string;
  readOnlyReason?(): string | null;
  allowDestructive?(): boolean;
  /** POST …/analysis (gc-features regen/analysis.rs). */
  analyze?(req: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** POST …/pmi: evaluate, propose or export. */
  pmiRequest?(req: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** A tab exported by the server (STEP AP214 without PMI). */
  exportFile?(tab: string, format: string, opts?: { threadGeometry?: boolean }): Promise<Uint8Array>;
  writeFile?(path: string, bytes: Uint8Array): string;
  /** Files cannot be written here (the hosted MCP endpoint): an export comes back attached to the result. */
  inlineFiles?(): boolean;
}

/** The most an export is attached to a result: a tool result travels whole, base64, through the endpoint. */
export const MAX_ATTACHED = 20 * 1024 * 1024;

/** An export as a result's attachment, or why it is too big to be one. */
export function attached(name: string, mediaType: string, bytes: Uint8Array): { file: { name: string; media_type: string; data: string }; note: string } | { error: string } {
  if (bytes.byteLength > MAX_ATTACHED) return { error: `${name} is ${(bytes.byteLength / 1048576).toFixed(1)} MB, more than the ${MAX_ATTACHED / 1048576} MB a result can carry: export it from the app's Export menu, or run graphicad-mcp locally and give a path.` };
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { file: { name, media_type: mediaType, data: btoa(bin) }, note: `${name} is attached to this result: this endpoint cannot write to your computer.` };
}

/** A file name from a tab's name. */
export const fileNameFor = (name: string, ext: string, fallback = "part") => `${name.replace(/[^\w .()-]+/g, "_").trim() || fallback}.${ext}`;

export const NEEDS_KERNEL = "Analysis and PMI need a Thrivima server (its geometry kernel); this session has none.";

const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });
const str = (description: string): JsonSchema => ({ type: "string", minLength: 1, description });
const num = (description: string): JsonSchema => ({ type: "number", description });
const TAB = str("Component tab id or name; default the first Component");
const PART = str("Part (body) id or name, from list_bodies; default every solid part");
const REFS: JsonSchema = { description: "Face or edge refs (face:…, edge:…) from find_faces / find_edges; one string or a list", anyOf: [{ type: "string", minLength: 1 }, { type: "array", items: { type: "string", minLength: 1 }, minItems: 1 }] } as JsonSchema;
const XYZ: JsonSchema = { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 } as JsonSchema;
const DIRECTION: JsonSchema = {
  description: 'Pull direction: a plane ("plane:top" → +Z, the default), a planar face (its normal), a round face or circular edge (its axis), a straight edge, an axis ("axis:x"), or [x, y, z]',
  anyOf: [{ type: "string", minLength: 1 }, XYZ],
} as JsonSchema;
const TOLERANCE: JsonSchema = {
  description: 'Dimension tolerance: 0.1 or "±0.1" (symmetric), "+0.012/-0" (deviations), "H7" (ISO 286 fit), "basic", "reference", or {type: "symmetric"|"deviation"|"limits"|"fit"|"basic"|"reference", …}. For type gdt with symbol: the zone size in mm',
  anyOf: [{ type: "number" }, { type: "string" }, { type: "object" }],
} as JsonSchema;
const FRAME: JsonSchema = obj(
  {
    symbol: { type: "string", enum: [...GDT_SYMBOLS] },
    tolerance: { type: "number", exclusiveMinimum: 0, description: "Zone size, mm" },
    diameter_zone: { type: "boolean", description: "⌀ zone (a hole's position)" },
    material_modifier: { type: "string", enum: [...MATERIAL_MODIFIERS] },
    datums: { description: 'Datum letters, primary first: ["A", "B", "C"] or "A|B|C"; "A(M)" adds MMC', anyOf: [{ type: "string" }, { type: "array", items: { anyOf: [{ type: "string" }, { type: "object" }] } }] } as JsonSchema,
  },
  ["symbol", "tolerance"],
);
const ITEM_PROPS: Record<string, JsonSchema> = {
  dim: { type: "string", enum: [...DIM_KINDS], description: "Dimension kind: linear (between refs and refs2, or one edge's length), diameter, radius, angle (between two planar faces or straight edges), length" },
  refs: REFS,
  refs2: { ...REFS, description: "A dimension's second feature (linear and angle)" } as JsonSchema,
  value: num("Nominal override (mm, or degrees for an angle); default the model's value. A nominal the model does not meet is a warning"),
  tolerance: TOLERANCE,
  precision: { type: "integer", minimum: 0, maximum: 6, description: "Decimals shown" },
  symbol: { type: "string", enum: [...GDT_SYMBOLS], description: "GD&T: one frame's characteristic (ISO 1101 / ASME Y14.5)" },
  diameter_zone: { type: "boolean", description: "GD&T: ⌀ zone" },
  material_modifier: { type: "string", enum: [...MATERIAL_MODIFIERS], description: "GD&T: MMC/LMC on a feature of size" },
  datums: FRAME.properties!.datums,
  frames: { type: "array", items: FRAME, minItems: 1, description: "GD&T: several frames (a composite frame) instead of symbol/tolerance/datums" },
  letter: { type: "string", pattern: "^[A-Z]{1,2}$", description: "Datum letter; default the next free one (A, B, C, …)" },
  ra: { type: "number", exclusiveMinimum: 0, description: "Surface finish Ra, µm" },
  process: { type: "string", enum: ["optional", "required", "prohibited"], description: "Surface finish: material removal" },
  lay: { type: "string", description: "Surface finish lay symbol" },
  text: { type: "string", description: 'A note\'s text; on a dimension, replaces the printed text, with <> for the value ("4× <> THRU")' },
  position: { ...XYZ, description: "Where the text sits, model mm; placed off the feature automatically when absent" } as JsonSchema,
  view: { type: "string", description: "Annotation view (capture_pmi_view) the item belongs to" },
  name: { type: "string", description: "A label, e.g. for the STEP semantic name" },
};

/** edit_pmi: null clears a field. */
const NULLABLE_PROPS: Record<string, JsonSchema> = Object.fromEntries(
  Object.entries(ITEM_PROPS).map(([k, v]) => [k, { description: v.description, anyOf: [{ ...v, description: undefined }, { type: "null" }] } as JsonSchema]),
);

function tabOf(host: AnalysisHost, key: unknown) {
  return partStudioTab(host.doc(), key);
}

/** The analysis result without the overlay mesh, plus a sentence to act on. */
function strip(out: Record<string, unknown>): Record<string, unknown> {
  const bodies = (out.bodies as Record<string, unknown>[] | undefined)?.map(({ mesh: _m, ...b }) => b);
  return bodies ? { ...out, bodies } : out;
}

async function runAnalysis(host: AnalysisHost, args: Record<string, unknown>, kind: string): Promise<ToolResult> {
  if (!host.analyze) return { ok: false, error: NEEDS_KERNEL };
  const { tab, error } = tabOf(host, args.tab);
  if (!tab) return { ok: false, error: error! };
  const { tab: _t, ...rest } = args;
  try {
    const out = await host.analyze({ tab: tab.id, kind, ...rest });
    return { ...strip(out), ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

async function evaluate(host: AnalysisHost, tab: string, items?: Record<string, PmiItem>): Promise<{ rows?: PmiRow[]; error?: string }> {
  if (!host.pmiRequest) return { error: NEEDS_KERNEL };
  try {
    const out = await host.pmiRequest({ tab, action: "evaluate", ...(items ? { items } : {}) });
    return { rows: out.items as PmiRow[] };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Add or replace one PMI item after the server has checked it against the
 * model (the PMI panel uses this too). Returns the row the server made.
 */
export async function savePmiItem(host: AnalysisHost, tabId: string, id: string, item: PmiItem, label: string): Promise<ToolResult> {
  const reason = host.readOnlyReason?.();
  if (reason) return { ok: false, error: reason };
  const tab = host.doc().tabs[tabId];
  const items = { ...pmiItemsOf(tab), [id]: item };
  const ev = await evaluate(host, tabId, items);
  if (!ev.rows) return { ok: false, error: ev.error! };
  const row = ev.rows.find((r) => r.id === id);
  if (!row || row.status === "error") return { ok: false, error: `Nothing was saved: ${row?.message ?? "the item could not be checked"}` };
  const r = await host.apply({ op: "set_entry", tab: tabId, collection: PMI_COLLECTION, id, value: item }, { kind: "other", label });
  if (!r.ok) return { ok: false, error: r.error };
  return { ok: true, id, summary: label, item, text: row.text, ...(row.measured != null ? { measured: row.measured } : {}), ...(row.warnings ? { warnings: row.warnings } : {}), position: row.position };
}

/** g/cm³ by part id, as mass_properties reads them (the part's own, its material's, the BOM's); the digest weighs the rest at 1. */
export function digestDensities(doc: Document, tab: string): Record<string, number> {
  const props = partProperties(doc);
  const parts = (doc.tabs[tab]?.kind as { collections?: Record<string, object> }).collections?.parts ?? {};
  const out: Record<string, number> = {};
  for (const id of new Set([...Object.keys(parts), ...Object.keys(props).filter((k) => k.startsWith(`${tab}:`)).map((k) => k.slice(tab.length + 1))])) {
    const d = studioPart(doc, tab, id).density ?? partMaterial(doc, `${tab}:${id}`, props[`${tab}:${id}`]).density;
    if (d) out[id] = d;
  }
  return out;
}

/** The last digest's head seq per document, branch, tab and part: the next call asks only for what changed since. Module-wide: MCP makes a host per call. */
const UPTO = new Map<string, number>();

export function analysisTools(host: AnalysisHost): ToolDef[] {
  return [
    {
      name: "inspect_geometry",
      description:
        "The part as numbers, no picture: bbox, vol, mass, thin/minR [mm,[x,y,z],face], holes, sym, valid, tree, L face labels (stable across rebuilds). After an edit it returns only the change (chg vol/mass are differences). tokens_est: its cost.",
      parameters: obj({ tab: TAB, part: PART, detail: { type: "string", enum: ["brief", "normal", "full"] }, fresh: { type: "boolean", description: "Whole part, not the change" }, refs: { type: "array", items: { type: "string" }, description: "Keys, or f3|f7 for their edge: refs" } }),
      async run(a) {
        if (!host.analyze) return { ok: false, error: NEEDS_KERNEL };
        const { tab, error } = tabOf(host, a.tab);
        if (!tab) return { ok: false, error: error! };
        const k = `${host.doc().id}|${(host as { branch?: string }).branch ?? ""}|${tab.id}|${a.part ?? ""}`;
        try {
          const out = await host.analyze({ tab: tab.id, kind: "digest", part: a.part, detail: a.detail, since: a.fresh || a.refs ? undefined : UPTO.get(k), densities: digestDensities(host.doc(), tab.id), ...(a.refs ? { keys: a.refs } : {}) });
          if (typeof out.upto === "number") UPTO.set(k, out.upto);
          return out as ToolResult;
        } catch (e) {
          return { ok: false, error: e instanceof Error ? e.message : String(e) };
        }
      },
    },
    {
      name: "draft_analysis",
      description:
        "Draft analysis for moulding and casting: every face of the part classed against a pull direction as positive (draft ≥ min towards the pull), negative (≥ min away), requires_draft (|draft| < min, e.g. a vertical wall) or straddle (both), with its min/max draft angle in degrees, plus undercut area (faces the mould would trap). needs_draft lists the faces to fix. Changes nothing.",
      parameters: obj({ tab: TAB, part: PART, direction: DIRECTION, flip: { type: "boolean", description: "Reverse the pull direction" }, min_angle_deg: { type: "number", minimum: 0, maximum: 89, description: "Smallest acceptable draft, degrees (default 1)" }, undercut: { type: "boolean", description: "Also find undercuts (default true)" } }),
      run: (a) => runAnalysis(host, a, "draft"),
    },
    {
      name: "curvature_analysis",
      description:
        "Curvature analysis from the exact B-rep (principal curvatures at the display mesh's vertices): per face the smallest radius of curvature (min_radius_mm, convex or concave) and curvature range (1/mm, convex positive), the part's smallest radius and where, and a histogram of surface area by radius. Use it to find the tightest fillet or a tool-radius limit. Changes nothing.",
      parameters: obj({ tab: TAB, part: PART }),
      run: (a) => runAnalysis(host, a, "curvature"),
    },
    {
      name: "thickness_analysis",
      description: "Wall thickness by ray casting (for 3D printing and moulding): the thinnest wall and where, per-face minimum, and the area thinner than min_thickness. Changes nothing.",
      parameters: obj({ tab: TAB, part: PART, min_thickness: { type: "number", exclusiveMinimum: 0, description: "Report walls thinner than this, mm" } }),
      run: (a) => runAnalysis(host, a, "thickness"),
    },
    {
      name: "deviation_analysis",
      description: "How far one part's surface is from another's (max, mean, rms in mm, where, per face), e.g. a remodelled part against an import. Changes nothing.",
      parameters: obj({ tab: TAB, part: str("The part measured (id or name)"), other: str("The part it is compared with") }, ["part", "other"]),
      run: (a) => runAnalysis(host, a, "deviation"),
    },
    {
      name: "edge_continuity",
      description:
        "How the two faces at an edge meet (as zebra stripes show it): G0 (position only, a sharp edge), G1 (tangent; the curvature jumps), G2 (curvature continuous) or gap, with the measured gap, normal angle and the curvature on each side (radius_a_mm, radius_b_mm). find_edges lists the edges. Changes nothing.",
      parameters: obj({ tab: TAB, edge: str("Edge ref (edge:…)"), samples: { type: "integer", minimum: 2, maximum: 400, description: "Samples along the edge (default 16)" } }, ["edge"]),
      run: (a) => runAnalysis(host, a, "continuity"),
    },
    {
      name: "verify_geometry",
      description:
        "Exact B-Rep kernel health check on every body (or selected bodies): BRepCheck_Analyzer validity and structured checker_issues, is_watertight, open_edges, non_manifold_edges, inverted_volume, max_edge_tol_mm / max_vertex_tol_mm, volume_mm3, area_mm2, and exact topological Betti numbers [beta0 components, beta1 through-holes/genus, beta2 enclosed cavities]. Changes nothing.",
      parameters: obj({
        tab: TAB,
        bodies: { type: "array", items: { type: "string", minLength: 1 }, description: "Optional body ids or names (from list_bodies); default all bodies" },
        part: PART,
      }),
      run: (a) => runAnalysis(host, a, "verify_geometry"),
    },
    {
      name: "raycast_part",
      description:
        "Exact 3D B-Rep ray casting (single or batch): shoots each ray (origin, direction) against Component solid(s) and returns every hit at t >= 0 sorted by distance t_mm, with exact 3D hit point, persistent face ref (face:…), outward unit normal, and surface UV. Use for line-of-sight, clearance-along-axis, and probe inspection. Changes nothing.",
      parameters: obj(
        {
          tab: TAB,
          rays: {
            type: "array",
            minItems: 1,
            description: "Rays to cast: each has origin [x, y, z] (mm) and non-zero direction [dx, dy, dz]",
            items: obj(
              {
                origin: { ...XYZ, description: "Ray origin [x, y, z] in mm" } as JsonSchema,
                direction: { ...XYZ, description: "Non-zero ray direction [dx, dy, dz] (normalized automatically)" } as JsonSchema,
              },
              ["origin", "direction"],
            ),
          },
          bodies: { type: "array", items: str("Body id or name"), description: "Optional body ids or names to test; default every solid part" },
          part: PART,
        },
        ["rays"],
      ),
      run: (a) => runAnalysis(host, a, "raycast"),
    },
    {
      name: "section_area",
      description:
        "Exact planar cross-sectional area (mm²) of Component solid(s) cut by a plane (origin, normal), or a multi-station linear area sweep along an axis (sweep: { end_origin, steps }) for structural, fluid, or aerodynamic cross-section profiles. Changes nothing.",
      parameters: obj(
        {
          tab: TAB,
          origin: { ...XYZ, description: "Point [x, y, z] (mm) on the cutting plane (or start station when sweep is set)" } as JsonSchema,
          normal: { ...XYZ, description: "Non-zero plane normal [nx, ny, nz]" } as JsonSchema,
          sweep: obj(
            {
              end_origin: { ...XYZ, description: "End station origin [x, y, z] (mm)" } as JsonSchema,
              steps: { type: "integer", minimum: 1, maximum: 500, description: "Number of evenly spaced stations from origin to end_origin" },
            },
            ["end_origin", "steps"],
          ),
          bodies: { type: "array", items: str("Body id or name"), description: "Optional body ids or names; default every solid part" },
          part: PART,
        },
        ["origin", "normal"],
      ),
      run: (a) => runAnalysis(host, a, "section_area"),
    },
    {
      name: "boundary_normals",
      description:
        "Exact outward unit surface normals and sharp-edge/crease detection at queried 3D points (mm). Reports on_boundary, is_crease (true when multiple distinct face normals meet at an edge or corner; smooth seams deduplicate to 1 normal), distance_mm, deduplicated outward normals, and persistent face refs (face:…). Changes nothing.",
      parameters: obj(
        {
          tab: TAB,
          points: {
            type: "array",
            minItems: 1,
            description: "3D query points [[x, y, z], …] in mm",
            items: XYZ,
          },
          tolerance_mm: { type: "number", exclusiveMinimum: 0, description: "Boundary proximity tolerance in mm (default 0.001)" },
          bodies: { type: "array", items: str("Body id or name"), description: "Optional body ids or names; default every solid part" },
          part: PART,
        },
        ["points"],
      ),
      run: (a) => runAnalysis(host, a, "boundary_normals"),
    },
    {
      name: "exact_interference",
      description:
        "Exact B-Rep solid interference volume (mm³) and minimum clearance gap (mm) between Part Studio bodies: classifies each pair as separate, touching, or overlapping. Omit body_a and body_b to check all solid pairs in the Component. Changes nothing.",
      parameters: obj({
        tab: TAB,
        body_a: str("First body id or name (from list_bodies); omit both to check all solid pairs"),
        body_b: str("Second body id or name (from list_bodies); omit to check body_a against every other solid"),
      }),
      run: (a) => runAnalysis(host, a, "exact_interference"),
    },
    {
      name: "list_pmi",
      description: "The Component's 3D annotations (PMI: dimensions, GD&T frames, datums, surface finish, notes) with the server's check of each against the model: status, the model's measured value, the printed text, anchor and text position, and warnings (a datum a frame names but nothing defines, a nominal the model does not meet). Also the captured annotation views.",
      parameters: obj({ tab: TAB }),
      async run(a) {
        const { tab, error } = tabOf(host, a.tab);
        if (!tab) return { ok: false, error: error! };
        const items = pmiItemsOf(tab);
        const views = ((tab.kind.type === "part_studio" ? tab.kind.collections?.[PMI_VIEWS] : undefined) ?? {}) as Record<string, unknown>;
        if (!Object.keys(items).length) return { ok: true, items: [], views, note: "No PMI yet: add_pmi adds one, auto_pmi proposes a scheme." };
        const ev = await evaluate(host, tab.id);
        if (!ev.rows) return { ok: true, items: Object.entries(items).map(([id, it]) => ({ id, ...it, description: describePmi(it) })), views, note: ev.error };
        return { ok: true, items: ev.rows.map((r) => ({ ...r, description: describePmi(items[r.id] ?? ({ type: r.type } as PmiItem), r) })), views, errors: ev.rows.filter((r) => r.status === "error").length };
      },
    },
    {
      name: "add_pmi",
      description:
        "Add a 3D annotation (PMI / MBD) attached to faces or edges by ref: type dimension (dim linear | diameter | radius | angle | length, refs and refs2, tolerance), gdt (symbol, tolerance, datums; or frames), datum (letter), surface_finish (ra) or note (text). The server measures it on the model and refuses it, saving nothing, when a ref is missing or does not fit (a diameter on a flat face). The nominal is the model's value unless value is given.",
      parameters: obj({ tab: TAB, type: { type: "string", enum: [...PMI_TYPES] }, ...ITEM_PROPS }, ["type"]),
      mutates: true,
      async run(a) {
        const { tab, error } = tabOf(host, a.tab);
        if (!tab) return { ok: false, error: error! };
        const { tab: _t, ...args } = a;
        if (args.type === "datum" && args.letter == null) args.letter = nextDatumLetter(pmiItemsOf(tab));
        const b = buildPmiItem(args);
        if (!b.item) return { ok: false, error: b.error! };
        if (b.item.type === "datum" && Object.values(pmiItemsOf(tab)).some((i) => i.type === "datum" && i.letter === b.item!.letter))
          return { ok: false, error: `Datum ${b.item.letter} already exists; use another letter or edit_pmi it.` };
        return savePmiItem(host, tab.id, host.newId("pmi"), b.item, `Added ${describePmi(b.item)}`);
      },
    },
    {
      name: "edit_pmi",
      description: "Change a PMI item (list_pmi gives ids): any add_pmi field; null clears one (e.g. tolerance: null, position: null to place it automatically). Checked against the model before it is saved.",
      parameters: obj({ tab: TAB, id: str("PMI item id"), type: { type: "string", enum: [...PMI_TYPES] }, ...NULLABLE_PROPS }, ["id"]),
      mutates: true,
      async run(a) {
        const { tab, error } = tabOf(host, a.tab);
        if (!tab) return { ok: false, error: error! };
        const items = pmiItemsOf(tab);
        const id = String(a.id);
        const base = items[id];
        if (!base) return { ok: false, error: `No PMI item ${JSON.stringify(id)}; ids: ${Object.keys(items).join(", ") || "none"}.` };
        const { tab: _t, id: _i, ...args } = a;
        const b = buildPmiItem(args, base);
        if (!b.item) return { ok: false, error: b.error! };
        return savePmiItem(host, tab.id, id, b.item, `Edited ${describePmi(b.item)}`);
      },
    },
    {
      name: "delete_pmi",
      description: "Delete PMI items by id. Needs confirmed: true.",
      parameters: obj({ tab: TAB, ids: { anyOf: [{ type: "string", minLength: 1 }, { type: "array", items: { type: "string" }, minItems: 1 }] } as JsonSchema, confirmed: { type: "boolean", description: "Set true only after the user agreed to this deletion" } }, ["ids"]),
      mutates: true,
      destructive: true,
      async run(a) {
        const { tab, error } = tabOf(host, a.tab);
        if (!tab) return { ok: false, error: error! };
        const reason = host.readOnlyReason?.();
        if (reason) return { ok: false, error: reason };
        if (!(a.confirmed === true || host.allowDestructive?.())) return { ok: false, error: "Deleting PMI needs confirmed: true (after the user agreed)." };
        const items = pmiItemsOf(tab);
        const ids = (Array.isArray(a.ids) ? a.ids : [a.ids]).map(String);
        const missing = ids.filter((i) => !items[i]);
        if (missing.length) return { ok: false, error: `No PMI item ${missing.join(", ")}.` };
        const ops: Op[] = ids.map((id) => ({ op: "set_entry", tab: tab.id, collection: PMI_COLLECTION, id, value: null }));
        const r = await host.apply(ops.length === 1 ? ops[0] : { op: "batch", ops }, { kind: "other", label: `Deleted ${ids.length} PMI item${ids.length > 1 ? "s" : ""}` });
        return r.ok ? { ok: true, deleted: ids } : { ok: false, error: r.error };
      },
    },
    {
      name: "auto_pmi",
      description:
        "Auto-dimensioning scheme: proposes 3D PMI for a part, for review: datums A, B, C on the largest mutually perpendicular planar faces, flatness on A and perpendicularity of B to A, the overall size along each datum direction, and each hole size (with its count) with a ⌀ position tolerance to A|B|C at MMC. Nothing changes unless apply is true (all) or a list of proposal indices; then they are added as one change.",
      parameters: obj({ tab: TAB, part: PART, apply: { anyOf: [{ type: "boolean" }, { type: "array", items: { type: "integer", minimum: 0 } }] } as JsonSchema }),
      mutates: true,
      async run(a) {
        if (!host.pmiRequest) return { ok: false, error: NEEDS_KERNEL };
        const { tab, error } = tabOf(host, a.tab);
        if (!tab) return { ok: false, error: error! };
        let out: Record<string, unknown>;
        try {
          out = await host.pmiRequest({ tab: tab.id, action: "propose", ...(a.part ? { part: a.part } : {}) });
        } catch (e) {
          return { ok: false, error: e instanceof Error ? e.message : String(e) };
        }
        const proposals = (out.proposals as { item: PmiItem; reason: string }[]) ?? [];
        const listed = proposals.map((p, i) => ({ index: i, reason: p.reason, item: p.item }));
        if (!a.apply) return { ok: true, part: out.part, proposals: listed, note: "Review these; call again with apply: true (all) or apply: [indices] to add them." };
        const reason = host.readOnlyReason?.();
        if (reason) return { ok: false, error: reason };
        const pick = Array.isArray(a.apply) ? (a.apply as number[]) : proposals.map((_, i) => i);
        const bad = pick.filter((i) => !proposals[i]);
        if (bad.length) return { ok: false, error: `No proposal ${bad.join(", ")}; there are ${proposals.length}.` };
        if (!pick.length) return { ok: true, added: [], note: "Nothing to add: the part already has this scheme." };
        const ids = pick.map(() => host.newId("pmi"));
        const ops: Op[] = pick.map((i, k) => ({ op: "set_entry", tab: tab.id, collection: PMI_COLLECTION, id: ids[k], value: proposals[i].item }));
        const r = await host.apply(ops.length === 1 ? ops[0] : { op: "batch", ops }, { kind: "other", label: `Added ${ops.length} PMI items (auto-dimension)` });
        if (!r.ok) return { ok: false, error: r.error };
        return { ok: true, added: pick.map((i, k) => ({ id: ids[k], reason: proposals[i].reason })) };
      },
    },
    {
      name: "capture_pmi_view",
      description: "Save a named 3D annotation view: a name, the direction it looks from and the PMI items it shows (default all). The PMI panel restores it.",
      parameters: obj({
        tab: TAB,
        name: str("View name"),
        direction: { description: 'Looking from: "front", "back", "top", "bottom", "left", "right", "iso" (default) or [x, y, z] from the model towards the eye', anyOf: [{ type: "string", enum: ["front", "back", "top", "bottom", "left", "right", "iso"] }, XYZ] } as JsonSchema,
        items: { type: "array", items: { type: "string" }, description: "PMI ids shown; default all" },
      }, ["name"]),
      mutates: true,
      async run(a) {
        const { tab, error } = tabOf(host, a.tab);
        if (!tab) return { ok: false, error: error! };
        const reason = host.readOnlyReason?.();
        if (reason) return { ok: false, error: reason };
        const dirs: Record<string, [number, number, number]> = { front: [0, -1, 0], back: [0, 1, 0], top: [0, 0, 1], bottom: [0, 0, -1], left: [-1, 0, 0], right: [1, 0, 0], iso: [1, -1, 1] };
        const d = Array.isArray(a.direction) ? (a.direction as [number, number, number]) : dirs[String(a.direction ?? "iso")];
        const items = pmiItemsOf(tab);
        const shown = (a.items as string[] | undefined) ?? Object.keys(items);
        const missing = shown.filter((i) => !items[i]);
        if (missing.length) return { ok: false, error: `No PMI item ${missing.join(", ")}.` };
        const id = host.newId("view");
        const value = { name: String(a.name), direction: d, up: Math.abs(d[2]) > 0.99 * Math.hypot(...d) ? [0, 1, 0] : [0, 0, 1], items: shown };
        const r = await host.apply({ op: "set_entry", tab: tab.id, collection: PMI_VIEWS, id, value }, { kind: "other", label: `Captured view ${value.name}` });
        return r.ok ? { ok: true, id, view: value } : { ok: false, error: r.error };
      },
    },
    {
      name: "export_step",
      description:
        "Export a Component's parts as STEP to a path on this machine, or, where files cannot be written (the hosted MCP endpoint), attached to the result (up to 20 MB). With pmi (the default when the Component has PMI, holes or threads) it is AP242 with semantic PMI: dimensions, tolerances and datums attached to the faces, and every hole's callout and thread's note (M6x1-6H ↧ 10) as a note on its face (roundtrip.notes) (surface finish and notes, which AP242 export here cannot carry semantically, are listed as skipped and go in a <path>.pmi.json side-car with every item's text and placement), and the file is read back to check they are there (roundtrip). Without, STEP AP214. thread_geometry (R8-B) puts modeled threads' real geometry in a plain STEP (AP214); by default every STEP carries the pre-thread solid.",
      parameters: obj({ tab: TAB, path: str("File to write (absolute, or relative to the working directory); leave out on the hosted endpoint to get the file attached"), pmi: { type: "boolean", description: "Include semantic PMI (AP242); default true when there is PMI" }, ap: { type: "integer", enum: [214, 242], description: "Application protocol; 242 with PMI" }, part: PART, thread_geometry: { type: "boolean", description: "R8-B: include modeled threads' real geometry (AP214 only). Default false: the pre-thread solid." } }),
      async run(a) {
        const { tab, error } = tabOf(host, a.tab);
        if (!tab) return { ok: false, error: error! };
        const inline = host.inlineFiles?.() ?? false;
        if (!host.writeFile && !inline) return { ok: false, error: "Writing files is not available here; use the Export menu." };
        if (!inline && typeof a.path !== "string") return { ok: false, error: "path: say where to write the file." };
        const name = fileNameFor(tab.name, "step");
        // R8-A: holes and threads go out as AP242 notes (their callouts), so they make it AP242 too.
        const hasNotes = tab.kind.type === "part_studio" && Object.values(tab.kind.features).some((f) => !f.suppressed && (f.kind === "hole" || f.kind === "thread"));
        const hasPmi = Object.keys(pmiItemsOf(tab)).length > 0 || hasNotes;
        const withPmi = a.pmi === undefined ? a.ap !== 214 && hasPmi && a.thread_geometry !== true : a.pmi === true;
        // R8-B: AP242 PMI sits on the pre-thread faces, so thread geometry goes in a plain STEP.
        if (withPmi && a.thread_geometry === true) return { ok: false, error: "Modeled thread geometry goes in a plain STEP (AP214): set pmi: false. AP242 PMI is attached to the pre-thread solid." };
        if (withPmi && a.ap === 214) return { ok: false, error: "Semantic PMI is AP242: drop ap: 214, or set pmi: false." };
        if (!withPmi) {
          if (!host.exportFile) return { ok: false, error: NEEDS_KERNEL };
          if (a.ap === 242) return { ok: false, error: "AP242 here carries PMI: set pmi: true (the Component has no PMI yet? add some first), or leave ap out for AP214." };
          const bytes = await host.exportFile(tab.id, "step", { threadGeometry: a.thread_geometry === true });
          const facts = { bytes: bytes.byteLength, schema: "AP214", pmi: false, thread_geometry: a.thread_geometry === true };
          if (inline) {
            const f = attached(name, "model/step", bytes);
            return "error" in f ? { ok: false, error: f.error } : { ok: true, ...facts, ...f };
          }
          return { ok: true, path: host.writeFile!(String(a.path), bytes), ...facts };
        }
        if (!host.pmiRequest) return { ok: false, error: NEEDS_KERNEL };
        let out: Record<string, unknown>;
        try {
          out = await host.pmiRequest({ tab: tab.id, action: "export", ...(a.part ? { part: a.part } : {}) });
        } catch (e) {
          return { ok: false, error: e instanceof Error ? e.message : String(e) };
        }
        const bytes = base64Bytes(String(out.file_base64 ?? ""));
        const { file_base64: _f, ...report } = out;
        if (inline) {
          // One file per result: the side-car's items (finish and notes too) are what list_pmi shows.
          const f = attached(name, "model/step", bytes);
          return "error" in f ? { ok: false, error: f.error } : { ...report, ok: true, bytes: bytes.byteLength, pmi: true, ...f };
        }
        const path = host.writeFile!(String(a.path), bytes);
        // The side-car carries every item (finish and notes too) with its text and 3D placement.
        const ev = await evaluate(host, tab.id);
        const sidecar = ev.rows ? host.writeFile!(`${String(a.path)}.pmi.json`, new TextEncoder().encode(JSON.stringify({ format: "graphicad-pmi/1", document: host.doc().name, tab: tab.name, units: "mm", items: ev.rows, views: (tab.kind.type === "part_studio" ? tab.kind.collections?.[PMI_VIEWS] : undefined) ?? {} }, null, 1))) : undefined;
        return { ...report, ok: true, path, bytes: bytes.byteLength, pmi: true, ...(sidecar ? { sidecar } : {}) };
      },
    },
  ];
}

function base64Bytes(b64: string): Uint8Array {
  if (typeof atob === "function") {
    const s = atob(b64);
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }
  return new Uint8Array(0);
}

export const ANALYSIS_TOOL_NAMES = ["inspect_geometry", "draft_analysis", "curvature_analysis", "thickness_analysis", "deviation_analysis", "edge_continuity", "verify_geometry", "raycast_part", "section_area", "boundary_normals", "exact_interference", "list_pmi", "add_pmi", "edit_pmi", "delete_pmi", "auto_pmi", "capture_pmi_view", "export_step"] as const;
