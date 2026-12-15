/**
 * The sketch DSL: how a model draws. It names whole shapes (rectangle, slot,
 * polygon, ellipse, spline, bolt circle, circle by diameter) and gets back
 * named handles for their parts ("plate.top", "plate.bottom_left",
 * "slot.start"), adds constraints and dimensions by those names, patterns and
 * offsets what it drew, and compiles to gc-sketch JSON. The host solves the
 * result with the real solver before anything is committed, and the report
 * says how defined the sketch is, in the model's own names.
 *
 * Compound shapes come with the constraints that make them that shape
 * (horizontal sides, tangent ends, equal edges) and with a dimension for every
 * size given; `fixed: true` pins their anchor, so a shape with sizes and
 * `fixed` is fully defined on its own. Where the sketcher has a tool for the
 * same thing (arc slot, polygon, patterns, offset) the DSL runs that tool's
 * own pure module (sketchKit.ts) and renames what it made to handles, so the
 * result is what the user would have drawn and the sketcher can edit it.
 *
 * Numbers without a unit are in the document's length unit; the sketch JSON
 * is always millimetres.
 */
import { evalNumber, lengthWithBareUnits, mentionsVariable, normalizeExpr, type Evaluator } from "./expr";
import { didYouMean, show, type JsonSchema } from "./schema";
import {
  arcSlot,
  editPattern,
  ellipsePoint,
  finishEdit,
  generatePattern,
  hiddenIds,
  isRef,
  normalizeRefs,
  offset as offsetChain,
  offsetSource,
  orderChain,
  patternsOf,
  polygonShape,
  REF_ORIGIN,
  REF_X,
  REF_Y,
  visibleSketch,
  withRefs,
  type Direction,
  type OffsetSource,
  type PatternSpec,
} from "./sketchKit";
import type { Region, SConstraint, SEntity, SolveResult, Sketch } from "./types";
import { compilePostOperation, compileVocabEntity, compileVocabOperation, POST_OPERATIONS, VOCAB_ENTITY_SCHEMAS, VOCAB_ENTITY_TYPES, VOCAB_OPERATION_SCHEMAS, VOCAB_OPERATION_TYPES, type VocabApi } from "./sketchVocab";
import { fromMm, mmPer, type LengthUnit } from "./units";

export type XY = [number, number];
export type Num = number | string;

type Common = { id: string; fixed?: boolean; construction?: boolean };

export type EntityInput =
  | ({ type: "point"; at: XY } & Common)
  | ({ type: "line"; from: XY; to: XY } & Common)
  | ({ type: "circle"; center: XY; diameter?: Num; radius?: Num } & Common)
  | ({ type: "arc"; center: XY; radius: Num; start_angle: number; end_angle: number } & Common)
  | ({ type: "rectangle"; center?: XY; corner?: XY; width: Num; height: Num; angle?: number } & Common)
  | ({ type: "slot"; center: XY; length: Num; width: Num; angle?: number } & Common)
  | ({ type: "arc_slot"; center: XY; radius: Num; start_angle: number; end_angle: number; width: Num } & Common)
  | ({ type: "polygon"; center: XY; sides: number; radius: Num; fit?: "inscribed" | "circumscribed"; angle?: number } & Common)
  | ({ type: "polyline"; points: XY[]; closed?: boolean } & Common)
  | ({ type: "ellipse"; center: XY; major_radius: Num; minor_radius: Num; angle?: number } & Common)
  | ({ type: "elliptical_arc"; center: XY; major_radius: Num; minor_radius: Num; angle?: number; start_angle: number; end_angle: number } & Common)
  | ({ type: "spline"; points: XY[]; through?: boolean; degree?: number; closed?: boolean } & Common)
  | ({ type: "bolt_circle"; center: XY; pitch_diameter: Num; count: number; hole_diameter: Num; start_angle?: number } & Common);

export type ConstraintInput = { name?: string } & (
  | { type: "coincident"; a: string; b: string }
  | { type: "horizontal" | "vertical"; line?: string; a?: string; b?: string }
  | { type: "parallel" | "perpendicular" | "equal" | "tangent" | "concentric"; a: string; b: string }
  | { type: "point_on_line" | "midpoint"; point: string; line: string }
  | { type: "point_on_circle"; point: string; circle: string }
  | { type: "point_on_curve"; point: string; curve: string }
  | { type: "curvature"; a: string; b: string; g3?: boolean }
  | { type: "pierce"; point: string; curve: string }
  | { type: "symmetric"; a: string; b: string; line: string }
  | { type: "fix"; point: string; at?: XY }
  | { type: "distance" | "horizontal_distance" | "vertical_distance"; a: string; b: string; value: Num }
  | { type: "point_line_distance"; point: string; line: string; value: Num }
  | { type: "line_distance"; a: string; b: string; value: Num }
  | { type: "length"; line: string; value: Num }
  | { type: "radius" | "diameter"; circle: string; value: Num }
  | { type: "major_radius" | "minor_radius"; ellipse: string; value: Num }
  | { type: "angle"; a: string; b: string; value: Num }
  | { type: "equal_angle"; a: string; b: string; c: string; d: string }
);

type Dir = "x" | "-x" | "y" | "-y" | string | number;

export type OperationInput =
  | { type: "linear_pattern"; id: string; of: string[]; direction: Dir; count: number; spacing: Num; second?: { direction: Dir; count: number; spacing: Num } }
  | { type: "circular_pattern"; id: string; of: string[]; center: string; count: number; angle?: number }
  | { type: "offset"; id: string; of: string[]; distance: Num; side?: "outside" | "inside" | "left" | "right" | "both" }
  | { type: "edit_pattern"; pattern: string; count?: number; spacing?: Num; angle?: number; second_count?: number; second_spacing?: Num };

export interface SketchInput {
  entities?: EntityInput[];
  constraints?: ConstraintInput[];
  operations?: OperationInput[];
}

// ------------------------------------------------------------------ schema

const xy: JsonSchema = {
  type: "array",
  items: { type: "number" },
  minItems: 2,
  maxItems: 2,
  description: "[x, y] on the sketch plane, in the document unit",
};
const num = (description: string): JsonSchema => ({
  type: ["number", "string"],
  format: "expression",
  description: `${description}: a number in the document unit, or an expression such as "10 mm" or "width / 2" (with a variable, the sketch then follows it)`,
});
const deg = (description: string): JsonSchema => ({ type: "number", description: `${description}, degrees counter-clockwise from +X` });
const id: JsonSchema = { type: "string", pattern: "^[A-Za-z][A-Za-z0-9_]*$", description: "your name for it: a letter, then letters, digits or _" };
const common = {
  id,
  construction: { type: "boolean", description: "Construction geometry: guides only, never part of a region" },
  fixed: { type: "boolean", description: "Pin it where it is (its centre, corner or points), so it cannot move" },
};
const shape = (type: string, props: Record<string, JsonSchema>, required: string[], description: string): JsonSchema => ({
  type: "object",
  description,
  properties: { type: { const: type, description: type }, ...common, ...props },
  required: ["type", "id", ...required],
  additionalProperties: false,
});

export const ENTITY_SCHEMA: JsonSchema = {
  anyOf: [
    shape("point", { at: xy }, ["at"], "point: a sketch point (hole centres). Handle: <id>"),
    shape("line", { from: xy, to: xy }, ["from", "to"], "line: handles <id>, <id>.start, <id>.end"),
    shape("circle", { center: xy, diameter: num("Diameter"), radius: num("Radius") }, ["center"], "circle: give diameter or radius. Handles <id>, <id>.center"),
    shape("arc", { center: xy, radius: num("Radius"), start_angle: deg("Start"), end_angle: deg("End") }, ["center", "radius", "start_angle", "end_angle"], "arc counter-clockwise from start_angle to end_angle. Handles <id>, <id>.center, <id>.start, <id>.end"),
    shape("rectangle", { center: xy, corner: xy, width: num("Width along X"), height: num("Height along Y"), angle: deg("Rotation (default 0)") }, ["width", "height"], "rectangle by its center (a centre rectangle) or its bottom-left corner. Handles <id>.bottom/right/top/left (lines), <id>.bottom_left/bottom_right/top_right/top_left, <id>.center"),
    shape("slot", { center: xy, length: num("Centre-to-centre length"), width: num("Width (end diameter)"), angle: deg("Direction (default 0)") }, ["center", "length", "width"], "straight slot (obround). Overall length = length + width. Handles <id>.top, <id>.bottom, <id>.start_arc, <id>.end_arc, <id>.start, <id>.end (end centres), <id>.center, <id>.axis"),
    shape("arc_slot", { center: xy, radius: num("Radius of the slot's centre line"), start_angle: deg("Where it starts"), end_angle: deg("Where it ends, counter-clockwise from the start"), width: num("Width") }, ["center", "radius", "start_angle", "end_angle", "width"], "slot bent round a centre. Handles <id>.center, <id>.start, <id>.end (cap centres), <id>.outer, <id>.inner, <id>.start_cap, <id>.end_cap, <id>.start_radius, <id>.end_radius"),
    shape("polygon", { center: xy, sides: { type: "integer", minimum: 3, maximum: 64, description: "number of sides" }, radius: num("Radius of its circle"), fit: { type: "string", enum: ["inscribed", "circumscribed"], description: "inscribed (default): corners on the circle, radius = centre to corner; circumscribed: sides touch the circle, radius = centre to the middle of a side (half the distance across flats)" }, angle: deg("Rotation; 0 puts a flat edge at the bottom") }, ["center", "sides", "radius"], "regular polygon. Handles <id>.e1…eN (edges, e1 at the bottom), <id>.v1…vN, <id>.center, <id>.circle"),
    shape("polyline", { points: { type: "array", items: xy, minItems: 2, description: "vertices in order" }, closed: { type: "boolean", description: "close back to the first point (default true)" } }, ["points"], "open or closed chain of lines. Handles <id>.e1…, <id>.v1…"),
    shape("ellipse", { center: xy, major_radius: num("Major radius (half the long axis)"), minor_radius: num("Minor radius (half the short axis)"), angle: deg("Direction of the major axis (default 0)") }, ["center", "major_radius", "minor_radius"], "ellipse. A 40×20 ellipse has major_radius 20, minor_radius 10. Handles <id>, <id>.center, <id>.major (end of the major axis), <id>.minor, <id>.major_axis"),
    shape("elliptical_arc", { center: xy, major_radius: num("Major radius"), minor_radius: num("Minor radius"), angle: deg("Direction of the major axis (default 0)"), start_angle: deg("Start, measured from the major axis"), end_angle: deg("End, measured from the major axis") }, ["center", "major_radius", "minor_radius", "start_angle", "end_angle"], "piece of an ellipse, counter-clockwise from start_angle to end_angle. Handles <id>, <id>.center, <id>.major, <id>.start, <id>.end, <id>.major_axis"),
    shape("spline", { points: { type: "array", items: xy, minItems: 2, description: "the points, in order" }, through: { type: "boolean", description: "true (default): the curve passes through the points; false: they are its control points" }, degree: { type: "integer", minimum: 2, maximum: 5, description: "default 3" }, closed: { type: "boolean", description: "end back at the first point, making a closed profile (default false)" } }, ["points"], "smooth curve. Handles <id>, <id>.p1…pN, <id>.start, <id>.end"),
    shape("bolt_circle", { center: xy, pitch_diameter: num("Diameter of the circle the hole centres sit on"), count: { type: "integer", minimum: 2, maximum: 200, description: "number of holes" }, hole_diameter: num("Hole diameter"), start_angle: deg("Where the first hole sits (default 0)") }, ["center", "pitch_diameter", "count", "hole_diameter"], "N equal holes evenly spaced on a construction pitch circle (a circular sketch pattern: change its count with edit_pattern). Handles <id>.h1…hN (circles), <id>.h1.center…, <id>.center, <id>.pitch"),
    // feat/sketch-depth: more ways to draw (sketchVocab.ts; sketch_vocabulary has a worked example of each).
    ...VOCAB_ENTITY_SCHEMAS,
  ],
};

const ref = (description: string): JsonSchema => ({ type: "string", minLength: 1, description });
const pt = ref('a point handle: "origin", a point id, "<line>.start", "<circle>.center", "<rect>.bottom_left", …');
const ln = ref('a line handle: a line id, "<rect>.top", "<polygon>.e1", "x_axis", "y_axis", …');
const cr = ref("a circle or arc handle");
const name = { type: "string", description: "Optional name for this dimension, to change it later with edit_sketch" } as JsonSchema;
const c = (type: string | string[], props: Record<string, JsonSchema>, required: string[], description: string): JsonSchema => ({
  type: "object",
  description,
  properties: { type: typeof type === "string" ? { const: type } : { type: "string", enum: type }, name, ...props },
  required: ["type", ...required],
  additionalProperties: false,
});

export const CONSTRAINT_SCHEMA: JsonSchema = {
  anyOf: [
    c("coincident", { a: pt, b: pt }, ["a", "b"], "coincident points"),
    c(["horizontal", "vertical"], { line: ln, a: pt, b: pt }, [], "a horizontal or vertical line (line), or two points level with each other (horizontal: same Y) or one above the other (vertical: same X) (a and b)"),
    c(["parallel", "perpendicular", "equal", "tangent", "concentric"], { a: ref("an entity handle"), b: ref("an entity handle") }, ["a", "b"], "parallel / perpendicular lines, equal length or radius, tangent (lines, circles, arcs, ellipses), concentric"),
    c(["point_on_line", "midpoint"], { point: pt, line: ln }, ["point", "line"], "point on a line, or at its midpoint"),
    c("point_on_circle", { point: pt, circle: cr }, ["point", "circle"], "point on a circle or arc"),
    c("point_on_curve", { point: pt, curve: ref("any curve: line, circle, arc, ellipse, elliptical arc or spline") }, ["point", "curve"], "point on any curve"),
    c("curvature", { a: ref("a spline handle"), b: ref("a line, arc, circle, ellipse or spline that meets it end to end"), g3: { type: "boolean", description: "Also match how fast the curvature changes (G3); against a line this needs a control-point spline of degree 4 or more" } }, ["a", "b"], "curvature continuity (G2) where a spline meets another curve: tangent there with the same curvature"),
    c("pierce", { point: pt, curve: ref('a model curve that crosses the sketch plane: "edge:<name>", "curve:<feature>[:<curve>]" or "ctx:<context>:<key>"') }, ["point", "curve"], "the point sits where the curve passes through the sketch plane, and follows it when the model changes (it is fixed in the sketch)"),
    c("symmetric", { a: pt, b: pt, line: ln }, ["a", "b", "line"], "a and b mirror each other across line"),
    c("fix", { point: pt, at: xy }, ["point"], "pin a point (at its current position, or at [x, y])"),
    c(["distance", "horizontal_distance", "vertical_distance"], { a: pt, b: pt, value: num("Distance") }, ["a", "b", "value"], "distance between two points (signed b − a for horizontal/vertical)"),
    c("point_line_distance", { point: pt, line: ln, value: num("Distance") }, ["point", "line", "value"], "distance from a point to a line (at any angle)"),
    c("line_distance", { a: ln, b: ln, value: num("Distance") }, ["a", "b", "value"], "distance between two parallel lines (at any angle)"),
    c("length", { line: ln, value: num("Length") }, ["line", "value"], "line length"),
    c(["radius", "diameter"], { circle: cr, value: num("Size") }, ["circle", "value"], "radius or diameter of a circle or arc"),
    c(["major_radius", "minor_radius"], { ellipse: ref("an ellipse or elliptical arc handle"), value: num("Radius") }, ["ellipse", "value"], "an ellipse's major or minor radius"),
    c("angle", { a: ln, b: ln, value: { type: ["number", "string"], description: "degrees from line a to line b, counter-clockwise" } }, ["a", "b", "value"], "angle between lines"),
    c("equal_angle", { a: ln, b: ln, c: ln, d: ln }, ["a", "b", "c", "d"], "the angle from a to b equals the angle from c to d"),
  ],
};

const dirSchema: JsonSchema = {
  type: ["string", "number"],
  description: '"x", "-x", "y", "-y", a line handle (along it), or an angle in degrees',
};

export const OPERATION_SCHEMA: JsonSchema = {
  anyOf: [
    {
      type: "object",
      description: "linear sketch pattern: copies of shapes in a row (or a grid with second). The copies follow the originals and the spacing is a dimension. Handles of the copies: <id>_<source>_<n> (n = 2…count)",
      properties: {
        type: { const: "linear_pattern" },
        id,
        of: { type: "array", items: { type: "string" }, minItems: 1, description: "Handles of the shapes, entities or points to copy" },
        direction: dirSchema,
        count: { type: "integer", minimum: 2, maximum: 201, description: "Copies along the direction, the original included" },
        spacing: num("Between neighbours (negative goes the other way)"),
        second: {
          type: "object",
          description: "A second direction, for a grid",
          properties: { direction: dirSchema, count: { type: "integer", minimum: 1, maximum: 201 }, spacing: num("Between neighbours") },
          required: ["direction", "count", "spacing"],
          additionalProperties: false,
        },
      },
      required: ["type", "id", "of", "direction", "count", "spacing"],
      additionalProperties: false,
    },
    {
      type: "object",
      description: "circular sketch pattern: copies turned about a point, tied to the originals by an angle dimension and equal angles. Handles of the copies: <id>_<source>_<n>",
      properties: {
        type: { const: "circular_pattern" },
        id,
        of: { type: "array", items: { type: "string" }, minItems: 1, description: "Handles of the shapes, entities or points to copy" },
        center: pt,
        count: { type: "integer", minimum: 2, maximum: 201, description: "Copies round the centre, the original included" },
        angle: { type: "number", description: "Total angle in degrees: 360 (default) spreads them round the full circle" },
      },
      required: ["type", "id", "of", "center", "count"],
      additionalProperties: false,
    },
    {
      type: "object",
      description: "offset: a copy of a chain of lines and arcs (or a circle) at a distance, held there by one dimension <id>.distance; an ellipse, elliptical arc or spline gives a spline through its true offset, with no dimension. Handles of the copies: <id>_<source>",
      properties: {
        type: { const: "offset" },
        id,
        of: { type: "array", items: { type: "string" }, minItems: 1, description: "A shape (\"plate\"), a circle, an ellipse or spline, one line or arc of a profile (the whole connected chain is taken), or lines and arcs joined end to end" },
        distance: num("Offset distance"),
        side: { type: "string", enum: ["outside", "inside", "left", "right", "both"], description: "outside (default) or inside for a closed chain, circle or ellipse; left or right of an open chain's or curve's direction; or both" },
      },
      required: ["type", "id", "of", "distance"],
      additionalProperties: false,
    },
    {
      type: "object",
      description: "change a sketch pattern (or bolt circle) made earlier: its count, spacing or total angle. The copies are made again",
      properties: {
        type: { const: "edit_pattern" },
        pattern: { type: "string", description: "The pattern's (or bolt circle's) id" },
        count: { type: "integer", minimum: 2, maximum: 201 },
        spacing: num("New spacing (linear)"),
        angle: { type: "number", description: "New total angle, degrees (circular)" },
        second_count: { type: "integer", minimum: 1, maximum: 201 },
        second_spacing: num("New spacing in the second direction"),
      },
      required: ["type", "pattern"],
      additionalProperties: false,
    },
    ...VOCAB_OPERATION_SCHEMAS,
  ],
};

/**
 * One line per variant of an anyOf schema: its type(s), required and optional fields, and what it
 * is. Agents read this instead of create_sketch's full schema (about 60 KB), which they ended up
 * filtering with scripts in the MCP benchmark. Generated from the schema, so it cannot drift.
 */
export function schemaSummary(schema: JsonSchema): string[] {
  const COMMON = new Set(["type", "id", "name", "construction", "fixed"]);
  return ((schema.anyOf ?? []) as JsonSchema[]).map((v) => {
    const props = (v.properties ?? {}) as Record<string, JsonSchema>;
    const t = props.type as JsonSchema | undefined;
    const types = t?.const != null ? String(t.const) : Array.isArray(t?.enum) ? (t!.enum as unknown[]).join(" | ") : "?";
    const req = ((v.required ?? []) as string[]).filter((k) => !COMMON.has(k));
    const opt = Object.keys(props).filter((k) => !COMMON.has(k) && !req.includes(k));
    const what = typeof v.description === "string" ? v.description.replace(/^[a-z_| ]+: /, "") : "";
    return `${types}: ${req.length ? req.join(", ") : "(no fields)"}${opt.length ? ` [${opt.join(", ")}]` : ""}${what ? ` - ${what}` : ""}`;
  });
}

// ------------------------------------------------------------------ compile

export interface Compiled {
  sketch: Sketch;
  construction: string[];
  /** Handle → internal id, for every point and entity the input named. */
  handles: Map<string, string>;
  issues: { path: string; message: string }[];
  /** What the vocabulary's shapes and operations measured (deviation, DOF, gaps, counts), for the tool result. */
  measured: Record<string, unknown>[];
}

interface Ctx {
  variables: Record<string, string>;
  evaluate?: Evaluator;
  /** The document's length unit: bare numbers and coordinates are in it. Default mm. */
  unit?: LengthUnit;
  /** The solver, for operations that try constraints (auto_constrain). */
  solve?: (s: Sketch) => SolveResult;
}

/** Internal ids are the handles with "." made "_" ("plate.top" → "plate_top"); region ids and face names use them. */
export const internalId = (handle: string) => handle.replace(/\./g, "_");

const rad = (a: number) => (a * Math.PI) / 180;
const add2 = (a: XY, b: XY): XY => [a[0] + b[0], a[1] + b[1]];
const polar = (c: XY, r: number, degrees: number): XY => [c[0] + r * Math.cos(rad(degrees)), c[1] + r * Math.sin(rad(degrees))];
/** Degrees in [0, 360). */
const norm360 = (a: number) => ((a % 360) + 360) % 360;

/** The handles of the sketch origin and axes, which the sketcher shows as its own (refs.ts). */
const REF_HANDLES: Record<string, string> = { origin: REF_ORIGIN, x_axis: REF_X, y_axis: REF_Y };
const REF_LABELS: Record<string, string> = { [REF_ORIGIN]: "origin", [REF_X]: "x_axis", [REF_Y]: "y_axis" };

type MetaSketch = Sketch & { helpers?: { id: string; owners: string[]; any?: boolean }[]; patterns?: ReturnType<typeof patternsOf>; projections?: ({ ref: string } & Record<string, string>)[] };

/**
 * Compile DSL entities, operations and constraints onto `base` (empty for a
 * new sketch). Positions are where the input put them; the caller solves the
 * result. The sketcher's metadata (pattern definitions, hidden helpers) is
 * kept and tidied as the sketcher's own commit does.
 */
export function compileSketch(input: SketchInput, ctx: Ctx, base: Sketch = { points: [], entities: [], constraints: [] }, baseConstruction: string[] = []): Compiled {
  const unit = ctx.unit ?? "mm";
  const k = mmPer(unit);
  const P = (p: XY): XY => [p[0] * k, p[1] * k];
  // The whole sketch being built; a sketcher module may replace it with its result.
  let cur: MetaSketch = { ...base, points: base.points.map((p) => ({ ...p })), entities: base.entities.map((e) => ({ ...e })), constraints: base.constraints.map((x) => ({ ...x })) };
  const construction = new Set(baseConstruction);
  const handles = new Map<string, string>();
  const issues: Compiled["issues"] = [];
  const measured: Compiled["measured"] = [];
  const taken = new Set<string>();
  const sync = () => {
    taken.clear();
    for (const p of cur.points) taken.add(p.id);
    for (const e of cur.entities) taken.add(e.id);
  };
  sync();
  for (const id of taken) handles.set(id, id);
  for (const [h, rid] of Object.entries(REF_HANDLES)) if (taken.has(rid)) handles.set(h, rid);

  let clash = false;
  const value = (v: Num, path: string, kind: "length" | "angle" = "length", zero = false): { n: number; expr?: string } | null => {
    // "l_upper - 1": the bare 1 is in the document unit, as the app's typed values read it (R5F-07).
    if (typeof v === "string" && kind === "length") v = lengthWithBareUnits(v, ctx.variables, ctx.evaluate, unit) ?? v;
    const n = evalNumber(v, kind, ctx.variables, ctx.evaluate, unit);
    if (n == null) {
      const r = typeof v === "string" && ctx.evaluate ? ctx.evaluate(normalizeExpr(v), ctx.variables) : null;
      const unknown = r?.error ? /unknown variable `([^`]+)`/.exec(r.error)?.[1] : undefined;
      const why = unknown
        ? `uses the variable ${show(unknown)}, which does not exist${Object.keys(ctx.variables).length ? ` (variables: ${Object.keys(ctx.variables).join(", ")})` : ""}`
        : r?.dim && r.dim !== kind && !r.error ? `is ${r.dim === "angle" ? "an angle" : r.dim === "length" ? "a length" : "a plain number"}, not ${kind === "length" ? "a length" : "an angle"}`
          : `does not evaluate to a ${kind}${r?.error ? ` (${r.error})` : ""}`;
      issues.push({ path, message: `${show(v)} ${why}${kind === "length" ? '; lengths look like 12, "12 mm", "width / 2" or "width - 1 mm"' : '; angles look like 30 or "30 deg"'}` });
      return null;
    }
    if (kind === "length" && !zero && !(Math.abs(n) > 1e-9)) {
      issues.push({ path, message: "must not be zero" });
      return null;
    }
    const expr = typeof v === "string" && mentionsVariable(v, ctx.variables) ? normalizeExpr(v) : undefined;
    return { n, expr };
  };
  const claim = (pid: string, path: string) => {
    if (taken.has(pid)) {
      if (!clash) issues.push({ path, message: `${show(pid)} is already used in this sketch; pick another id` });
      clash = true;
      return false;
    }
    taken.add(pid);
    return true;
  };
  let path = "";
  const point = (handle: string, at: XY, fixed = false) => {
    const pid = internalId(handle);
    claim(pid, `${path}.id`);
    cur.points.push({ id: pid, x: at[0], y: at[1] });
    handles.set(handle, pid);
    if (fixed) cur.constraints.push({ type: "fix", p: pid, x: at[0], y: at[1] });
    return pid;
  };
  const entity = (handle: string, e: SEntity, constr?: boolean) => {
    claim(e.id, `${path}.id`);
    cur.entities.push(e);
    handles.set(handle, e.id);
    if (constr) construction.add(e.id);
    return e.id;
  };
  const line = (handle: string, p1: string, p2: string, constr?: boolean) => entity(handle, { type: "line", id: internalId(handle), p1, p2 }, constr);
  const push = (...ks: SConstraint[]) => cur.constraints.push(...ks);
  const dim = (x: SConstraint, nm: string, expr?: string) => {
    push({ ...x, name: nm, ...(expr ? { expr } : {}) } as SConstraint);
  };
  /** The origin and axes as the sketcher's reference geometry (fixed, construction), added on first use. */
  const refId = (rid: string) => {
    if (!cur.points.some((p) => p.id === REF_ORIGIN)) {
      cur = withRefs(cur) as MetaSketch;
      sync();
      for (const [h, r] of Object.entries(REF_HANDLES)) handles.set(h, r);
    }
    return rid;
  };
  /** Points `line` (drawn p1 → p2 at `angle`) that way: horizontal or vertical when it is, else an angle dimension from the X axis. */
  const orient = (ln: string, angle: number, nm: string) => {
    const a = norm360(angle) % 180;
    if (a < 1e-9 || 180 - a < 1e-9) push({ type: "horizontal", line: ln });
    else if (Math.abs(a - 90) < 1e-9) push({ type: "vertical", line: ln });
    else dim({ type: "angle", a: refId(REF_X), b: ln, deg: angle }, nm);
  };

  /** What a sketcher module made, renamed to handles. `name` gives a new id its name (or null for the default). */
  const adopt = (next: Sketch, nextConstruction: Iterable<string>, prefix: string, name: (id: string, kind: "point" | "entity" | "helper") => string | null) => {
    const hidden = hiddenIds(next);
    const map = new Map<string, string>();
    let nh = 0, nq = 0;
    // Names still in use after the module ran (an edited pattern's old copies are gone, so their names are free again).
    const used = new Set([...next.points.map((p) => p.id), ...next.entities.map((e) => e.id)].filter((x) => taken.has(x)));
    const uniq = (want: string) => {
      let out = want, i = 2;
      while (used.has(out)) out = `${want}_${i++}`;
      used.add(out);
      return out;
    };
    for (const e of next.entities) {
      if (taken.has(e.id)) continue;
      const kind = hidden.has(e.id) ? "helper" : "entity";
      map.set(e.id, uniq(name(e.id, kind) ?? `${prefix}_k${++nh}`));
    }
    for (const p of next.points) {
      if (taken.has(p.id)) continue;
      map.set(p.id, uniq(name(p.id, "point") ?? `${prefix}_q${++nq}`));
    }
    cur = renameIds(next as MetaSketch, map);
    for (const c of nextConstruction) construction.add(map.get(c) ?? c);
    sync();
    for (const v of map.values()) handles.set(v, v);
    return map;
  };

  // "origin", "x_axis", "y_axis": the sketcher's reference geometry (a sketch from before keeps its own fixed "origin" point).
  const resolve = (handle: unknown, at: string, want: "point" | "line" | "round" | "ellipse" | "curve" | "any"): string | null => {
    if (typeof handle !== "string" || !handle.trim()) {
      issues.push({ path: at, message: "needs a handle" });
      return null;
    }
    const h = handle.trim();
    if (REF_HANDLES[h] && !(h === "origin" && taken.has("origin"))) refId(REF_HANDLES[h]);
    const rid = h === "origin" && taken.has("origin") ? "origin" : REF_HANDLES[h];
    const found = rid ?? handles.get(h) ?? (taken.has(internalId(h)) ? internalId(h) : taken.has(h) ? h : undefined);
    if (!found) {
      const hint = didYouMean(h, [...handles.keys()].filter((x) => !isRef(x)));
      issues.push({ path: at, message: `${show(h)} is not in this sketch${hint ? `; did you mean ${show(hint)}?` : ""}` });
      return null;
    }
    const isPoint = cur.points.some((p) => p.id === found);
    const ent = cur.entities.find((x) => x.id === found);
    const ok = want === "any" ? true
      : want === "point" ? isPoint
      : want === "line" ? ent?.type === "line"
      : want === "round" ? ent?.type === "circle" || ent?.type === "arc"
      : want === "ellipse" ? ent?.type === "ellipse" || ent?.type === "elliptical_arc"
      : !!ent;
    if (!ok) {
      const kind = ent?.type.replace("_", " ");
      const what = isPoint ? "a point" : kind ? `${/^[aeiou]/.test(kind) ? "an" : "a"} ${kind}` : "something else";
      const need = { point: "a point", line: "a line", round: "a circle or arc", ellipse: "an ellipse or elliptical arc", curve: "a curve", any: "" }[want];
      const example = want === "point" && ent ? ` (for example ${show(`${h}.${ent.type === "line" ? "start" : ent.type === "spline" ? "p1" : "center"}`)})` : "";
      const tip = want === "round" && (ent?.type === "ellipse" || ent?.type === "elliptical_arc") ? "; for an ellipse use major_radius / minor_radius, or point_on_curve" : "";
      issues.push({ path: at, message: `${show(h)} is ${what}; this needs ${need}${example}${tip}` });
      return null;
    }
    return found;
  };

  /** The entities (or loose points) a list of handles names: a shape's id stands for all its visible parts. */
  const sources = (list: unknown, at: string, opts: { curvesOnly?: boolean } = {}): string[] | null => {
    if (!Array.isArray(list) || !list.length) {
      issues.push({ path: at, message: "needs at least one handle" });
      return null;
    }
    const hidden = hiddenIds(cur);
    const out: string[] = [];
    let bad = false;
    list.forEach((h, j) => {
      if (typeof h !== "string") return;
      const iid = internalId(h.trim());
      const direct = handles.get(h.trim()) ?? (taken.has(iid) ? iid : undefined);
      if (direct && !isRef(direct)) {
        out.push(direct);
        return;
      }
      const parts = cur.entities.filter((x) => x.id.startsWith(`${iid}_`) && !hidden.has(x.id) && (!opts.curvesOnly || !construction.has(x.id)));
      if (parts.length) {
        out.push(...parts.map((x) => x.id));
        return;
      }
      const hint = didYouMean(h, [...handles.keys()].filter((x) => !isRef(x)));
      issues.push({ path: `${at}[${j}]`, message: `${show(h)} is not in this sketch${hint ? `; did you mean ${show(hint)}?` : ""}` });
      bad = true;
    });
    return bad ? null : [...new Set(out)];
  };

  /** Names for a pattern's copies: <pattern>_<source>_<n> (n from 2), or what `nameCopy` says. */
  const patternNames = (pid: string, res: { sketch: Sketch; def: { made: { pointOf?: Record<string, [string, number, number]>; entityOf?: Record<string, string> } } }, grid: boolean, nameCopy?: (from: string, i: number) => string | null) => {
    const pointOf = res.def.made.pointOf ?? {};
    const entityOf = res.def.made.entityOf ?? {};
    const tag = (i: number, j: number) => (grid ? `${i + 1}_${j + 1}` : `${i + 1}`);
    const entPts = new Map(res.sketch.entities.map((x) => [x.id, entityPointIds(x)] as const));
    const entityName = (x: string) => {
      const from = entityOf[x];
      if (!from) return null;
      const place = (entPts.get(x) ?? []).map((p) => pointOf[p]).find(Boolean);
      if (!place) return null;
      return nameCopy?.(from, place[1]) ?? `${pid}_${from}_${tag(place[1], place[2])}`;
    };
    const copyNames = new Map<string, string>();
    for (const x of Object.keys(entityOf)) {
      const nm = entityName(x);
      if (nm) copyNames.set(x, nm);
    }
    return (x: string, kind: "point" | "entity" | "helper") => {
      if (kind === "entity") return copyNames.get(x) ?? null;
      if (kind !== "point") return null;
      const place = pointOf[x];
      if (!place) return null;
      // A copy's centre is named after its circle ("bolt_h2_center"), other points after their original.
      const owner = [...copyNames.entries()].find(([eid]) => {
        const e = res.sketch.entities.find((q) => q.id === eid);
        return (e?.type === "circle" || e?.type === "ellipse") && e.center === x;
      });
      return owner ? `${owner[1]}_center` : `${pid}_${place[0]}_${tag(place[1], place[2])}`;
    };
  };

  function circular(pid: string, srcs: string[], center: string, count: number, angle: number, nameCopy: ((from: string, i: number) => string | null) | undefined, at: string) {
    const spec: PatternSpec = { kind: "circular", center, count, angle: Math.abs(angle), ...(angle < 0 ? { reverse: true } : {}) };
    const res = generatePattern(cur, pid, srcs, spec, construction);
    if (!res.ok) {
      issues.push({ path: at, message: res.error });
      return;
    }
    adopt(res.sketch, res.construction, pid, patternNames(pid, res, false, nameCopy));
  }

  const direction = (d: unknown, at: string): { dir: Direction; reverse: boolean } | null => {
    if (typeof d === "number") return { dir: { kind: "free", angle: d }, reverse: false };
    const s = String(d).trim().toLowerCase();
    if (s === "x" || s === "+x") return { dir: { kind: "h" }, reverse: false };
    if (s === "-x") return { dir: { kind: "h" }, reverse: true };
    if (s === "y" || s === "+y") return { dir: { kind: "v" }, reverse: false };
    if (s === "-y") return { dir: { kind: "v" }, reverse: true };
    const l = resolve(String(d), at, "line");
    return l ? { dir: { kind: "line", line: l }, reverse: false } : null;
  };

  // What the vocabulary (sketchVocab.ts) borrows from this compile.
  const vocab: VocabApi = {
    cur: () => cur,
    setCur: (next) => {
      cur = next as MetaSketch;
    },
    P,
    value,
    issue: (at, message) => void issues.push({ path: at, message }),
    measured: (m) => void measured.push(m),
    handles,
    construction,
    taken,
    resolve,
    sources,
    adopt,
    orient,
    push,
    solve: ctx.solve,
    k,
  };

  // ---- shapes
  (input.entities ?? []).forEach((e, i) => {
    path = `entities[${i}]`;
    clash = false;
    if (typeof e.id !== "string" || !e.id) {
      issues.push({ path: `${path}.id`, message: "needs an id" });
      return;
    }
    if (handles.has(e.id) || taken.has(internalId(e.id))) {
      issues.push({ path: `${path}.id`, message: `${show(e.id)} is already used in this sketch; pick another id` });
      return;
    }
    const constr = !!e.construction;
    switch (e.type) {
      case "point": {
        point(e.id, P(e.at), !!e.fixed);
        break;
      }
      case "line": {
        const a = point(`${e.id}.start`, P(e.from), !!e.fixed);
        const b = point(`${e.id}.end`, P(e.to), !!e.fixed);
        line(e.id, a, b, constr);
        break;
      }
      case "circle": {
        const size = e.diameter !== undefined ? value(e.diameter, `${path}.diameter`) : e.radius !== undefined ? value(e.radius, `${path}.radius`) : null;
        if (!size) {
          if (e.diameter === undefined && e.radius === undefined) issues.push({ path, message: "a circle needs diameter or radius" });
          return;
        }
        const r = e.diameter !== undefined ? Math.abs(size.n) / 2 : Math.abs(size.n);
        const cpt = point(`${e.id}.center`, P(e.center), !!e.fixed);
        const cid = entity(e.id, { type: "circle", id: internalId(e.id), center: cpt, r }, constr);
        if (e.diameter !== undefined) dim({ type: "diameter", circle: cid, d: r * 2 }, `${e.id}.diameter`, size.expr);
        else dim({ type: "radius", circle: cid, r }, `${e.id}.radius`, size.expr);
        break;
      }
      case "arc": {
        const size = value(e.radius, `${path}.radius`);
        if (!size) return;
        const r = Math.abs(size.n);
        const C = P(e.center);
        const cpt = point(`${e.id}.center`, C, !!e.fixed);
        const s = point(`${e.id}.start`, polar(C, r, e.start_angle));
        const en = point(`${e.id}.end`, polar(C, r, e.end_angle));
        const aid = entity(e.id, { type: "arc", id: internalId(e.id), center: cpt, start: s, end: en }, constr);
        dim({ type: "radius", circle: aid, r }, `${e.id}.radius`, size.expr);
        break;
      }
      case "rectangle": {
        const w = value(e.width, `${path}.width`);
        const h = value(e.height, `${path}.height`);
        if (!w || !h) return;
        const W = Math.abs(w.n);
        const H = Math.abs(h.n);
        if (!e.center && !e.corner) {
          issues.push({ path, message: "a rectangle needs center or corner (its bottom-left corner)" });
          return;
        }
        const ang = e.angle ?? 0;
        const u: XY = [Math.cos(rad(ang)), Math.sin(rad(ang))];
        const n: XY = [-u[1], u[0]];
        const o: XY = e.center ? add2(P(e.center), [-(u[0] * W + n[0] * H) / 2, -(u[1] * W + n[1] * H) / 2]) : P(e.corner!);
        const at = (s: number, t: number): XY => [o[0] + u[0] * s + n[0] * t, o[1] + u[1] * s + n[1] * t];
        const bl = point(`${e.id}.bottom_left`, at(0, 0));
        const br = point(`${e.id}.bottom_right`, at(W, 0));
        const tr = point(`${e.id}.top_right`, at(W, H));
        const tl = point(`${e.id}.top_left`, at(0, H));
        const bottom = line(`${e.id}.bottom`, bl, br, constr);
        const right = line(`${e.id}.right`, br, tr, constr);
        const top = line(`${e.id}.top`, tr, tl, constr);
        const left = line(`${e.id}.left`, tl, bl, constr);
        if (norm360(ang) % 180 < 1e-9 || 180 - (norm360(ang) % 180) < 1e-9) {
          push({ type: "horizontal", line: bottom }, { type: "horizontal", line: top }, { type: "vertical", line: right }, { type: "vertical", line: left });
        } else {
          push({ type: "parallel", a: bottom, b: top }, { type: "parallel", a: left, b: right }, { type: "perpendicular", a: bottom, b: left });
          orient(bottom, ang, `${e.id}.angle`);
        }
        dim({ type: "length", line: bottom, d: W }, `${e.id}.width`, w.expr);
        dim({ type: "length", line: left, d: H }, `${e.id}.height`, h.expr);
        // A centre point on a construction diagonal, so the rectangle can be placed by its centre.
        const diag = line(`${e.id}.diagonal`, bl, tr, true);
        const center = point(`${e.id}.center`, at(W / 2, H / 2));
        push({ type: "midpoint", p: center, line: diag });
        if (e.fixed) {
          const anchor = e.center ? center : bl;
          const pos = e.center ? P(e.center) : P(e.corner!);
          push({ type: "fix", p: anchor, x: pos[0], y: pos[1] });
        }
        break;
      }
      case "slot": {
        const L = value(e.length, `${path}.length`);
        const W = value(e.width, `${path}.width`);
        if (!L || !W) return;
        const len = Math.abs(L.n);
        const h = Math.abs(W.n) / 2;
        const a = rad(e.angle ?? 0);
        const u: XY = [Math.cos(a), Math.sin(a)];
        const n: XY = [-u[1], u[0]];
        const [cx, cy] = P(e.center);
        const at = (s: number, t: number): XY => [cx + u[0] * s + n[0] * t, cy + u[1] * s + n[1] * t];
        const s0 = point(`${e.id}.start`, at(-len / 2, 0));
        const s1 = point(`${e.id}.end`, at(len / 2, 0));
        const tl = point(`${e.id}.top_start`, at(-len / 2, h));
        const tr = point(`${e.id}.top_end`, at(len / 2, h));
        const br = point(`${e.id}.bottom_end`, at(len / 2, -h));
        const bl = point(`${e.id}.bottom_start`, at(-len / 2, -h));
        line(`${e.id}.top`, tl, tr, constr);
        const endArc = entity(`${e.id}.end_arc`, { type: "arc", id: internalId(`${e.id}.end_arc`), center: s1, start: br, end: tr }, constr);
        line(`${e.id}.bottom`, br, bl, constr);
        const startArc = entity(`${e.id}.start_arc`, { type: "arc", id: internalId(`${e.id}.start_arc`), center: s0, start: tl, end: bl }, constr);
        // Tangency as perpendicular radii: well-conditioned for the solver's DOF analysis, unlike line–arc tangent at a shared end.
        const axis = line(`${e.id}.axis`, s0, s1, true);
        const r0 = line(`${e.id}.start_radius`, s0, tl, true);
        const r1 = line(`${e.id}.end_radius`, s1, tr, true);
        push(
          { type: "perpendicular", a: r0, b: axis },
          { type: "perpendicular", a: r1, b: axis },
          { type: "equal", a: startArc, b: endArc },
          { type: "point_on_line", p: bl, line: r0 },
          { type: "point_on_line", p: br, line: r1 },
        );
        const center = point(`${e.id}.center`, [cx, cy]);
        push({ type: "midpoint", p: center, line: axis });
        dim({ type: "diameter", circle: endArc, d: h * 2 }, `${e.id}.width`, W.expr);
        dim({ type: "distance", a: s0, b: s1, d: len }, `${e.id}.length`, L.expr);
        orient(axis, e.angle ?? 0, `${e.id}.angle`);
        if (e.fixed) push({ type: "fix", p: center, x: cx, y: cy });
        break;
      }
      case "arc_slot": {
        const R = value(e.radius, `${path}.radius`);
        const W = value(e.width, `${path}.width`);
        if (!R || !W) return;
        const r = Math.abs(R.n), w = Math.abs(W.n);
        let sweep = norm360(e.end_angle - e.start_angle);
        if (sweep < 1e-6) sweep = 360;
        if (sweep >= 360 - 1e-6) {
          issues.push({ path: `${path}.end_angle`, message: "an arc slot must turn less than a full circle; use two circles for a ring" });
          return;
        }
        if (w / 2 >= r) {
          issues.push({ path: `${path}.width`, message: `the slot is wider than its radius allows (width ${show(e.width)} with radius ${show(e.radius)})` });
          return;
        }
        const C = P(e.center);
        const before = cur.constraints.length;
        const res = arcSlot(cur, { id: null, x: C[0], y: C[1] }, polar(C, r, e.start_angle), polar(C, r, e.start_angle + sweep), w, { radius: r, sweep, lockWidth: true });
        if ("error" in res) {
          issues.push({ path, message: res.error });
          return;
        }
        // Points in the order the tool makes them; entities likewise.
        const P0 = ["center", "start", "end", "outer_start", "inner_start", "outer_end", "inner_end"];
        const E0 = ["outer", "inner", "start_cap", "end_cap", "start_radius", "end_radius"];
        const newPts = res.sketch.points.filter((p) => !taken.has(p.id)).map((p) => p.id);
        const newEnts = res.sketch.entities.filter((x) => !taken.has(x.id)).map((x) => x.id);
        const map = adopt(res.sketch, res.construction, internalId(e.id), (x, kind) => {
          const at = kind === "point" ? newPts.indexOf(x) : newEnts.indexOf(x);
          const nm = kind === "point" ? P0[at] : E0[at];
          return nm ? internalId(`${e.id}.${nm}`) : null;
        });
        for (const nm of [...P0, ...E0]) handles.set(`${e.id}.${nm}`, internalId(`${e.id}.${nm}`));
        if (constr) for (const nm of ["outer", "inner", "start_cap", "end_cap"]) construction.add(internalId(`${e.id}.${nm}`));
        // Name the tool's dimensions (they come after `before`), keeping a variable's expression.
        cur.constraints = cur.constraints.map((x, j) => {
          if (j < before) return x;
          if (x.type === "length") return { ...x, name: `${e.id}.radius`, ...(R.expr ? { expr: R.expr } : {}) };
          if (x.type === "angle") return { ...x, name: `${e.id}.sweep` };
          if (x.type === "distance") return { ...x, name: `${e.id}.width`, ...(W.expr ? { expr: W.expr } : {}) };
          return x;
        });
        const rf = map.get(newEnts[4])!;
        orient(rf, e.start_angle, `${e.id}.start_angle`);
        const center = map.get(newPts[0])!;
        if (e.fixed) push({ type: "fix", p: center, x: C[0], y: C[1] });
        break;
      }
      case "polygon": {
        const R = value(e.radius, `${path}.radius`);
        if (!R) return;
        const r = Math.abs(R.n);
        const sides = Math.round(e.sides);
        if (!(sides >= 3 && sides <= 64)) {
          issues.push({ path: `${path}.sides`, message: "must be 3 to 64" });
          return;
        }
        const C = P(e.center);
        const rot = e.angle ?? 0;
        const circumscribed = e.fit === "circumscribed";
        // The tool's first corner (or, circumscribed, the middle of the side before it) sets the turn: e1 = v1 → v2 is the bottom edge at angle 0.
        const first = circumscribed ? -90 + rot - 360 / sides : -90 - 180 / sides + rot;
        const res = polygonShape(cur, { id: null, x: C[0], y: C[1] }, polar(C, r, first), sides, { circumscribed, radius: r });
        if ("error" in res) {
          issues.push({ path, message: res.error });
          return;
        }
        const newPts = res.sketch.points.filter((p) => !taken.has(p.id)).map((p) => p.id);
        const newEnts = res.sketch.entities.filter((x) => !taken.has(x.id)).map((x) => x.id);
        const hidden = hiddenIds(res.sketch);
        const visible = newEnts.filter((x) => !hidden.has(x));
        const before = cur.constraints.length;
        const map = adopt(res.sketch, res.construction, internalId(e.id), (x, kind) => {
          if (kind === "point") {
            const at = newPts.indexOf(x);
            return internalId(at === 0 ? `${e.id}.center` : `${e.id}.v${at}`);
          }
          if (kind === "helper") return null;
          const at = visible.indexOf(x);
          return internalId(at === sides ? `${e.id}.circle` : `${e.id}.e${at + 1}`);
        });
        handles.set(`${e.id}.center`, internalId(`${e.id}.center`));
        handles.set(`${e.id}.circle`, internalId(`${e.id}.circle`));
        for (let j = 1; j <= sides; j++) {
          handles.set(`${e.id}.v${j}`, internalId(`${e.id}.v${j}`));
          handles.set(`${e.id}.e${j}`, internalId(`${e.id}.e${j}`));
        }
        if (constr) for (let j = 1; j <= sides; j++) construction.add(internalId(`${e.id}.e${j}`));
        cur.constraints = cur.constraints.map((x, j) => (j >= before && x.type === "radius" ? ({ ...x, name: `${e.id}.radius`, ...(R.expr ? { expr: R.expr } : {}) } as SConstraint) : x));
        orient(map.get(visible[0])!, rot, `${e.id}.angle`);
        if (e.fixed) push({ type: "fix", p: map.get(newPts[0])!, x: C[0], y: C[1] });
        break;
      }
      case "polyline": {
        const closed = e.closed !== false;
        if (e.points.length < (closed ? 3 : 2)) {
          issues.push({ path: `${path}.points`, message: closed ? "a closed polyline needs at least 3 points" : "needs at least 2 points" });
          return;
        }
        const pts = e.points.map(P);
        const first = pts[0];
        const last = pts[pts.length - 1];
        if (closed && pts.length > 3 && Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-9) pts.pop();
        const vs = pts.map((p, j) => point(`${e.id}.v${j + 1}`, p, !!e.fixed));
        const n = closed ? vs.length : vs.length - 1;
        for (let j = 0; j < n; j++) line(`${e.id}.e${j + 1}`, vs[j], vs[(j + 1) % vs.length], constr);
        break;
      }
      case "ellipse":
      case "elliptical_arc": {
        const A = value(e.major_radius, `${path}.major_radius`);
        const B = value(e.minor_radius, `${path}.minor_radius`);
        if (!A || !B) return;
        const a = Math.abs(A.n), b = Math.abs(B.n);
        if (b > a + 1e-9) {
          issues.push({ path: `${path}.minor_radius`, message: `the minor radius (${show(e.minor_radius)}) is larger than the major radius (${show(e.major_radius)}): swap them and turn the ellipse by 90° with angle` });
          return;
        }
        const C = P(e.center);
        const ang = e.angle ?? 0;
        const axisDir: XY = [Math.cos(rad(ang)) * a, Math.sin(rad(ang)) * a];
        const cpt = point(`${e.id}.center`, C, !!e.fixed);
        const mpt = point(`${e.id}.major`, add2(C, axisDir));
        const ratio = b / a;
        if (e.type === "ellipse") {
          const minor = point(`${e.id}.minor`, add2(C, [-axisDir[1] * ratio, axisDir[0] * ratio]));
          entity(e.id, { type: "ellipse", id: internalId(e.id), center: cpt, major: mpt, ratio, minor }, constr);
        } else {
          // Ends where rays at these angles from the major axis meet the ellipse.
          const at = (phi: number): XY => ellipsePoint(C, axisDir, ratio, Math.atan2(Math.sin(rad(phi)) / b, Math.cos(rad(phi)) / a));
          const s = point(`${e.id}.start`, at(e.start_angle));
          const en = point(`${e.id}.end`, at(e.end_angle));
          entity(e.id, { type: "elliptical_arc", id: internalId(e.id), center: cpt, major: mpt, ratio, start: s, end: en }, constr);
        }
        const eid = internalId(e.id);
        const axis = line(`${e.id}.major_axis`, cpt, mpt, true);
        dim({ type: "major_radius", ellipse: eid, r: a }, `${e.id}.major_radius`, A.expr);
        dim({ type: "minor_radius", ellipse: eid, r: b }, `${e.id}.minor_radius`, B.expr);
        orient(axis, ang, `${e.id}.angle`);
        if (e.type === "elliptical_arc") {
          const sr = line(`${e.id}.start_ray`, cpt, internalId(`${e.id}.start`), true);
          const er = line(`${e.id}.end_ray`, cpt, internalId(`${e.id}.end`), true);
          dim({ type: "angle", a: axis, b: sr, deg: e.start_angle }, `${e.id}.start_angle`);
          dim({ type: "angle", a: axis, b: er, deg: e.end_angle }, `${e.id}.end_angle`);
        }
        break;
      }
      case "spline": {
        const closed = !!e.closed;
        const pts = e.points.map(P);
        if (closed && pts.length > 2 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 1e-9) pts.pop();
        if (pts.length < (closed ? 3 : 2)) {
          issues.push({ path: `${path}.points`, message: closed ? "a closed spline needs at least 3 points" : "needs at least 2 points" });
          return;
        }
        const degree = Math.round(e.degree ?? 3);
        const ids = pts.map((p, j) => point(`${e.id}.p${j + 1}`, p, !!e.fixed));
        handles.set(`${e.id}.start`, ids[0]);
        handles.set(`${e.id}.end`, closed ? ids[0] : ids[ids.length - 1]);
        // Closed: the curve ends where it began, on the same point.
        entity(e.id, { type: "spline", id: internalId(e.id), points: closed ? [...ids, ids[0]] : ids, degree, interpolate: e.through !== false }, constr);
        break;
      }
      case "bolt_circle": {
        const D = value(e.pitch_diameter, `${path}.pitch_diameter`);
        const d = value(e.hole_diameter, `${path}.hole_diameter`);
        if (!D || !d) return;
        const count = Math.round(e.count);
        if (!(count >= 2 && count <= 200)) {
          issues.push({ path: `${path}.count`, message: "must be 2 to 200" });
          return;
        }
        const R = Math.abs(D.n) / 2, hr = Math.abs(d.n) / 2;
        if (hr * 2 >= (2 * Math.PI * R) / count) issues.push({ path: `${path}.hole_diameter`, message: `${count} holes of ${show(e.hole_diameter)} do not fit apart on a ${show(e.pitch_diameter)} pitch circle` });
        const C = P(e.center);
        const start = e.start_angle ?? 0;
        const cpt = point(`${e.id}.center`, C, !!e.fixed);
        const pitch = entity(`${e.id}.pitch`, { type: "circle", id: internalId(`${e.id}.pitch`), center: cpt, r: R }, true);
        dim({ type: "diameter", circle: pitch, d: R * 2 }, `${e.id}.pitch_diameter`, D.expr);
        const h1c = point(`${e.id}.h1.center`, polar(C, R, start));
        const h1 = entity(`${e.id}.h1`, { type: "circle", id: internalId(`${e.id}.h1`), center: h1c, r: hr }, constr);
        push({ type: "point_on_circle", p: h1c, circle: pitch });
        dim({ type: "diameter", circle: h1, d: hr * 2 }, `${e.id}.hole_diameter`, d.expr);
        const spoke = line(`${e.id}.spoke`, cpt, h1c, true);
        orient(spoke, start, `${e.id}.start_angle`);
        if (issues.length) return;
        // The other holes: the sketcher's circular pattern (spokes held at equal angles), so "Edit pattern" changes the count.
        circular(internalId(e.id), [h1], cpt, count, 360, (from, i) => (from === h1 ? internalId(`${e.id}.h${i + 1}`) : null), path);
        for (let j = 1; j <= count; j++) {
          handles.set(`${e.id}.h${j}`, internalId(`${e.id}.h${j}`));
          handles.set(`${e.id}.h${j}.center`, internalId(`${e.id}.h${j}.center`));
        }
        break;
      }
      default:
        if (compileVocabEntity(e as unknown as Record<string, unknown> & { type: string; id: string }, path, vocab)) break;
        issues.push({ path: `${path}.type`, message: `${show((e as { type?: unknown }).type)} is not a sketch entity; use point, line, circle, arc, rectangle, slot, arc_slot, polygon, polyline, ellipse, elliptical_arc, spline, bolt_circle, ${VOCAB_ENTITY_TYPES.join(", ")}` });
    }
  });

  // ---- operations: patterns and offsets, by the sketcher's own modules
  (input.operations ?? []).forEach((op, i) => {
    const at = `operations[${i}]`;
    // The vocabulary's operations (trim, extend, mirror, copy, …); the post ones wait for the constraints.
    if (POST_OPERATIONS.has(String(op.type))) return;
    if (compileVocabOperation(op as unknown as Record<string, unknown> & { type: string }, at, vocab)) return;
    if (op.type !== "edit_pattern") {
      const iid = internalId(String(op.id ?? ""));
      if (!iid || handles.has(op.id) || taken.has(iid) || [...taken].some((x) => x.startsWith(`${iid}_`)) || patternsOf(cur).some((p) => p.id === iid)) {
        issues.push({ path: `${at}.id`, message: `${show(op.id)} is already used in this sketch; pick another id` });
        return;
      }
    }
    switch (op.type) {
      case "linear_pattern": {
        const srcs = sources(op.of, `${at}.of`);
        const d1 = direction(op.direction, `${at}.direction`);
        const sp = value(op.spacing, `${at}.spacing`);
        const d2 = op.second ? direction(op.second.direction, `${at}.second.direction`) : null;
        const sp2 = op.second ? value(op.second.spacing, `${at}.second.spacing`) : null;
        if (!srcs || !d1 || !sp || (op.second && (!d2 || !sp2))) return;
        const spec: PatternSpec = {
          kind: "linear",
          dir: d1.dir,
          count: Math.round(op.count),
          spacing: Math.abs(sp.n),
          ...(d1.reverse !== sp.n < 0 ? { reverse: true } : {}),
          ...(op.second && d2 && sp2 ? { second: { dir: d2.dir, count: Math.round(op.second.count), spacing: Math.abs(sp2.n), ...(d2.reverse !== sp2.n < 0 ? { reverse: true } : {}) } } : {}),
        };
        const pid = internalId(op.id);
        const res = generatePattern(cur, pid, srcs, spec, construction);
        if (!res.ok) {
          issues.push({ path: at, message: res.error });
          return;
        }
        adopt(res.sketch, res.construction, pid, patternNames(pid, res, !!(spec.second && spec.second.count > 1)));
        nameSpacing(pid, op.id, sp.expr, sp2?.expr);
        handles.set(op.id, pid);
        break;
      }
      case "circular_pattern": {
        const srcs = sources(op.of, `${at}.of`);
        const center = resolve(op.center, `${at}.center`, "point");
        if (!srcs || !center) return;
        circular(internalId(op.id), srcs, center, Math.round(op.count), op.angle ?? 360, undefined, at);
        handles.set(op.id, internalId(op.id));
        break;
      }
      case "offset": {
        const oid = internalId(op.id);
        const srcs = sources(op.of, `${at}.of`, { curvesOnly: true });
        const dist = value(op.distance, `${at}.distance`);
        if (!srcs || !dist) return;
        const single = srcs.length === 1 && Array.isArray(op.of) && op.of.length === 1 && cur.entities.some((x) => x.id === srcs[0]) && handles.get(String(op.of[0]).trim()) === srcs[0];
        const src = single ? offsetSource(cur, srcs[0], { follow: true, construction }) : orderChain(cur, srcs);
        if ("error" in src) {
          issues.push({ path: `${at}.of`, message: src.error });
          return;
        }
        const sideIn = op.side ?? "outside";
        // An ellipse offsets to a closed spline, outward as a circle does (offset.ts).
        const ellipse = src.kind === "curve" && cur.entities.find((x) => x.id === src.id)?.type === "ellipse";
        const closed = src.kind === "circle" || ellipse || (src.kind === "chain" && src.chain.closed);
        if (!closed && (sideIn === "outside" || sideIn === "inside")) {
          if (op.side) {
            issues.push({ path: `${at}.side`, message: "the chain is open, so it has no inside or outside: use left or right (of its direction from start to end), or both" });
            return;
          }
        }
        // +1 is left of the direction of travel (outside a circle).
        const ccw = src.kind === "chain" ? chainArea(cur, src) > 0 : true;
        const outward: 1 | -1 = src.kind === "circle" || ellipse ? 1 : ccw ? -1 : 1;
        const side: 1 | -1 = sideIn === "left" ? 1 : sideIn === "right" ? -1 : sideIn === "inside" ? (-outward as 1 | -1) : closed ? outward : 1;
        const res = offsetChain(cur, src, { distance: Math.abs(dist.n), side, bothSides: sideIn === "both", construction, ...(dist.expr ? { expr: dist.expr } : {}) });
        if (!res.ok) {
          issues.push({ path: at, message: res.error });
          return;
        }
        const segIds = src.kind === "chain" ? src.chain.segs.map((x) => x.id) : [src.id];
        const made = res.made;
        const madePts = new Set(res.sketch.entities.filter((x) => made.includes(x.id)).flatMap(entityPointIds));
        let nv = 0;
        adopt(res.sketch, res.construction, oid, (x, kind) => {
          if (kind === "entity") {
            const j = made.indexOf(x);
            if (j < 0) return null;
            const seg = segIds[j % segIds.length];
            return `${oid}_${seg}${j >= segIds.length ? "_2" : ""}`;
          }
          if (kind === "point" && madePts.has(x)) return `${oid}_v${++nv}`;
          return null;
        });
        if (res.dimension >= 0) cur.constraints = cur.constraints.map((x, q) => (q === res.dimension ? ({ ...x, name: `${op.id}.distance` } as SConstraint) : x));
        handles.set(op.id, oid);
        break;
      }
      case "edit_pattern": {
        const pid = internalId(String(op.pattern ?? "").trim());
        const def = patternsOf(cur).find((p) => p.id === pid);
        if (!def) {
          const ids = patternsOf(cur).map((p) => p.id);
          const hint = didYouMean(pid, ids);
          issues.push({ path: `${at}.pattern`, message: `${show(op.pattern)} is not a pattern of this sketch${hint ? `; did you mean ${show(hint)}?` : ids.length ? `. Patterns: ${ids.join(", ")}` : " (it has none)"}` });
          return;
        }
        const sp = op.spacing !== undefined ? value(op.spacing, `${at}.spacing`) : null;
        const sp2 = op.second_spacing !== undefined ? value(op.second_spacing, `${at}.second_spacing`) : null;
        if ((op.spacing !== undefined && !sp) || (op.second_spacing !== undefined && !sp2)) return;
        const old = def.spec;
        let spec: PatternSpec;
        if (old.kind === "linear") {
          if (op.angle !== undefined) issues.push({ path: `${at}.angle`, message: "a linear pattern has no angle; change its spacing" });
          spec = {
            ...old,
            ...(op.count !== undefined ? { count: Math.round(op.count) } : {}),
            ...(sp ? { spacing: Math.abs(sp.n) } : {}),
            ...(old.second || op.second_count !== undefined ? { second: old.second ? { ...old.second, ...(op.second_count !== undefined ? { count: Math.round(op.second_count) } : {}), ...(sp2 ? { spacing: Math.abs(sp2.n) } : {}) } : null } : {}),
          };
        } else {
          if (op.spacing !== undefined) issues.push({ path: `${at}.spacing`, message: "a circular pattern has no spacing; change its count or angle" });
          spec = { ...old, ...(op.count !== undefined ? { count: Math.round(op.count) } : {}), ...(op.angle !== undefined ? { angle: Math.abs(op.angle), reverse: op.angle < 0 } : {}) };
        }
        if (issues.length) return;
        const res = editPattern(cur, pid, spec, construction);
        if (!res.ok) {
          issues.push({ path: at, message: res.error });
          return;
        }
        // A bolt circle's holes keep their names: <id>_h<n>.
        const bolt = def.sources.length === 1 && def.sources[0] === `${pid}_h1`;
        adopt(res.sketch, res.construction, pid, patternNames(pid, res, spec.kind === "linear" && !!(spec.second && spec.second.count > 1), bolt ? (from, n) => (from === `${pid}_h1` ? `${pid}_h${n + 1}` : null) : undefined));
        if (spec.kind === "linear") nameSpacing(pid, pid, sp?.expr, sp2?.expr);
        break;
      }
      default:
        issues.push({ path: `${at}.type`, message: `${show((op as { type?: unknown }).type)} is not a sketch operation; use linear_pattern, circular_pattern, offset, edit_pattern, ${VOCAB_OPERATION_TYPES.join(", ")}` });
    }
  });

  /** A linear pattern's spacing dimensions get names, so set_dimensions can change them. */
  function nameSpacing(pid: string, handle: string, expr1?: string, expr2?: string) {
    cur.constraints = cur.constraints.map((x) => {
      const t = x as SConstraint & { pattern?: string; show?: boolean; axis?: number };
      if (t.pattern !== pid || !t.show || x.type !== "length") return x;
      const second = t.axis === 2;
      const expr = second ? expr2 : expr1;
      return { ...x, name: `${handle}.${second ? "spacing2" : "spacing"}`, ...(expr ? { expr } : {}) } as SConstraint;
    });
  }

  // ---- constraints
  let auto = cur.constraints.filter((x) => x.name).length;
  (input.constraints ?? []).forEach((x, i) => {
    const at = `constraints[${i}]`;
    const nm = x.name ?? undefined;
    const named = (y: SConstraint, expr?: string) => {
      push({ ...y, ...(nm ? { name: nm } : isDim(y) ? { name: `dim${++auto}` } : {}), ...(expr ? { expr } : {}) } as SConstraint);
    };
    switch (x.type) {
      case "coincident": {
        const a = resolve(x.a, `${at}.a`, "point");
        const b = resolve(x.b, `${at}.b`, "point");
        if (a && b) named({ type: "coincident", a, b });
        break;
      }
      case "horizontal":
      case "vertical": {
        // Two points level (horizontal: same Y) or one above the other (vertical: same X), as the sketcher aligns them.
        if (x.a != null || x.b != null) {
          if (x.line != null) {
            issues.push({ path: at, message: `give line, or two points a and b, not both` });
            break;
          }
          const a = resolve(x.a ?? "", `${at}.a`, "point");
          const b = resolve(x.b ?? "", `${at}.b`, "point");
          if (a && b) named({ type: x.type === "horizontal" ? "v_distance" : "h_distance", a, b, d: 0, align: true } as SConstraint);
          break;
        }
        if (x.line == null) {
          issues.push({ path: `${at}.line`, message: "is required: a line handle, or give two points a and b" });
          break;
        }
        const l = resolve(x.line, `${at}.line`, "line");
        if (l) named({ type: x.type, line: l });
        break;
      }
      case "parallel":
      case "perpendicular": {
        const a = resolve(x.a, `${at}.a`, "line");
        const b = resolve(x.b, `${at}.b`, "line");
        if (a && b) named({ type: x.type, a, b });
        break;
      }
      case "equal":
      case "tangent": {
        const a = resolve(x.a, `${at}.a`, "any");
        const b = resolve(x.b, `${at}.b`, "any");
        if (a && b) named({ type: x.type, a, b });
        break;
      }
      case "concentric": {
        const a = resolve(x.a, `${at}.a`, "curve");
        const b = resolve(x.b, `${at}.b`, "curve");
        if (a && b) named({ type: "concentric", a, b });
        break;
      }
      case "point_on_line":
      case "midpoint": {
        const p = resolve(x.point, `${at}.point`, "point");
        const l = resolve(x.line, `${at}.line`, "line");
        if (p && l) named({ type: x.type, p, line: l });
        break;
      }
      case "point_on_circle":
      case "point_on_curve": {
        const p = resolve(x.point, `${at}.point`, "point");
        const cv = resolve(x.type === "point_on_circle" ? x.circle : x.curve, `${at}.${x.type === "point_on_circle" ? "circle" : "curve"}`, "curve");
        if (!p || !cv) break;
        const kind = cur.entities.find((q) => q.id === cv)?.type;
        // On an ellipse or spline "on the circle" can only mean on the curve.
        named(kind === "circle" || kind === "arc" ? { type: "point_on_circle", p, circle: cv } : { type: "point_on_curve", p, curve: cv });
        break;
      }
      case "curvature": {
        const a = resolve(x.a, `${at}.a`, "any");
        const b = resolve(x.b, `${at}.b`, "any");
        if (!a || !b) break;
        const kinds = [a, b].map((id) => cur.entities.find((q) => q.id === id)?.type);
        if (!kinds.includes("spline")) {
          issues.push({ path: at, message: "curvature continuity needs a spline on one side" });
          break;
        }
        named({ type: "curvature", a, b, ...(x.g3 ? { g3: true } : {}) });
        break;
      }
      case "pierce": {
        const p = resolve(x.point, `${at}.point`, "point");
        if (!p) break;
        if (typeof x.curve !== "string" || !/^(edge|curve|ctx|sline):/.test(x.curve)) {
          issues.push({ path: `${at}.curve`, message: 'needs a model curve reference ("edge:…", "curve:…" or "ctx:…")' });
          break;
        }
        // The kernel moves the point onto the crossing at every rebuild (gc-features regen/project.rs).
        const pnt = cur.points.find((q) => q.id === p)!;
        pnt.fixed = true;
        cur.projections = [...(cur.projections ?? []).filter((l) => l.pierce !== p), { ref: x.curve, pierce: p }];
        break;
      }
      case "symmetric": {
        const a = resolve(x.a, `${at}.a`, "point");
        const b = resolve(x.b, `${at}.b`, "point");
        const l = resolve(x.line, `${at}.line`, "line");
        if (a && b && l) named({ type: "symmetric", a, b, line: l });
        break;
      }
      case "fix": {
        const p = resolve(x.point, `${at}.point`, "point");
        if (!p) break;
        const pnt = cur.points.find((q) => q.id === p)!;
        const pos = x.at ? P(x.at) : ([pnt.x, pnt.y] as XY);
        if (x.at) {
          pnt.x = pos[0];
          pnt.y = pos[1];
        }
        named({ type: "fix", p, x: pos[0], y: pos[1] });
        break;
      }
      case "distance":
      case "horizontal_distance":
      case "vertical_distance": {
        const a = resolve(x.a, `${at}.a`, "point");
        const b = resolve(x.b, `${at}.b`, "point");
        // A horizontal or vertical distance of 0 lines the points up (R5F-07); a plain distance of 0 is a coincidence.
        const v = value(x.value, `${at}.value`, "length", x.type !== "distance");
        if (!a || !b || !v) break;
        const type = x.type === "distance" ? "distance" : x.type === "horizontal_distance" ? "h_distance" : "v_distance";
        named({ type, a, b, d: type === "distance" ? Math.abs(v.n) : v.n } as SConstraint, v.expr);
        break;
      }
      case "point_line_distance": {
        const p = resolve(x.point, `${at}.point`, "point");
        const l = resolve(x.line, `${at}.line`, "line");
        const v = value(x.value, `${at}.value`);
        if (p && l && v) named({ type: "point_line_distance", p, line: l, d: Math.abs(v.n) }, v.expr);
        break;
      }
      case "line_distance": {
        const a = resolve(x.a, `${at}.a`, "line");
        const b = resolve(x.b, `${at}.b`, "line");
        const v = value(x.value, `${at}.value`);
        if (a && b && v) named({ type: "line_distance", a, b, d: Math.abs(v.n) }, v.expr);
        break;
      }
      case "length": {
        const l = resolve(x.line, `${at}.line`, "line");
        const v = value(x.value, `${at}.value`);
        if (l && v) named({ type: "length", line: l, d: Math.abs(v.n) }, v.expr);
        break;
      }
      case "radius":
      case "diameter": {
        const cc = resolve(x.circle, `${at}.circle`, "round");
        const v = value(x.value, `${at}.value`);
        if (!cc || !v) break;
        named(x.type === "radius" ? { type: "radius", circle: cc, r: Math.abs(v.n) } : { type: "diameter", circle: cc, d: Math.abs(v.n) }, v.expr);
        break;
      }
      case "major_radius":
      case "minor_radius": {
        const el = resolve(x.ellipse, `${at}.ellipse`, "ellipse");
        const v = value(x.value, `${at}.value`);
        if (el && v) named({ type: x.type, ellipse: el, r: Math.abs(v.n) }, v.expr);
        break;
      }
      case "angle": {
        const a = resolve(x.a, `${at}.a`, "line");
        const b = resolve(x.b, `${at}.b`, "line");
        const v = value(x.value, `${at}.value`, "angle");
        if (a && b && v) named({ type: "angle", a, b, deg: v.n }, v.expr);
        break;
      }
      case "equal_angle": {
        const ls = (["a", "b", "c", "d"] as const).map((q) => resolve(x[q], `${at}.${q}`, "line"));
        if (ls.every(Boolean)) named({ type: "equal_angle", a: ls[0]!, b: ls[1]!, c: ls[2]!, d: ls[3]! });
        break;
      }
      default:
        issues.push({ path: `${at}.type`, message: `${show((x as { type?: unknown }).type)} is not a constraint type` });
    }
  });

  // ---- post operations: auto-constrain, tie loose ends, dimension display (they need the finished sketch)
  (input.operations ?? []).forEach((op, i) => {
    if (POST_OPERATIONS.has(String(op.type))) compilePostOperation(op as unknown as Record<string, unknown> & { type: string }, `operations[${i}]`, vocab, (k) => dimensionName(k));
  });

  // The reference geometry exactly when something uses it; then the sketcher's own tidy-up (helpers are construction, dead ones go).
  let refs = normalizeRefs(cur, construction);
  // A circular pattern about the origin names it in its definition only (a copy at the centre needs no spoke): keep it.
  if (!refs.sketch.points.some((p) => p.id === REF_ORIGIN) && patternsOf(refs.sketch).some((d) => d.spec.kind === "circular" && isRef(d.spec.center))) {
    refs = { sketch: withRefs(refs.sketch) as MetaSketch, construction: [...refs.construction, REF_X, REF_Y] };
  }
  const done = finishEdit(base, refs.sketch, refs.construction);
  return { sketch: done.sketch, construction: done.construction, handles, issues, measured };
}

const isDim = (x: SConstraint) => !(x as { align?: boolean }).align && ["distance", "h_distance", "v_distance", "length", "radius", "diameter", "angle", "point_line_distance", "line_distance", "major_radius", "minor_radius"].includes(x.type);

/** Signed area of a chain's outline (positive: counter-clockwise), from its ends and arc middles. */
function chainArea(s: Sketch, src: OffsetSource): number {
  if (src.kind !== "chain") return 1;
  const at = new Map(s.points.map((p) => [p.id, [p.x, p.y] as XY]));
  const ring: XY[] = [];
  for (const seg of src.chain.segs) {
    const from = at.get(seg.from)!, to = at.get(seg.to)!;
    ring.push(from);
    const e = s.entities.find((x) => x.id === seg.id);
    if (e?.type === "arc") {
      const c = at.get(e.center)!;
      const r = Math.hypot(from[0] - c[0], from[1] - c[1]);
      const a0 = Math.atan2(from[1] - c[1], from[0] - c[0]);
      const a1 = Math.atan2(to[1] - c[1], to[0] - c[0]);
      // Arcs run counter-clockwise start → end; travelled backwards, the middle is the same.
      const [s0, s1] = seg.from === e.start ? [a0, a1] : [a1, a0];
      let sweep = s1 - s0;
      while (sweep <= 0) sweep += 2 * Math.PI;
      const mid = s0 + sweep / 2;
      ring.push([c[0] + r * Math.cos(mid), c[1] + r * Math.sin(mid)]);
    }
  }
  let area = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i], [x2, y2] = ring[(i + 1) % ring.length];
    area += x1 * y2 - x2 * y1;
  }
  return area / 2;
}

/** Every id in `s` renamed through `map`: points, entities, constraints and the sketcher's metadata. */
export function renameIds<S extends Sketch>(s: S, map: ReadonlyMap<string, string>): S {
  if (!map.size) return s;
  const r = (x: string) => map.get(x) ?? x;
  const REFS = ["a", "b", "c", "d", "p", "line", "circle", "ellipse", "curve"] as const;
  const m = s as S & MetaSketch;
  const out = {
    ...s,
    points: s.points.map((p) => ({ ...p, id: r(p.id) })),
    entities: s.entities.map((e): SEntity => {
      switch (e.type) {
        case "line": return { ...e, id: r(e.id), p1: r(e.p1), p2: r(e.p2) };
        case "circle": return { ...e, id: r(e.id), center: r(e.center) };
        case "arc": return { ...e, id: r(e.id), center: r(e.center), start: r(e.start), end: r(e.end) };
        case "ellipse": return { ...e, id: r(e.id), center: r(e.center), major: r(e.major), ...(e.minor ? { minor: r(e.minor) } : {}) };
        case "elliptical_arc": return { ...e, id: r(e.id), center: r(e.center), major: r(e.major), start: r(e.start), end: r(e.end) };
        case "spline": return { ...e, id: r(e.id), points: e.points.map(r) };
      }
    }),
    constraints: s.constraints.map((x) => {
      const y: Record<string, unknown> = { ...x };
      for (const key of REFS) if (typeof y[key] === "string") y[key] = r(y[key] as string);
      if (Array.isArray(y.tangentOf)) y.tangentOf = (y.tangentOf as string[]).map(r);
      return y as SConstraint;
    }),
  } as S & MetaSketch;
  if (m.helpers) out.helpers = m.helpers.map((h) => ({ ...h, id: r(h.id), owners: h.owners.map(r) }));
  if (m.projections) out.projections = m.projections.map((l) => Object.fromEntries(Object.entries(l).map(([k, v]) => [k, k === "ref" ? v : r(v)])) as { ref: string } & Record<string, string>);
  if (m.patterns) {
    const dir = (d: Direction): Direction => (d.kind === "line" ? { ...d, line: r(d.line) } : d);
    out.patterns = m.patterns.map((p) => ({
      ...p,
      sources: p.sources.map(r),
      spec: p.spec.kind === "circular" ? { ...p.spec, center: r(p.spec.center) } : { ...p.spec, dir: dir(p.spec.dir), ...(p.spec.second ? { second: { ...p.spec.second, dir: dir(p.spec.second.dir) } } : {}) },
      made: {
        ...p.made,
        entities: p.made.entities.map(r),
        points: p.made.points.map(r),
        helpers: p.made.helpers.map(r),
        ...(p.made.pointOf ? { pointOf: Object.fromEntries(Object.entries(p.made.pointOf).map(([k, v]) => [r(k), [r(v[0]), v[1], v[2]] as [string, number, number]])) } : {}),
        ...(p.made.entityOf ? { entityOf: Object.fromEntries(Object.entries(p.made.entityOf).map(([k, v]) => [r(k), r(v)])) } : {}),
      },
    }));
  }
  return out;
}

/** Where a sketch point is, in the document unit. */
export const atInUnit = (p: { x: number; y: number }, unit: LengthUnit): XY => [fromMm(p.x, unit), fromMm(p.y, unit)];

/** Labels for the reference geometry, for reports. */
export const refLabelOf = (id: string): string | undefined => REF_LABELS[id];

export { patternsOf, visibleSketch };

// ------------------------------------------------------------------ reports

/** Ids a constraint references (mirrors sketchModel.constraintRefs). */
export function constraintRefs(k: SConstraint): string[] {
  switch (k.type) {
    case "fix": return [k.p];
    case "horizontal":
    case "vertical":
    case "length": return [k.line];
    case "radius":
    case "diameter": return [k.circle];
    case "point_on_line":
    case "midpoint": return [k.p, k.line];
    case "point_on_circle": return [k.p, k.circle];
    case "point_on_curve": return [k.p, k.curve];
    case "point_line_distance": return [k.p, k.line];
    case "major_radius":
    case "minor_radius": return [k.ellipse];
    case "equal_angle": return [k.a, k.b, k.c, k.d];
    case "symmetric": return [k.a, k.b, k.line];
    default: return [k.a, k.b];
  }
}

const DIMENSION_TYPES = new Set(["distance", "h_distance", "v_distance", "length", "radius", "diameter", "angle", "point_line_distance", "line_distance", "major_radius", "minor_radius"]);

/**
 * A dimension's handle for edit_sketch: its name, or, for one drawn in the
 * app (which does not name them), a name made from what it measures
 * ("dim_length_l3"). It does not depend on the value, so it stays the same
 * across edits until the dimension is removed (F41).
 */
export function dimensionName(k: SConstraint): string | undefined {
  if (k.name) return k.name;
  if (!DIMENSION_TYPES.has(k.type)) return undefined;
  return `dim_${k.type}_${constraintRefs(k).join("_")}`;
}

export function describeConstraint(k: SConstraint, label: (id: string) => string, unit: LengthUnit = "mm"): string {
  const refs = constraintRefs(k).map(label);
  const v = k.type === "distance" || k.type === "h_distance" || k.type === "v_distance" || k.type === "length" || k.type === "diameter" || k.type === "point_line_distance" || k.type === "line_distance" ? ` = ${fromMm(k.d, unit)} ${unit}`
    : k.type === "radius" || k.type === "major_radius" || k.type === "minor_radius" ? ` = ${fromMm(k.r, unit)} ${unit}`
    : k.type === "angle" ? ` = ${round(k.deg)}°`
    : "";
  const name = dimensionName(k);
  return `${name ? `${name}: ` : ""}${k.type.replace(/_/g, " ")}(${refs.join(", ")})${v}${k.expr ? ` [${k.expr}]` : ""}`;
}

const round = (n: number) => Math.round(n * 1000) / 1000;

export interface SolveReport {
  /** "fully defined", "under-defined", "over-defined (redundant)", "conflicting". */
  status: "fully_defined" | "under_defined" | "redundant" | "conflicting";
  dof: number;
  /** Plain words for the model. */
  summary: string;
  /** Handles of points whose position is not yet determined. */
  free_points?: string[];
  /** Constraints the solver could not satisfy (conflicts). */
  unsatisfied?: string[];
}

/** Map internal ids back to the handles the model used, preferring dotted names. */
export function labeller(handles: Map<string, string>): (id: string) => string {
  const back = new Map<string, string>();
  for (const [h, id] of handles) if (!back.has(id) || h.includes(".")) back.set(id, h);
  return (id) => refLabelOf(id) ?? back.get(id) ?? id;
}

export function solveReport(r: SolveResult, input: Sketch, label: (id: string) => string, construction: readonly string[] = []): SolveReport {
  if (r.status === "conflicting") {
    const unsatisfied = r.unsatisfied.map((i) => input.constraints[i]).filter(Boolean).map((k) => describeConstraint(k, label));
    return {
      status: "conflicting",
      dof: r.dof,
      summary: `The constraints conflict and cannot all hold (largest error ${round(r.max_residual)} mm). Remove or change one of: ${unsatisfied.slice(0, 6).join("; ")}.`,
      unsatisfied,
    };
  }
  const constrained = new Set(r.constrained_points);
  const hidden = new Set(construction);
  // Points only hidden helpers use follow from the rest; the user never sees them.
  const shown = new Set(visibleSketch(input).points.map((p) => p.id));
  const free = r.sketch.points.filter((p) => !constrained.has(p.id) && !hidden.has(p.id) && shown.has(p.id) && !isRef(p.id)).map((p) => label(p.id));
  if (r.dof === 0 && r.status !== "under_constrained") {
    return r.status === "redundant"
      ? { status: "redundant", dof: 0, summary: "Fully defined, with some redundant constraints (they agree, so it solves)." }
      : { status: "fully_defined", dof: 0, summary: "Fully defined: every point and size is fixed by constraints and dimensions." };
  }
  return {
    status: "under_defined",
    dof: r.dof,
    summary: `Under-defined: ${r.dof} degree${r.dof === 1 ? "" : "s"} of freedom left${free.length ? `; free points include ${free.slice(0, 8).join(", ")}` : ""}. Add dimensions, or fixed: true on a shape, to fully define it. It still solves and can be extruded.`,
    free_points: free.slice(0, 24),
  };
}

export interface RegionInfo {
  ref: string;
  area_mm2: number;
  /** A point inside the region, in the document unit. */
  inside: XY;
  /** The handles that bound it. */
  boundary: string[];
  holes: number;
}

/** Regions largest first: the outer profile (a plate with its holes) is usually the one wanted. */
export function regionInfo(sketchId: string, regions: readonly Region[], label: (id: string) => string, unit: LengthUnit = "mm"): RegionInfo[] {
  return [...regions].sort((a, b) => Math.abs(b.area) - Math.abs(a.area)).map((r) => ({
    ref: `region:${sketchId}:${r.id}`,
    area_mm2: round(Math.abs(r.area)),
    inside: [fromMm(r.inside[0], unit), fromMm(r.inside[1], unit)],
    boundary: [...new Set(r.outer.segs.map((s) => label(s.entity)))],
    holes: r.holes.length,
  }));
}

/** Sketch points as spoint refs, for Hole features: every point the user would see (not the origin or a hidden helper's), `at` in the document unit. */
export function pointRefs(sketchId: string, s: Sketch, label: (id: string) => string, construction: readonly string[] = [], unit: LengthUnit = "mm"): { ref: string; handle: string; at: XY }[] {
  const hidden = new Set(construction);
  return visibleSketch(s).points
    .filter((p) => !hidden.has(p.id) && !isRef(p.id))
    .map((p) => ({ ref: `spoint:${sketchId}:${p.id}`, handle: label(p.id), at: atInUnit(p, unit) }));
}

/**
 * Remove entities (and points only they used) and constraints that name what
 * is gone. The sketcher's metadata stays, for compileSketch's tidy-up
 * (finishEdit) to dissolve a pattern whose originals went and drop helpers
 * whose owners did.
 */
export function removeFromSketch(s: Sketch, construction: string[], ids: string[]): { sketch: Sketch; construction: string[] } {
  const drop = new Set(ids);
  const entities = s.entities.filter((e) => !drop.has(e.id));
  const used = new Set(entities.flatMap(entityPointIds));
  const points = s.points.filter((p) => !drop.has(p.id) && (used.has(p.id) || !s.entities.some((e) => drop.has(e.id) && entityPointIds(e).includes(p.id))));
  const alive = new Set([...points.map((p) => p.id), ...entities.map((e) => e.id)]);
  const constraints = s.constraints.filter((k) => !drop.has(k.name ?? "\u0000") && constraintRefs(k).every((r) => alive.has(r)));
  return { sketch: { ...s, points, entities, constraints }, construction: construction.filter((c) => alive.has(c)) };
}

export function entityPointIds(e: SEntity): string[] {
  switch (e.type) {
    case "line": return [e.p1, e.p2];
    case "circle": return [e.center];
    case "arc": return [e.center, e.start, e.end];
    case "ellipse": return e.minor ? [e.center, e.major, e.minor] : [e.center, e.major];
    case "elliptical_arc": return [e.center, e.major, e.start, e.end];
    case "spline": return [...e.points];
  }
}
