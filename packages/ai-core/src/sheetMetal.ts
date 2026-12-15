/**
 * R7-B: sheet-metal tools for agents. The part's rules, bends and checks as
 * data (sheet_metal_info), its flat pattern as JSON, DXF or SVG
 * (flat_pattern), and the rules changed in one call (set_sheet_metal_rules).
 * The geometry comes from the rebuild (gc-features regen/sheet.rs): the same
 * flat, bend table and checks the Component's Flat pattern panel shows, and
 * the same DXF the Export menu writes.
 */
import type { EngineHost, ToolDef, ToolResult } from "./engine";
import { show, type JsonSchema } from "./schema";
import type { BodyView, RegenView } from "./types";

type P2 = [number, number];

export interface SheetRules {
  material: string;
  gauge?: string;
  thickness: number;
  bend_radius: number;
  k_factor: number;
  allowance: string;
  allowance_value?: number;
  relief: string;
  relief_ratio: number;
  corner_relief: string;
  corner_relief_size: number;
  min_flange: number;
  source: string;
}

export interface SheetBend {
  id: string;
  face: string;
  faces: string[];
  feature: string;
  feature_name?: string;
  direction: "up" | "down";
  angle: number;
  radius: number;
  k_factor: number;
  allowance: number;
  deduction?: number;
  outside_setback?: number;
  length: number;
  line: [P2, P2];
  start: [P2, P2];
  end: [P2, P2];
}

export type FlatSeg =
  | { type: "line"; a: P2; b: P2 }
  | { type: "arc"; center: P2; radius: number; start_deg: number; end_deg: number }
  | { type: "circle"; center: P2; radius: number }
  | { type: "polyline"; points: P2[] };

export interface SheetFlat {
  frame: { origin: number[]; x: number[]; y: number[]; n: number[] };
  min: P2;
  max: P2;
  size: P2;
  area: number;
  loops: { outer: boolean; points: P2[]; edges: FlatSeg[] }[];
  bends: SheetBend[];
}

export interface SheetCheck {
  kind: string;
  message: string;
  fix: string;
  bend?: string;
  feature?: string;
  at?: P2;
  value?: number;
}

/** A body's `sheet` in the rebuild. */
export interface SheetView {
  thickness: number;
  bend_radius: number;
  k_factor: number;
  base_feature: string;
  rules: SheetRules;
  fixed_face: string;
  flat: SheetFlat | null;
  checks: SheetCheck[];
  /** Straight outer edges a flange or hem can start from. */
  edges?: { ref: string; face: string; length: number; start?: number[]; end?: number[]; mid: number[]; dir: number[]; side: "a" | "b" | "flange"; outline: boolean }[];
  unfolded_by?: string;
}

/** What a host adds for the file formats (the server writes them). */
export interface SheetHost {
  /** The flat pattern of `part` (or the first sheet) as a file the server writes. */
  exportFlat?(format: "dxf" | "svg", part?: string): Promise<{ text: string; filename?: string }>;
  writeFile?(path: string, bytes: Uint8Array): string;
}

/**
 * Gauge tables, as the server has them (gc-features regen/sheet/gauge.rs; a
 * Rust test checks every row here against it): material, gauge, thickness,
 * inside bend radius, K-factor.
 */
export const SHEET_GAUGES: readonly (readonly [string, string, number, number, number])[] = [
  ["mild_steel", "10", 3.416, 3.416, 0.44], ["mild_steel", "11", 3.038, 3.038, 0.44], ["mild_steel", "12", 2.657, 2.657, 0.44],
  ["mild_steel", "13", 2.278, 2.278, 0.44], ["mild_steel", "14", 1.897, 1.897, 0.44], ["mild_steel", "16", 1.519, 1.519, 0.44],
  ["mild_steel", "18", 1.214, 1.214, 0.44], ["mild_steel", "20", 0.912, 0.912, 0.44], ["mild_steel", "22", 0.759, 0.759, 0.44],
  ["mild_steel", "24", 0.607, 0.607, 0.44],
  ["aluminium_5052", "10", 2.588, 2.588, 0.43], ["aluminium_5052", "11", 2.304, 2.304, 0.43], ["aluminium_5052", "12", 2.052, 2.052, 0.43],
  ["aluminium_5052", "13", 1.829, 1.829, 0.43], ["aluminium_5052", "14", 1.628, 1.628, 0.43], ["aluminium_5052", "16", 1.29, 1.29, 0.43],
  ["aluminium_5052", "18", 1.024, 1.024, 0.43], ["aluminium_5052", "20", 0.813, 0.813, 0.43], ["aluminium_5052", "22", 0.643, 0.643, 0.43],
  ["aluminium_5052", "24", 0.511, 0.511, 0.43],
  ["stainless_304", "10", 3.571, 5.357, 0.45], ["stainless_304", "11", 3.175, 4.762, 0.45], ["stainless_304", "12", 2.778, 4.167, 0.45],
  ["stainless_304", "13", 2.381, 3.571, 0.45], ["stainless_304", "14", 1.984, 2.976, 0.45], ["stainless_304", "16", 1.587, 2.381, 0.45],
  ["stainless_304", "18", 1.27, 1.905, 0.45], ["stainless_304", "20", 0.953, 1.43, 0.45], ["stainless_304", "22", 0.794, 1.191, 0.45],
  ["stainless_304", "24", 0.635, 0.953, 0.45],
];

const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
const pt = (p: P2): P2 => [r4(p[0]), r4(p[1])];

export const sheetOf = (b: BodyView): SheetView | undefined => (b as BodyView & { sheet?: SheetView | null }).sheet ?? undefined;

/** The sheet bodies of a rebuild, or the one `part` names (id or name). */
export function sheetParts(regen: RegenView | null, part?: unknown): { bodies?: BodyView[]; error?: string } {
  if (!regen) return { error: "Sheet metal needs the geometry kernel (a Thrivima server); nothing has been rebuilt here." };
  const sheets = regen.bodies.filter((b) => sheetOf(b));
  if (!sheets.length) return { error: "No sheet-metal part here: start one with add_sheet_metal (a base flange from a sketch region) or add_convert_sheet_metal (from a shelled or thin solid)." };
  if (part == null || part === "") return { bodies: sheets };
  const key = String(part).replace(/^body:/, "");
  const b = sheets.find((x) => x.id === key || x.name === key);
  if (!b) return { error: `${show(part)} is not a sheet-metal part; sheet-metal parts: ${sheets.map((x) => `body:${x.id} (${x.name ?? x.id})`).join(", ")}.` };
  return { bodies: [b] };
}

/** The bend table rows an agent reads (mm, degrees). */
export function bendRows(flat: SheetFlat | null) {
  return (flat?.bends ?? []).map((b) => ({
    id: b.id,
    ref: b.face,
    ...(b.faces.length > 1 ? { refs: b.faces } : {}),
    feature: b.feature,
    ...(b.feature_name ? { feature_name: b.feature_name } : {}),
    direction: b.direction,
    angle_deg: r4(b.angle),
    inner_radius_mm: r4(b.radius),
    k_factor: r4(b.k_factor),
    allowance_mm: r4(b.allowance),
    ...(b.deduction != null ? { deduction_mm: r4(b.deduction) } : {}),
    length_mm: r4(b.length),
    line: [pt(b.line[0]), pt(b.line[1])],
  }));
}

export function sheetSummary(b: BodyView, regen: RegenView | null) {
  const s = sheetOf(b)!;
  const f = s.flat;
  const base = regen ? s.base_feature : s.base_feature;
  return {
    part: `body:${b.id}`,
    name: b.name ?? b.id,
    rules_feature: base,
    rules: {
      thickness_mm: r4(s.thickness),
      bend_radius_mm: r4(s.bend_radius),
      k_factor: r4(s.k_factor),
      allowance: s.rules.allowance,
      ...(s.rules.allowance_value != null ? { allowance_value_mm: r4(s.rules.allowance_value) } : {}),
      material: s.rules.material,
      ...(s.rules.gauge ? { gauge: s.rules.gauge } : {}),
      relief: s.rules.relief,
      relief_ratio: s.rules.relief_ratio,
      corner_relief: s.rules.corner_relief,
      corner_relief_size_mm: r4(s.rules.corner_relief_size),
      min_flange_mm: r4(s.rules.min_flange),
      source: s.rules.source,
    },
    fixed_face: `face:${s.fixed_face}`,
    ...(s.unfolded_by ? { unfolded_by: s.unfolded_by } : {}),
    flat: f ? { size_mm: pt(f.size), area_mm2: r4(f.area), min: pt(f.min), max: pt(f.max), holes: f.loops.filter((l) => !l.outer).length } : null,
    bends: bendRows(f),
    checks: s.checks,
    flange_edges: (s.edges ?? []).slice(0, 120).map((e) => ({
      ref: e.ref,
      face: e.face,
      side: e.side,
      outline: e.outline,
      length_mm: r4(e.length),
      ...(e.start ? { start_mm: e.start.map(r4) } : {}),
      ...(e.end ? { end_mm: e.end.map(r4) } : {}),
      mid_mm: e.mid.map(r4),
      along: e.dir.map(r4),
    })),
  };
}

const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });
const PART: JsonSchema = { type: "string", minLength: 1, description: "Sheet-metal part (body:<id> or its name); default every sheet-metal part (info) or the first one" };
const num = (description: string): JsonSchema => ({ type: ["number", "string"], description });

/** The rules set_sheet_metal_rules can change, by the base feature's parameter key. */
const RULE_KEYS: Record<string, JsonSchema> = {
  thickness: num("Sheet thickness (document length unit, or with a unit: \"2 mm\")"),
  bend_radius: num("Inside bend radius of every bend that does not set its own"),
  k_factor: num("K-factor, 0 to 1 (used when allowance is k_factor)"),
  material: { type: "string", enum: ["custom", "mild_steel", "aluminium_5052", "stainless_304"], description: "A material with a gauge table" },
  gauge: { type: "string", enum: ["none", "10", "11", "12", "13", "14", "16", "18", "20", "22", "24"], description: "Gauge from the material's table (sets thickness, radius and K); none keeps the typed sizes" },
  allowance: { type: "string", enum: ["k_factor", "bend_allowance", "bend_deduction"], description: "How the bend allowance is given" },
  allowance_value: num("The 90° bend allowance or bend deduction (with allowance bend_allowance or bend_deduction)"),
  relief: { type: "string", enum: ["rectangular", "obround", "tear", "none"], description: "Bend relief where a bend ends inside material" },
  relief_ratio: num("Bend relief width and depth as a multiple of the thickness"),
  corner_relief: { type: "string", enum: ["square", "round", "tear", "none"], description: "Relief where two bends meet at a corner" },
  corner_relief_size: num("Extra corner relief size (square) or hole radius (round; 0 = thickness)"),
  min_flange: num("Shortest flange the checks accept; \"auto\" = 2.5 t + r"),
};

/**
 * The tools. `editFeature` is the engine's edit_feature (same validation,
 * same rebuild check), so the rules change exactly as the dialog changes them.
 */
export function sheetMetalTools(host: EngineHost & SheetHost, editFeature: (args: Record<string, unknown>) => Promise<ToolResult>): ToolDef[] {
  return [
    {
      name: "sheet_metal_info",
      description:
        "A sheet-metal part as data: its rules (thickness, bend radius, K-factor or bend allowance/deduction, material and gauge, reliefs, minimum flange) and which feature holds them, the flat pattern's size, the bend table (each bend's ref, direction up/down, angle, inner radius, K, allowance, deduction, length, line in the flat), the bend checks (overlapping flat, short flange, missing relief, collision when folded) with what to change, and flange_edges: the straight outer edges add_flange and add_hem take (side a faces like the fixed face, b the other way, flange on a flange; outline false on the rim of a hole), with their middle and direction to tell them apart. Bend refs are faces: use them to measure or to find edges next to a bend.",
      parameters: obj({ part: PART, gauges: { type: "boolean", description: "Also list the gauge tables (material, gauge, thickness, radius, K)" } }),
      async run(args) {
        const { bodies, error } = sheetParts(host.regen(), args.part);
        if (!bodies) return { ok: false, error: error! };
        return {
          ok: true,
          parts: bodies.map((b) => sheetSummary(b, host.regen())),
          ...(args.gauges ? { gauges: SHEET_GAUGES.map(([material, gauge, t, r, k]) => ({ material, gauge, thickness_mm: t, bend_radius_mm: r, k_factor: k })) } : {}),
        };
      },
    },
    {
      name: "flat_pattern",
      description:
        "The flat pattern of a sheet-metal part. json: the outline (outer boundary and holes as exact lines, arcs and circles, plus a polyline each), the bend lines with the bend table, and the checks, in the flat's own millimetres. dxf: an AutoCAD R12 DXF with layers OUTLINE, INNER, BEND_UP, BEND_DOWN (dashed centre lines), BEND_EXTENT and ANNOTATION (\"B1 UP 90° R2\"), as the Export menu writes it. svg: the same drawing for a page. With path, dxf and svg are written to that file; without, the text comes back.",
      parameters: obj({
        part: PART,
        format: { type: "string", enum: ["json", "dxf", "svg"], description: "Default json" },
        path: { type: "string", minLength: 1, description: "Write dxf or svg to this file (absolute, or relative to the working directory)" },
      }),
      async run(args) {
        const { bodies, error } = sheetParts(host.regen(), args.part);
        if (!bodies) return { ok: false, error: error! };
        const b = bodies[0];
        const s = sheetOf(b)!;
        const format = (args.format as string | undefined) ?? "json";
        if (!s.flat) {
          const why = s.checks.find((c) => c.kind === "unfold_failed");
          return { ok: false, error: `${b.name ?? b.id} has no flat pattern${why ? `: ${why.message} ${why.fix}` : "."}` };
        }
        if (format === "json") {
          return {
            ok: true,
            part: `body:${b.id}`,
            size_mm: pt(s.flat.size),
            area_mm2: r4(s.flat.area),
            min: pt(s.flat.min),
            max: pt(s.flat.max),
            outline: s.flat.loops.map((l) => ({
              outer: l.outer,
              edges: l.edges.map((e) =>
                e.type === "line" ? { type: "line", a: pt(e.a), b: pt(e.b) }
                : e.type === "polyline" ? { type: "polyline", points: e.points.map(pt) }
                : e.type === "circle" ? { type: "circle", center: pt(e.center), radius: r4(e.radius) }
                : { type: "arc", center: pt(e.center), radius: r4(e.radius), start_deg: r4(e.start_deg), end_deg: r4(e.end_deg) }),
            })),
            bends: bendRows(s.flat),
            checks: s.checks,
          };
        }
        if (!host.exportFlat) return { ok: false, error: `The ${format.toUpperCase()} flat pattern is written by the Thrivima server; this host cannot reach one. Use format json for the same data.` };
        let file: { text: string; filename?: string };
        try {
          file = await host.exportFlat(format as "dxf" | "svg", b.id);
        } catch (e) {
          return { ok: false, error: `The server could not write the flat pattern: ${e instanceof Error ? e.message : String(e)}` };
        }
        const layers = format === "dxf" ? [...new Set([...file.text.matchAll(/\n8\n([A-Z_]+)\n/g)].map((m) => m[1]))] : undefined;
        if (typeof args.path === "string") {
          if (!host.writeFile) return { ok: false, error: "This host cannot write files; call without path to get the text." };
          const where = host.writeFile(args.path, new TextEncoder().encode(file.text));
          return { ok: true, part: `body:${b.id}`, format, path: where, bytes: file.text.length, ...(layers ? { layers } : {}), bends: s.flat.bends.length };
        }
        return { ok: true, part: `body:${b.id}`, format, ...(layers ? { layers } : {}), bends: s.flat.bends.length, content: file.text };
      },
    },
    {
      name: "set_sheet_metal_rules",
      description:
        "Change a sheet-metal part's rules in one step: thickness, bend radius, K-factor, or a 90° bend allowance or deduction, a material and gauge from the gauge tables, bend and corner relief, minimum flange. They are parameters of the part's Sheet metal base (or Convert) feature, changed as edit_feature changes them and checked by a rebuild; every bend and the flat follow. Returns the part as sheet_metal_info gives it.",
      parameters: obj({ part: PART, ...RULE_KEYS }),
      mutates: true,
      async run(args) {
        const { bodies, error } = sheetParts(host.regen(), args.part);
        if (!bodies) return { ok: false, error: error! };
        const b = bodies[0];
        const s = sheetOf(b)!;
        const tab = host.doc().tabs[host.tabId()];
        const f = tab?.kind.type === "part_studio" ? tab.kind.features[s.base_feature] : undefined;
        if (!f) return { ok: false, error: `The feature that holds ${b.name ?? b.id}'s rules (${s.base_feature}) is not in this Component.` };
        const def = host.catalog().find((d) => d.kind === f.kind);
        const keys = new Set(def?.params.map((p) => p.key));
        const params: Record<string, unknown> = {};
        const refused: string[] = [];
        for (const k of Object.keys(RULE_KEYS)) {
          if (args[k] === undefined) continue;
          if (keys.has(k)) params[k] = args[k];
          else refused.push(k);
        }
        if (refused.length) return { ok: false, error: `${f.name} (${def?.label ?? f.kind}) has no ${refused.join(", ")}; a converted part's rules are thickness, bend_radius and k_factor.` };
        if (!Object.keys(params).length) return { ok: false, error: `Nothing to change: give one of ${Object.keys(RULE_KEYS).join(", ")}.` };
        if (params.gauge && params.gauge !== "none" && !params.material && (f.params.material as { v?: string } | undefined)?.v === "custom") {
          return { ok: false, error: "A gauge comes from a material's table: give material too (mild_steel, aluminium_5052 or stainless_304)." };
        }
        const res = await editFeature({ feature: f.id, params });
        if (!res.ok) return res;
        const after = sheetParts(host.regen(), `body:${b.id}`).bodies?.[0];
        return { ...res, ...(after ? { sheet: sheetSummary(after, host.regen()) } : {}) };
      },
    },
  ];
}

type RunTool = (name: string, args: Record<string, unknown>) => Promise<ToolResult>;

/**
 * add_contour_flange: a sheet-metal part bent from an open profile (a U or hat
 * channel, a Z bracket, a clip) in one call. It is the thin extrude of the
 * profile with sharp corners, converted to sheet metal so every corner becomes
 * a bend with the radius and K-factor given: the same features a person would
 * add, so each stays editable. If a step fails, the steps before it are taken
 * back, so a failed call leaves the tree as it was.
 */
export function contourFlangeTool(run: RunTool): ToolDef {
  const P = { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 } as const;
  return {
    name: "add_contour_flange",
    description:
      "Make a sheet-metal part from an open profile in one call (a contour flange): points is the chain of the sheet's side, drawn on plane like create_sketch (plane:front x = +X, y = +Z: a U channel is [[0,40],[0,0],[60,0],[60,40]]); width is how far it runs across the plane (symmetric: half each side). Each corner becomes a bend of bend_radius (inside) with the K-factor; thickness goes to side left (of the chain, looking down the plane normal), right or mid. It adds a sketch, a thin Extrude and a Convert to sheet metal, so flanges, hems, sheet forms (add_sheet_form louvers and lances), holes, unfold/fold, flat_pattern and sheet_metal_info all work on it afterwards. Rolled (curved) sections: make them from short segments, or a bend_radius as big as the curve.",
    parameters: {
      type: "object",
      properties: {
        plane: { type: "string", minLength: 1, description: "Sketch plane: \"plane:top\", \"plane:front\", \"plane:right\", a Plane feature or a planar face (as create_sketch)" },
        points: { type: "array", items: P, minItems: 3, description: "The profile, an open chain of at least 3 points in the document unit on the plane; consecutive points must differ" },
        width: { type: ["number", "string"], description: "Length across the profile (along the plane normal), e.g. 40 or \"40 mm\"" },
        symmetric: { type: "boolean", description: "Run width/2 to each side of the plane (default false: along the normal, or against it with flip)" },
        flip: { type: "boolean", description: "Run against the plane normal" },
        thickness: { type: ["number", "string"], description: "Sheet thickness (default 1.5 mm)" },
        bend_radius: { type: ["number", "string"], description: "Inside bend radius at every corner (default 1.5 mm)" },
        k_factor: { type: ["number", "string"], description: "K-factor (default 0.44)" },
        side: { type: "string", enum: ["left", "right", "mid"], description: "Which side of the chain the thickness goes (default left)" },
        name: { type: "string", minLength: 1, description: "Name for the features (default \"Contour flange\")" },
      },
      required: ["plane", "points", "width"],
      additionalProperties: false,
    } as JsonSchema,
    example: { plane: "plane:front", points: [[0, 40], [0, 0], [60, 0], [60, 40]], width: 50, thickness: 1.5, bend_radius: 2 },
    mutates: true,
    async run(args) {
      const pts = (args.points as P2[]).map((p) => [Number(p[0]), Number(p[1])] as P2);
      for (let i = 1; i < pts.length; i++)
        if (Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]) < 1e-6) return { ok: false, error: `points ${i - 1} and ${i} are the same: every segment needs a length.` };
      const name = typeof args.name === "string" && args.name.trim() ? args.name.trim() : "Contour flange";
      const made: string[] = [];
      const undo = async (error: string): Promise<ToolResult> => {
        if (made.length) await run("delete_feature", { features: [...made].reverse(), confirmed: true });
        return { ok: false, error };
      };
      const sketch = await run("create_sketch", { plane: args.plane, name: `${name} profile`, entities: [{ type: "polyline", id: "p", points: pts, closed: false, fixed: true }] });
      if (!sketch.ok) return { ok: false, error: `The profile sketch failed: ${sketch.error}` };
      const sk = (sketch.feature as { id: string }).id;
      made.push(sk);
      const thin = args.side === "right" ? "other_side" : args.side === "mid" ? "midplane" : "one_side";
      const thickness = args.thickness ?? "1.5 mm";
      const ex = await run("add_extrude", {
        name: `${name} sheet`, operation: "new", profiles: [], thin, thickness,
        thin_curves: pts.slice(1).map((_, i) => `sline:${sk}:p_e${i + 1}`),
        depth: args.width, ...(args.symmetric ? { end: "symmetric" } : {}), ...(args.flip ? { flip: true } : {}),
      });
      if (!ex.ok) return undo(`The thin extrude failed: ${ex.error}`);
      const exId = (ex.feature as { id: string }).id;
      made.push(exId);
      // The fixed face: the biggest planar face made by the first segment.
      const faces = ((ex.faces ?? []) as { ref: string; type?: string; area_mm2?: number }[])
        .filter((f) => f.type === "plane" && f.ref.startsWith(`face:${exId}.side.p_e1`))
        .sort((a, b) => (b.area_mm2 ?? 0) - (a.area_mm2 ?? 0));
      if (!faces.length) return undo("The thin extrude made no face for the first segment to hold fixed.");
      const conv = await run("add_convert_sheet_metal", {
        name, fixed_face: [faces[0].ref], thickness, bend_radius: args.bend_radius ?? "1.5 mm", ...(args.k_factor !== undefined ? { k_factor: args.k_factor } : {}),
      });
      if (!conv.ok) return undo(`Converting to sheet metal failed: ${conv.error}`);
      made.push((conv.feature as { id: string }).id);
      const info = await run("sheet_metal_info", {});
      const part = ((info.parts ?? []) as Record<string, unknown>[]).at(-1);
      return {
        ...conv,
        summary: `Added ${name}: ${pts.length - 2} bend${pts.length === 3 ? "" : "s"} from a ${pts.length - 1}-segment profile`,
        features: made,
        ...(part ? { sheet: { flat: part.flat, bends: part.bends, checks: part.checks } } : {}),
      };
    },
  };
}
