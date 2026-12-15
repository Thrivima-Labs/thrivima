/**
 * The sketch vocabulary added on feat/sketch-depth, for agents: new shapes
 * for create_sketch / edit_sketch `entities`, new `operations`, and the help
 * (`sketch_vocabulary`) that gives each a worked example. Every shape and
 * operation runs the sketcher's own pure module (sketchKit.ts), so what an
 * agent makes is what the user would have drawn with the toolbar, and each
 * reports measured numbers (deviation from the true curve, DOF, gaps) in
 * the tool result's `measured` list.
 *
 * Positions are numbers (never expressions); sizes take expressions
 * (variables allowed), as everywhere in the sketch DSL. Generated curves
 * (conic, equation curve, airfoil, text, SVG) read their sizes once: they
 * are placed geometry, pinned where they are made.
 */
import type { JsonSchema } from "./schema";
import { show } from "./schema";
import {
  airfoil, arc3, arc3Slot, autoConstrain, breakOffset, circle2, circle3, conic, copyEntities, divideCurve, drivenOf, edgeCenterRect, equationCurve, extendCurve, finishEdit, hiddenIds, importSvg, insertSplinePoint,
  intersect, makeDriven, mirrorEntities, overallSlot, pasteClip, planSplit, polygonByEdge, removeSplinePoint, reverseSpline, roundedRect, sectionToSketch, setDimensionText, splitCurve, strokeText, tangentArc,
  tangentCircle, tieLooseEnds, toggleRadiusDiameter, transform, trimAlong, trimAt, type MeshInput,
} from "./sketchKit";
import type { SConstraint, SEntity, SolveResult, Sketch } from "./types";

type XY = [number, number];
type Num = number | string;

// ------------------------------------------------------------------ schemas

const xy: JsonSchema = { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2, description: "[x, y] on the sketch plane, in the document unit" };
const num = (description: string): JsonSchema => ({ type: ["number", "string"], format: "expression", description: `${description}: a number in the document unit, or an expression such as "10 mm" or "width / 2"` });
const deg = (description: string): JsonSchema => ({ type: "number", description: `${description}, degrees counter-clockwise from +X` });
const idS: JsonSchema = { type: "string", pattern: "^[A-Za-z][A-Za-z0-9_]*$", description: "your name for it: a letter, then letters, digits or _" };
const handle = (description: string): JsonSchema => ({ type: "string", minLength: 1, description });
const tolS: JsonSchema = { type: "number", exclusiveMinimum: 0, maximum: 10, description: "How far the curve may stray from the true one, mm (default 0.01). The result reports the deviation it reached." };
const common = {
  id: idS,
  construction: { type: "boolean", description: "Construction geometry: guides only, never part of a region" },
  fixed: { type: "boolean", description: "Pin it where it is" },
} as Record<string, JsonSchema>;
const shape = (type: string, props: Record<string, JsonSchema>, required: string[], description: string): JsonSchema => ({
  type: "object",
  description,
  properties: { type: { const: type, description: type }, ...common, ...props },
  required: ["type", "id", ...required],
  additionalProperties: false,
});
const op = (type: string, props: Record<string, JsonSchema>, required: string[], description: string): JsonSchema => ({
  type: "object",
  description,
  properties: { type: { const: type }, ...props },
  required: ["type", ...required],
  additionalProperties: false,
});

export const VOCAB_ENTITY_SCHEMAS: JsonSchema[] = [
  shape("circle_2pt", { p1: xy, p2: xy, diameter: num("Diameter (locks it as a dimension; p2 then gives only the direction)") }, ["p1", "p2"], "circle with p1 and p2 at the ends of a diameter. Handles <id>, <id>.center, <id>.p1, <id>.p2"),
  shape("circle_3pt", { points: { type: "array", items: xy, minItems: 3, maxItems: 3, description: "three points on the circle" } }, ["points"], "circle through three points, which stay on it. Handles <id>, <id>.center, <id>.p1…p3"),
  shape("tangent_circle", { to: { type: "array", items: handle("a line, circle or arc handle"), minItems: 2, maxItems: 3, description: "two curves (then give radius, or near sets it) or three" }, near: xy, radius: num("Radius (two curves)") }, ["to", "near"], "circle tangent to two or three lines/circles/arcs, on the side of each that `near` is on (inside a circle: touching from within). Tangent constraints keep it touching. Handles <id>, <id>.center"),
  shape("arc_3pt", { start: xy, through: xy, end: xy, radius: num("Radius (locks as a dimension; through then only picks the side)") }, ["start", "through", "end"], "arc from start through a point to end. Handles <id>, <id>.center, <id>.start, <id>.end"),
  shape("tangent_arc", { from: handle("the free end point of a line or arc, e.g. \"base.end\""), to: xy, radius: num("Radius (with sweep, places the end)"), sweep: { type: "number", exclusiveMinimum: 0, exclusiveMaximum: 360, description: "Sweep in degrees (with radius)" } }, ["from", "to"], "arc continuing a line or arc from its end without a kink. Handles <id>, <id>.center, <id>.end"),
  shape("rounded_rectangle", { center: xy, corner: xy, width: num("Width along X"), height: num("Height along Y"), radius: num("Corner radius (under half the shorter side)") }, ["width", "height", "radius"], "rectangle with four tangent corner arcs of one radius (a dimension). Give center, or corner (bottom-left of its box). Handles <id>.bottom/right/top/left (lines), <id>.bottom_right/top_right/top_left/bottom_left (arcs), <id>.center"),
  shape("edge_center_rectangle", { edge_center: xy, length: num("Length of the first edge"), width: num("Width, to the left of the edge's direction"), angle: deg("Direction of the first edge (default 0)") }, ["edge_center", "length", "width"], "rectangle placed by the middle of one edge. Handles <id>.bottom/right/top/left, <id>.bottom_left…, <id>.edge_center"),
  shape("overall_slot", { center: xy, overall_length: num("End-to-end length"), width: num("Width"), angle: deg("Direction (default 0)") }, ["center", "overall_length", "width"], "straight slot dimensioned end to end (overall length) about its centre. Handles <id>.top, <id>.bottom, <id>.start_arc, <id>.end_arc, <id>.start, <id>.end (end centres), <id>.center, <id>.axis"),
  shape("arc_slot_3pt", { start: xy, through: xy, end: xy, width: num("Width") }, ["start", "through", "end", "width"], "slot bent along the arc from start through a point to end (its centre found from the three). Handles as arc_slot"),
  shape("polygon_edge", { from: xy, to: xy, sides: { type: "integer", minimum: 3, maximum: 64 }, side: { type: "string", enum: ["left", "right"], description: "which side of from→to the polygon is built on (default left)" }, length: num("Edge length (locks as a dimension)") }, ["from", "to", "sides"], "regular polygon built on one edge from→to. N lines held equal with corners on a construction circle (no new entity kind). Handles <id>.e1…eN (e1 the given edge), <id>.v1…vN, <id>.center, <id>.circle"),
  shape("conic", { start: { anyOf: [xy, handle("a point handle")], description: "start: [x, y] or an existing point's handle" }, apex: xy, end: { anyOf: [xy, handle("a point handle")], description: "end: [x, y] or a point handle" }, rho: { type: "number", exclusiveMinimum: 0, exclusiveMaximum: 1, description: "fullness: <0.5 ellipse, 0.5 parabola, >0.5 hyperbola" }, tolerance: tolS }, ["start", "apex", "end", "rho"], "conic from start to end whose end tangents meet at apex, as cubic Bézier pieces within tolerance of the true rational conic; construction tangent lines at both ends. Handles <id> (first piece), <id>.piece1…, <id>.start, <id>.end, <id>.apex, <id>.start_tangent, <id>.end_tangent"),
  shape("equation_curve", { x: { type: "string", minLength: 1, description: "x(t), e.g. \"20*cos(t)\" (radians; + - * / ^, sin cos tan asin acos atan atan2 sinh cosh tanh sqrt abs exp ln log pow min max floor ceil sign, pi, e)" }, y: { type: "string", minLength: 1, description: "y(t)" }, t_start: { type: "number" }, t_end: { type: "number" }, origin: xy, tolerance: tolS }, ["x", "y", "t_start", "t_end"], "parametric curve, in mm about origin, as a pinned fit-point spline within tolerance (closed when it ends where it began). Handles <id>, <id>.p1…"),
  shape("airfoil", { naca: { type: "string", pattern: "^(NACA ?)?\\d{4}$", description: "NACA 4-digit code, e.g. \"2412\"" }, chord: num("Chord length"), origin: xy, angle: deg("Chord direction (default 0)"), trailing_edge: { type: "string", enum: ["closed", "open"], description: "closed (default, one closed spline) or open (the original coefficients, closed by a line)" }, tolerance: tolS }, ["naca", "chord"], "NACA 4-digit airfoil, leading edge at origin, as a closed pinned fit-point spline within tolerance. Handles <id>, <id>.trailing_edge (open)"),
  shape("text", { text: { type: "string", minLength: 1, maxLength: 200 }, at: xy, height: num("Cap height"), angle: deg("Baseline direction (default 0)"), spacing: { type: "number", minimum: 0.2, maximum: 5, description: "letter spacing factor (default 1)" } }, ["text", "at", "height"], "text in Stroke Sans, a built-in single-stroke font: lines, arcs and circles a pen or cutter follows (not filled outlines, so no regions of its own). Capitals, digits, common punctuation; lowercase as small capitals. Pinned. Handles <id>.s1…"),
  shape("geometry", { sketch: { type: "object", description: "gc-sketch geometry: { points: [{id, x, y}], entities: [...], constraints?: [...] } in mm (what insert_dxf_into_sketch reads from a DXF, or get_feature gives for a sketch)" }, at: xy, anchor: { type: "string", enum: ["as_is", "center", "bottom_left"], description: "as_is (default): where its coordinates say; center / bottom_left: its box's centre or corner at `at`" } }, ["sketch"], "raw sketch geometry pasted in under fresh ids, with the constraints wholly inside it (a DXF's layers, another sketch's curves). Handles <id>.e1…"),
  shape("svg", { svg: { type: "string", minLength: 5, description: "the SVG document text" }, at: xy, anchor: { type: "string", enum: ["center", "bottom_left"] }, width: num("Scale to this width"), unit: { type: "string", enum: ["px", "mm"], description: "what a unit-less user unit is (default px = 25.4/96 mm)" } }, ["svg"], "SVG drawing inserted as sketch geometry: paths, lines, polygons, rects (rounded), circles, ellipses; Béziers become exact control-point splines, arcs stay arcs. Pinned. Handles <id>.e1…"),
];

const ofS: JsonSchema = { type: "array", items: { type: "string" }, minItems: 1, description: "Handles of the shapes, entities or points" };

export const VOCAB_OPERATION_SCHEMAS: JsonSchema[] = [
  op("trim", { at: xy, curve: handle("the curve (default: the nearest one to at)") }, ["at"], "remove the piece of a curve between its crossings, at the point given"),
  op("trim_path", { path: { type: "array", items: xy, minItems: 2, description: "a polyline; every piece it crosses is removed" } }, ["path"], "power trim along a path"),
  op("extend", { curve: handle("a line, arc, elliptical arc or open spline"), near: xy }, ["curve", "near"], "run the end nearest `near` on to the next curve it meets"),
  op("split", { curve: handle("a line or arc"), at: xy }, ["curve", "at"], "break a curve in two at a point (keeps its constraints)"),
  op("intersect", { a: handle("a line or arc"), a_keep: xy, b: handle("a line or arc"), b_keep: xy }, ["a", "a_keep", "b", "b_keep"], "cut or extend two curves to where they meet, keeping each one's side that a_keep / b_keep is on"),
  op("mirror", { of: ofS, axis: handle("a line handle") }, ["of", "axis"], "mirror copies across a line, held symmetric"),
  op("transform", { of: ofS, move: xy, rotate: { type: "object", properties: { about: xy, angle: { type: "number" } }, required: ["about", "angle"], additionalProperties: false }, scale: { type: "object", properties: { about: xy, factor: { type: "number", exclusiveMinimum: 0 } }, required: ["about", "factor"], additionalProperties: false } }, ["of"], "move ([dx, dy]), rotate or scale shapes; pins move with them"),
  op("copy", { id: idS, of: ofS, offset: xy }, ["id", "of", "offset"], "copy shapes (with their constraints) by an offset. Handles of the copies: <id>_<entity>"),
  op("divide", { id: idS, curve: handle("any curve"), count: { type: "integer", minimum: 2, maximum: 200 } }, ["id", "curve", "count"], "points dividing a curve into equal pieces (held equally spaced on lines, arcs and circles). Handles <id>.p1…"),
  op("insert_spline_point", { spline: handle("a spline"), near: xy }, ["spline", "near"], "add a point to a spline near a position"),
  op("remove_spline_point", { spline: handle("a spline"), point: handle("one of its inner points") }, ["spline", "point"], "remove an inner point of a spline"),
  op("reverse_spline", { spline: handle("a spline") }, ["spline"], "run a spline the other way (same curve)"),
  op("break_offset", { of: handle("an offset's id or one of its copies") }, ["of"], "detach an offset from its original (it keeps its shape)"),
  op("auto_constrain", { tolerance: { type: "number", exclusiveMinimum: 0, description: "mm (default 0.01)" }, angle_tolerance: { type: "number", exclusiveMinimum: 0, maximum: 5, description: "degrees (default 0.5)" } }, [], "add the coincident, T-joint, horizontal/vertical and tangent constraints the drawing shows but does not hold; runs after the constraints"),
  op("tie_loose_ends", { tolerance: { type: "number", exclusiveMinimum: 0, description: "mm" } }, ["tolerance"], "join open ends closer than the tolerance (or land them on a curve); runs after the constraints"),
  op("dimension_display", { dimension: handle("the dimension's name"), show: { type: "string", enum: ["radius", "diameter"] }, driven: { type: "boolean", description: "true: a reference that measures and no longer constrains" }, prefix: { type: "string", maxLength: 64 }, suffix: { type: "string", maxLength: 64 }, override: { type: "string", maxLength: 64, description: "text shown instead of the value (marked *)" } }, ["dimension"], "show a dimension as radius or diameter, make it driven (reference), or set its text; runs after the constraints"),
];

export const VOCAB_ENTITY_TYPES = VOCAB_ENTITY_SCHEMAS.map((s) => (s.properties!.type as { const: string }).const);
export const VOCAB_OPERATION_TYPES = VOCAB_OPERATION_SCHEMAS.map((s) => (s.properties!.type as { const: string }).const);
/** Operations that run after the constraints (they need the finished sketch). */
export const POST_OPERATIONS = new Set(["auto_constrain", "tie_loose_ends", "dimension_display"]);

// ------------------------------------------------------------------ compile

/** What compileSketch lends the vocabulary (closures over its state). */
export interface VocabApi {
  cur(): Sketch;
  setCur(s: Sketch): void;
  P(p: XY): XY;
  value(v: Num, path: string, kind?: "length" | "angle", zero?: boolean): { n: number; expr?: string } | null;
  issue(path: string, message: string): void;
  measured(entry: Record<string, unknown>): void;
  handles: Map<string, string>;
  construction: Set<string>;
  taken: Set<string>;
  resolve(h: unknown, at: string, want: "point" | "line" | "round" | "ellipse" | "curve" | "any"): string | null;
  sources(list: unknown, at: string, opts?: { curvesOnly?: boolean }): string[] | null;
  adopt(next: Sketch, nextConstruction: Iterable<string>, prefix: string, name: (id: string, kind: "point" | "entity" | "helper") => string | null): Map<string, string>;
  orient(line: string, angle: number, nm: string): void;
  push(...ks: SConstraint[]): void;
  solve?: (s: Sketch) => SolveResult;
  /** mm per document unit. */
  k: number;
}

const iid = (h: string) => h.replace(/\./g, "_");
const spot = (p: XY) => ({ id: null as string | null, x: p[0], y: p[1] });

/**
 * Adopts a module's result under handles: new points and visible entities in
 * the order the module made them get `pts[i]` / `ents[i]` (null: a default
 * name). Returns the internal ids of the named parts.
 */
function adoptNamed(api: VocabApi, res: { sketch: Sketch; construction: string[] }, id: string, pts: (string | null)[], ents: (string | null)[]): Map<string, string> {
  const hidden = hiddenIds(res.sketch);
  const newPts = res.sketch.points.filter((p) => !api.taken.has(p.id)).map((p) => p.id);
  const newEnts = res.sketch.entities.filter((e) => !api.taken.has(e.id) && !hidden.has(e.id)).map((e) => e.id);
  const named = new Map<string, string>();
  const nm = (x: string | null | undefined) => (x == null ? null : x === "" ? iid(id) : iid(`${id}.${x}`));
  api.adopt(res.sketch, res.construction, iid(id), (x, kind) => {
    if (kind === "helper") return null;
    const n = kind === "point" ? nm(pts[newPts.indexOf(x)]) : nm(ents[newEnts.indexOf(x)]);
    return n;
  });
  pts.forEach((p) => p != null && named.set(p === "" ? id : `${id}.${p}`, nm(p)!));
  ents.forEach((e) => e != null && named.set(e === "" ? id : `${id}.${e}`, nm(e)!));
  for (const [h, i] of named) if (api.cur().points.some((p) => p.id === i) || api.cur().entities.some((e) => e.id === i)) api.handles.set(h, i);
  return named;
}

/** Names the dimensions a module added after index `before`, keeping expressions. */
function nameDims(api: VocabApi, before: number, f: (k: SConstraint) => { name: string; expr?: string } | null) {
  const s = api.cur();
  api.setCur({ ...s, constraints: s.constraints.map((k, j) => (j < before ? k : ((n) => (n ? ({ ...k, name: n.name, ...(n.expr ? { expr: n.expr } : {}) } as SConstraint) : k))(f(k)))) });
}

const pin = (api: VocabApi, pid: string) => {
  const p = api.cur().points.find((q) => q.id === pid);
  if (p) api.push({ type: "fix", p: pid, x: p.x, y: p.y });
};

/** Compiles one vocabulary shape onto the sketch; false when `e.type` is not one of them. */
export function compileVocabEntity(e: Record<string, unknown> & { type: string; id: string }, path: string, api: VocabApi): boolean {
  if (!VOCAB_ENTITY_TYPES.includes(e.type)) return false;
  const constr = !!e.construction;
  const id = e.id;
  const P = (v: unknown) => api.P(v as XY);
  const markConstruction = (named: Map<string, string>, which: string[]) => {
    if (constr) for (const w of which) {
      const i = named.get(w === "" ? id : `${id}.${w}`);
      if (i) api.construction.add(i);
    }
  };
  const fail = (r: { error: string }, at = path) => (api.issue(at, r.error), true);
  const before = api.cur().constraints.length;
  switch (e.type) {
    case "circle_2pt": {
      const D = e.diameter !== undefined ? api.value(e.diameter as Num, `${path}.diameter`) : null;
      if (e.diameter !== undefined && !D) return true;
      const r = circle2(api.cur(), spot(P(e.p1)), P(e.p2), D ? { diameter: Math.abs(D.n) } : {});
      if ("error" in r) return fail(r);
      const named = adoptNamed(api, r, id, ["p1", "p2", "center"], [""]);
      nameDims(api, before, (k) => (k.type === "diameter" ? { name: `${id}.diameter`, expr: D?.expr } : null));
      if (e.fixed) ["p1", ...(D ? [] : ["p2"])].forEach((p) => pin(api, named.get(`${id}.${p}`)!));
      markConstruction(named, [""]);
      return true;
    }
    case "circle_3pt": {
      const pts = (e.points as XY[]).map(P);
      const r = circle3(api.cur(), spot(pts[0]), spot(pts[1]), pts[2]);
      if ("error" in r) return fail(r);
      const named = adoptNamed(api, r, id, ["p1", "p2", "p3", "center"], [""]);
      if (e.fixed) ["p1", "p2", "p3"].forEach((p) => pin(api, named.get(`${id}.${p}`)!));
      markConstruction(named, [""]);
      return true;
    }
    case "tangent_circle": {
      const to = (e.to as string[]).map((h, j) => api.resolve(h, `${path}.to[${j}]`, "curve"));
      if (to.some((x) => !x)) return true;
      const R = e.radius !== undefined ? api.value(e.radius as Num, `${path}.radius`) : null;
      if (e.radius !== undefined && !R) return true;
      if (to.length === 3 && R) return fail({ error: "three curves set the circle; leave out radius" }, `${path}.radius`);
      const r = tangentCircle(api.cur(), to as string[], P(e.near), R ? { radius: Math.abs(R.n) } : {});
      if ("error" in r) return fail(r);
      const named = adoptNamed(api, r, id, ["center"], [""]);
      nameDims(api, before, (k) => (k.type === "radius" ? { name: `${id}.radius`, expr: R?.expr } : null));
      markConstruction(named, [""]);
      return true;
    }
    case "arc_3pt": {
      const R = e.radius !== undefined ? api.value(e.radius as Num, `${path}.radius`) : null;
      if (e.radius !== undefined && !R) return true;
      const r = arc3(api.cur(), spot(P(e.start)), spot(P(e.end)), P(e.through), R ? { radius: Math.abs(R.n) } : {});
      if ("error" in r) return fail(r);
      const named = adoptNamed(api, r, id, ["start", "end", "center"], [""]);
      nameDims(api, before, (k) => (k.type === "radius" ? { name: `${id}.radius`, expr: R?.expr } : null));
      if (e.fixed) ["start", "end", ...(R ? [] : ["center"])].forEach((p) => pin(api, named.get(`${id}.${p}`)!));
      markConstruction(named, [""]);
      return true;
    }
    case "tangent_arc": {
      const from = api.resolve(e.from, `${path}.from`, "point");
      if (!from) return true;
      const R = e.radius !== undefined ? api.value(e.radius as Num, `${path}.radius`) : null;
      if (e.radius !== undefined && !R) return true;
      const r = tangentArc(api.cur(), from, P(e.to), { ...(R ? { radius: Math.abs(R.n) } : {}), ...(typeof e.sweep === "number" ? { sweep: e.sweep } : {}) });
      if ("error" in r) return fail(r);
      const named = adoptNamed(api, r, id, ["end", "center"], [""]);
      nameDims(api, before, (k) => (k.type === "radius" ? { name: `${id}.radius`, expr: R?.expr } : null));
      if (e.fixed) pin(api, named.get(`${id}.end`)!);
      markConstruction(named, [""]);
      return true;
    }
    case "rounded_rectangle": {
      const W = api.value(e.width as Num, `${path}.width`), H = api.value(e.height as Num, `${path}.height`), R = api.value(e.radius as Num, `${path}.radius`);
      if (!W || !H || !R) return true;
      if (!e.center && !e.corner) return fail({ error: "a rounded rectangle needs center or corner (bottom-left of its box)" });
      const w = Math.abs(W.n), h = Math.abs(H.n);
      const c: XY = e.center ? P(e.center) : [P(e.corner)[0] + w / 2, P(e.corner)[1] + h / 2];
      const r = roundedRect(api.cur(), spot(c), [c[0] + w / 2, c[1] + h / 2], Math.abs(R.n), { center: true, width: w, height: h });
      if ("error" in r) return fail(r);
      const S = ["bottom", "right", "top", "left"], A = ["bottom_right", "top_right", "top_left", "bottom_left"];
      const named = adoptNamed(api, r, id, [...S.flatMap((x) => [`${x}_start`, `${x}_end`]), ...A.map((a) => `${a}_center`), "center"], [...S, ...A]);
      nameDims(api, before, (k) => (k.type === "radius" ? { name: `${id}.radius`, expr: R.expr } : k.type === "line_distance" ? (named.get(`${id}.right`) === k.a ? { name: `${id}.width`, expr: W.expr } : { name: `${id}.height`, expr: H.expr }) : null));
      if (e.fixed) pin(api, named.get(`${id}.center`)!);
      markConstruction(named, [...S, ...A]);
      return true;
    }
    case "edge_center_rectangle": {
      const L = api.value(e.length as Num, `${path}.length`), W = api.value(e.width as Num, `${path}.width`);
      if (!L || !W) return true;
      const ang = ((e.angle as number | undefined) ?? 0) * (Math.PI / 180);
      const m = P(e.edge_center);
      const u: XY = [Math.cos(ang), Math.sin(ang)];
      const r = edgeCenterRect(api.cur(), spot(m), [m[0] + u[0], m[1] + u[1]], [m[0] - u[1], m[1] + u[0]], { length: Math.abs(L.n), width: Math.abs(W.n), infer: false });
      if ("error" in r) return fail(r);
      const named = adoptNamed(api, r, id, ["bottom_left", "bottom_right", "top_right", "top_left", "edge_center"], ["bottom", "right", "top", "left"]);
      nameDims(api, before, (k) => (k.type === "length" ? (k.line === named.get(`${id}.bottom`) ? { name: `${id}.length`, expr: L.expr } : { name: `${id}.width`, expr: W.expr }) : null));
      api.orient(named.get(`${id}.bottom`)!, (e.angle as number | undefined) ?? 0, `${id}.angle`);
      if (e.fixed) pin(api, named.get(`${id}.edge_center`)!);
      markConstruction(named, ["bottom", "right", "top", "left"]);
      return true;
    }
    case "overall_slot": {
      const O = api.value(e.overall_length as Num, `${path}.overall_length`), W = api.value(e.width as Num, `${path}.width`);
      if (!O || !W) return true;
      const ang = ((e.angle as number | undefined) ?? 0) * (Math.PI / 180);
      const c = P(e.center), L = Math.abs(O.n);
      const u: XY = [Math.cos(ang) * (L / 2), Math.sin(ang) * (L / 2)];
      const r = overallSlot(api.cur(), spot([c[0] - u[0], c[1] - u[1]]), [c[0] + u[0], c[1] + u[1]], Math.abs(W.n), { length: L, lockWidth: true });
      if ("error" in r) return fail(r);
      const named = adoptNamed(api, r, id, ["start_end", "end_end", "start", "end", "top_start", "bottom_start", "top_end", "bottom_end"], ["axis", "start_arc", "end_arc", "top", "bottom"]);
      nameDims(api, before, (k) => (k.type === "length" ? { name: `${id}.overall_length`, expr: O.expr } : k.type === "distance" ? { name: `${id}.width`, expr: W.expr } : null));
      const axis = named.get(`${id}.axis`)!;
      // A centre on the axis, so it can be placed (and fixed) by it.
      const s0 = api.cur();
      const cid = iid(`${id}.center`);
      api.setCur({ ...s0, points: [...s0.points, { id: cid, x: c[0], y: c[1] }] });
      api.taken.add(cid);
      api.handles.set(`${id}.center`, cid);
      api.push({ type: "midpoint", p: cid, line: axis });
      api.orient(axis, (e.angle as number | undefined) ?? 0, `${id}.angle`);
      if (e.fixed) pin(api, cid);
      markConstruction(named, ["start_arc", "end_arc", "top", "bottom"]);
      return true;
    }
    case "arc_slot_3pt": {
      const W = api.value(e.width as Num, `${path}.width`);
      if (!W) return true;
      const r = arc3Slot(api.cur(), spot(P(e.start)), P(e.end), P(e.through), Math.abs(W.n), { lockWidth: true });
      if ("error" in r) return fail(r);
      const named = adoptNamed(api, r, id, ["center", "start", "end", "outer_start", "inner_start", "outer_end", "inner_end"], ["outer", "inner", "start_cap", "end_cap", "start_radius", "end_radius"]);
      nameDims(api, before, (k) => (k.type === "distance" ? { name: `${id}.width`, expr: W.expr } : k.type === "angle" ? { name: `${id}.sweep` } : null));
      if (e.fixed) ["center", "start"].forEach((p) => pin(api, named.get(`${id}.${p}`)!));
      markConstruction(named, ["outer", "inner", "start_cap", "end_cap"]);
      return true;
    }
    case "polygon_edge": {
      const sides = Math.round(e.sides as number);
      const L = e.length !== undefined ? api.value(e.length as Num, `${path}.length`) : null;
      if (e.length !== undefined && !L) return true;
      const a = P(e.from), b = P(e.to);
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const side: XY = e.side === "right" ? [a[0] + dx / 2 + dy, a[1] + dy / 2 - dx] : [a[0] + dx / 2 - dy, a[1] + dy / 2 + dx];
      const r = polygonByEdge(api.cur(), spot(a), b, sides, { side, ...(L ? { length: Math.abs(L.n) } : {}), infer: false });
      if ("error" in r) return fail(r);
      const n = sides;
      const named = adoptNamed(api, r, id, ["center", ...Array.from({ length: n }, (_, j) => `v${j + 1}`)], [...Array.from({ length: n }, (_, j) => `e${j + 1}`), "circle"]);
      nameDims(api, before, (k) => (k.type === "length" ? { name: `${id}.length`, expr: L?.expr } : null));
      api.orient(named.get(`${id}.e1`)!, (Math.atan2(dy, dx) * 180) / Math.PI, `${id}.angle`);
      if (e.fixed) ["v1", ...(L ? [] : ["v2"])].forEach((p) => pin(api, named.get(`${id}.${p}`)!));
      markConstruction(named, Array.from({ length: n }, (_, j) => `e${j + 1}`));
      return true;
    }
    case "conic": {
      const end = (v: unknown, at: string) => {
        if (typeof v === "string") {
          const pid = api.resolve(v, at, "point");
          if (!pid) return null;
          const p = api.cur().points.find((q) => q.id === pid)!;
          return { id: pid, x: p.x, y: p.y };
        }
        return P(v);
      };
      const s = end(e.start, `${path}.start`), t = end(e.end, `${path}.end`);
      if (!s || !t) return true;
      const r = conic(api.cur(), s, t, P(e.apex), e.rho as number, { tol: (e.tolerance as number | undefined) ?? 0.01 });
      if ("error" in r) return fail(r);
      const pieces = (r.report.detail.pieces as number) ?? 1;
      const ptsNames: (string | null)[] = [];
      if (Array.isArray(e.start)) ptsNames.push("start");
      if (Array.isArray(e.end)) ptsNames.push("end");
      ptsNames.push("apex");
      const named = adoptNamed(api, r, id, ptsNames, ["start_tangent", "end_tangent", ...Array.from({ length: pieces }, (_, j) => `piece${j + 1}`)]);
      void named;
      const sNow = api.cur();
      const splines = sNow.entities.filter((x) => x.type === "spline" && x.id.startsWith(iid(id)));
      if (splines[0]) api.handles.set(id, splines[0].id);
      api.measured({ entity: id, kind: "conic", deviation_mm: r.report.deviation, tolerance_mm: r.report.tolerance, ...r.report.detail });
      if (constr) for (const x of splines) api.construction.add(x.id);
      return true;
    }
    case "equation_curve":
    case "airfoil": {
      let r;
      if (e.type === "equation_curve") {
        r = equationCurve(api.cur(), { x: e.x as string, y: e.y as string, t0: e.t_start as number, t1: e.t_end as number, origin: e.origin ? P(e.origin) : [0, 0], tol: (e.tolerance as number | undefined) ?? 0.01 });
      } else {
        const C = api.value(e.chord as Num, `${path}.chord`);
        if (!C) return true;
        r = airfoil(api.cur(), { code: e.naca as string, chord: Math.abs(C.n), origin: e.origin ? P(e.origin) : [0, 0], angle: (e.angle as number | undefined) ?? 0, tol: (e.tolerance as number | undefined) ?? 0.01, trailingEdge: e.trailing_edge === "open" ? "open" : "closed" });
      }
      if ("error" in r) return fail(r);
      const n = r.report.points;
      const named = adoptNamed(api, r, id, Array.from({ length: n }, (_, j) => `p${j + 1}`), ["", ...(r.made.length > 1 ? ["trailing_edge"] : [])]);
      api.measured({ entity: id, kind: e.type, deviation_mm: r.report.deviation, tolerance_mm: r.report.tolerance, points: n, ...r.report.detail });
      markConstruction(named, ["", "trailing_edge"]);
      return true;
    }
    case "text": {
      const H = api.value(e.height as Num, `${path}.height`);
      if (!H) return true;
      const r = strokeText(api.cur(), { text: e.text as string, at: P(e.at), height: Math.abs(H.n), angle: (e.angle as number | undefined) ?? 0, spacing: (e.spacing as number | undefined) ?? 1 });
      if ("error" in r) return fail(r);
      const named = adoptNamed(api, r, id, [], r.made.map((_, j) => `s${j + 1}`));
      api.measured({ entity: id, kind: "text", strokes: r.made.length, ...r.report.detail });
      markConstruction(named, r.made.map((_, j) => `s${j + 1}`));
      return true;
    }
    case "geometry": {
      const g = e.sketch as Partial<Sketch> | undefined;
      if (!g || !Array.isArray(g.points) || !Array.isArray(g.entities)) return fail({ error: "sketch needs points and entities" }, `${path}.sketch`);
      const src: Sketch = { points: g.points, entities: g.entities, constraints: Array.isArray(g.constraints) ? g.constraints : [] };
      const used = new Set(src.entities.flatMap((x) => (x.type === "line" ? [x.p1, x.p2] : x.type === "circle" ? [x.center] : x.type === "arc" ? [x.center, x.start, x.end] : x.type === "spline" ? x.points : x.type === "ellipse" ? [x.center, x.major] : [x.center, x.major, x.start, x.end])));
      const clip = copyEntities(src, [...src.entities.map((x) => x.id), ...src.points.filter((q) => !used.has(q.id)).map((q) => q.id)]);
      if ("error" in clip) return fail(clip);
      const xs = src.points.map((q) => q.x), ys = src.points.map((q) => q.y);
      const box = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
      const to = e.at ? P(e.at) : null;
      const ref: XY = e.anchor === "bottom_left" ? [box.x0, box.y0] : [(box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2];
      const offset: XY = to && e.anchor && e.anchor !== "as_is" ? [to[0] - ref[0], to[1] - ref[1]] : to ? to : [0, 0];
      const r = pasteClip(api.cur(), clip, { offset });
      if ("error" in r) return fail(r);
      const named = adoptNamed(api, { sketch: r.sketch, construction: r.construction }, id, [], r.made.map((_, j) => `e${j + 1}`));
      const kinds: Record<string, number> = {};
      for (const x of clip.entities) kinds[x.type] = (kinds[x.type] ?? 0) + 1;
      api.measured({ entity: id, kind: "geometry", entities: kinds, constraints: clip.constraints.length, size_mm: [+(box.x1 - box.x0).toFixed(4), +(box.y1 - box.y0).toFixed(4)] });
      markConstruction(named, r.made.map((_, j) => `e${j + 1}`));
      return true;
    }
    case "svg": {
      const W = e.width !== undefined ? api.value(e.width as Num, `${path}.width`) : null;
      if (e.width !== undefined && !W) return true;
      const r = importSvg(api.cur(), e.svg as string, { at: e.at ? P(e.at) : [0, 0], anchor: e.anchor === "bottom_left" ? "bottom_left" : "center", ...(W ? { width: Math.abs(W.n) } : {}), unit: e.unit === "mm" ? "mm" : "px" });
      if (!r.ok) return fail(r);
      const named = adoptNamed(api, { sketch: r.sketch, construction: [] }, id, [], r.made.map((_, j) => `e${j + 1}`));
      api.measured({ entity: id, kind: "svg", entities: r.report.entities, skipped: r.report.skipped, size_mm: r.report.size, mm_per_unit: r.report.scale, arc_deviation_mm: r.report.arcDeviation, ...(r.report.warnings.length ? { warnings: r.report.warnings } : {}) });
      markConstruction(named, r.made.map((_, j) => `e${j + 1}`));
      return true;
    }
  }
  return false;
}

/** The drawn curve nearest `at` (within `within` mm), for trims by position. */
function nearestCurve(s: Sketch, at: XY, construction: Set<string>, within: number): string | null {
  const hidden = hiddenIds(s);
  const P0 = new Map(s.points.map((p) => [p.id, p] as const));
  let best: { id: string; d: number } | null = null;
  for (const e of s.entities) {
    if (hidden.has(e.id) || e.id.startsWith("ref-")) continue;
    const d = distanceTo(e, P0, at);
    if (d <= within && (!best || d < best.d)) best = { id: e.id, d };
  }
  void construction;
  return best?.id ?? null;
}

function distanceTo(e: SEntity, P0: Map<string, { x: number; y: number }>, q: XY): number {
  const xy = (id: string): XY | null => {
    const p = P0.get(id);
    return p ? [p.x, p.y] : null;
  };
  if (e.type === "line") {
    const a = xy(e.p1), b = xy(e.p2);
    if (!a || !b) return Infinity;
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / Math.max(dx * dx + dy * dy, 1e-300)));
    return Math.hypot(a[0] + t * dx - q[0], a[1] + t * dy - q[1]);
  }
  if (e.type === "circle" || e.type === "arc") {
    const c = xy(e.center);
    if (!c) return Infinity;
    const r = e.type === "circle" ? e.r : Math.hypot(xy(e.start)![0] - c[0], xy(e.start)![1] - c[1]);
    return Math.abs(Math.hypot(q[0] - c[0], q[1] - c[1]) - r);
  }
  // Ellipses and splines: by their points (coarse, only to choose between curves).
  const pts = (e.type === "spline" ? e.points : [e.center]).map(xy).filter((p): p is XY => !!p);
  return Math.min(...pts.map((p) => Math.hypot(p[0] - q[0], p[1] - q[1])));
}

/** Compiles one vocabulary operation (not the post ones); false when `o.type` is not one of them. */
export function compileVocabOperation(o: Record<string, unknown> & { type: string }, at: string, api: VocabApi): boolean {
  if (!VOCAB_OPERATION_TYPES.includes(o.type) || POST_OPERATIONS.has(o.type)) return false;
  const P = (v: unknown) => api.P(v as XY);
  const cons = () => [...api.construction];
  const inherit = (added: { id: string; from: string }[]) => {
    for (const a of added) if (api.construction.has(a.from)) api.construction.add(a.id);
  };
  const keep = (next: Sketch) => {
    // Trim, extend and split return a plain sketch: put back the sketcher's metadata (hidden helpers,
    // pattern definitions) as its own commit does, dropping helpers whose owners went.
    const fe = finishEdit(api.cur(), next, api.construction);
    const s = fe.sketch;
    for (const c of fe.construction) api.construction.add(c);
    api.setCur(s);
    for (const p of s.points) api.taken.add(p.id);
    for (const e of s.entities) {
      api.taken.add(e.id);
      if (!api.handles.has(e.id)) api.handles.set(e.id, e.id);
    }
    for (const p of s.points) if (!api.handles.has(p.id)) api.handles.set(p.id, p.id);
  };
  const editResult = (r: { ok: true; sketch: Sketch; note?: string; measured?: Record<string, number> } | { ok: false; error: string }, what: Record<string, unknown>) => {
    if (!r.ok) return api.issue(at, r.error);
    keep(r.sketch);
    api.measured({ ...what, ...(r.measured ?? {}), ...(r.note ? { note: r.note } : {}) });
  };
  switch (o.type) {
    case "trim": {
      const p = P(o.at);
      const id = o.curve ? api.resolve(o.curve, `${at}.curve`, "curve") : nearestCurve(api.cur(), p, api.construction, 1 * api.k);
      if (!id) {
        if (!o.curve) api.issue(`${at}.at`, "no curve within 1 unit of that point: give curve, or a point on it");
        return true;
      }
      const r = trimAt(api.cur(), id, p);
      if (!r) return api.issue(at, "nothing to trim there"), true;
      inherit(r.added);
      for (const x of r.removed) api.construction.delete(x);
      keep(r.sketch);
      api.measured({ operation: "trim", removed: r.removed.length, added: r.added.length });
      return true;
    }
    case "trim_path": {
      const path = (o.path as XY[]).map(P);
      const before = new Map(api.cur().entities.map((e) => [e.id, JSON.stringify(e)] as const));
      const pointsBefore = new Map(api.cur().points.map((q) => [q.id, `${q.x},${q.y}`] as const));
      let s = api.cur();
      for (let j = 1; j < path.length; j++) {
        const r = trimAlong(s, path[j - 1], path[j]);
        if (!r) continue;
        inherit(r.added);
        s = r.sketch;
      }
      if (s === api.cur()) return api.issue(`${at}.path`, "the path crosses no curve"), true;
      // A trim shortens a curve in place, removes it, or cuts it in two: count each.
      const after = new Map(s.entities.map((e) => [e.id, e] as const));
      const moved = (e: SEntity) => (e.type === "line" ? [e.p1, e.p2] : e.type === "arc" || e.type === "elliptical_arc" ? [e.start, e.end] : e.type === "spline" ? e.points : []).some((q) => {
        const p0 = s.points.find((x) => x.id === q);
        return !pointsBefore.has(q) || (p0 && pointsBefore.get(q) !== `${p0.x},${p0.y}`);
      });
      const removed = [...before.keys()].filter((id) => !after.has(id)).length;
      const shortened = [...after.values()].filter((e) => before.has(e.id) && (before.get(e.id) !== JSON.stringify(e) || moved(e))).length;
      const added = [...after.keys()].filter((id) => !before.has(id)).length;
      keep(s);
      api.measured({ operation: "trim_path", removed, shortened, added });
      return true;
    }
    case "extend": {
      const id = api.resolve(o.curve, `${at}.curve`, "curve");
      if (!id) return true;
      const r = extendCurve(api.cur(), id, P(o.near));
      if (!r.ok) return api.issue(at, r.error), true;
      keep(r.sketch);
      api.measured({ operation: "extend", curve: o.curve });
      return true;
    }
    case "split": {
      const id = api.resolve(o.curve, `${at}.curve`, "curve");
      if (!id) return true;
      const plan = planSplit(api.cur(), id, P(o.at), 0.01 * api.k);
      if ("error" in plan) return api.issue(at, plan.error), true;
      const r = splitCurve(api.cur(), plan);
      if (!r.ok) return api.issue(at, r.error), true;
      if (api.construction.has(id)) api.construction.add(r.second);
      keep(r.sketch);
      api.measured({ operation: "split", curve: o.curve, second: r.second, ...(r.dropped.length ? { dropped: r.dropped } : {}) });
      return true;
    }
    case "intersect": {
      const a = api.resolve(o.a, `${at}.a`, "curve"), b = api.resolve(o.b, `${at}.b`, "curve");
      if (!a || !b) return true;
      editResult(intersect(api.cur(), a, P(o.a_keep), b, P(o.b_keep)), { operation: "intersect" });
      return true;
    }
    case "mirror": {
      const srcs = api.sources(o.of, `${at}.of`);
      const axis = api.resolve(o.axis, `${at}.axis`, "line");
      if (!srcs || !axis) return true;
      const r = mirrorEntities(api.cur(), srcs, axis);
      if (!r) return api.issue(at, "nothing to mirror"), true;
      for (const c of r.copies) if (api.construction.has(c.from)) api.construction.add(c.id);
      keep(r.sketch);
      api.measured({ operation: "mirror", copies: r.copies.length });
      return true;
    }
    case "transform": {
      const srcs = api.sources(o.of, `${at}.of`);
      if (!srcs) return true;
      const given = ["move", "rotate", "scale"].filter((k) => o[k] !== undefined);
      if (given.length !== 1) return api.issue(at, "give exactly one of move, rotate or scale"), true;
      const rot = o.rotate as { about: XY; angle: number } | undefined, sc = o.scale as { about: XY; factor: number } | undefined;
      const t = o.move ? { kind: "move" as const, dx: P(o.move)[0], dy: P(o.move)[1] } : rot ? { kind: "rotate" as const, about: P(rot.about), deg: rot.angle } : { kind: "scale" as const, about: P(sc!.about), factor: sc!.factor };
      editResult(transform(api.cur(), srcs, t), { operation: "transform", kind: t.kind });
      return true;
    }
    case "copy": {
      const srcs = api.sources(o.of, `${at}.of`);
      if (!srcs) return true;
      const clip = copyEntities(api.cur(), srcs, cons());
      if ("error" in clip) return api.issue(at, clip.error), true;
      const before = new Set([...api.cur().points.map((p) => p.id), ...api.cur().entities.map((e) => e.id)]);
      const r = pasteClip(api.cur(), clip, { offset: P(o.offset) });
      if ("error" in r) return api.issue(at, r.error), true;
      // Copies named <id>_<original>.
      const byOrder = clip.entities.map((e) => e.id);
      const madeEnts = r.sketch.entities.filter((e) => !before.has(e.id)).map((e) => e.id);
      const pid = iid(String(o.id));
      api.adopt(r.sketch, r.construction, pid, (x, kind) => (kind === "point" ? null : (() => {
        const j = madeEnts.indexOf(x);
        return j >= 0 && byOrder[j] ? `${pid}_${byOrder[j]}` : null;
      })()));
      api.measured({ operation: "copy", copies: r.made.length });
      return true;
    }
    case "divide": {
      const id = api.resolve(o.curve, `${at}.curve`, "curve");
      if (!id) return true;
      const r = divideCurve(api.cur(), id, o.count as number);
      if (!r.ok) return api.issue(at, r.error), true;
      const made = r.made;
      const pid = String(o.id);
      api.adopt(r.sketch, [], iid(pid), (x, kind) => (kind === "point" && made.includes(x) ? iid(`${pid}.p${made.indexOf(x) + 1}`) : null));
      made.forEach((_, j) => api.handles.set(`${pid}.p${j + 1}`, iid(`${pid}.p${j + 1}`)));
      api.measured({ operation: "divide", ...(r.measured ?? {}), note: r.note });
      return true;
    }
    case "insert_spline_point": {
      const id = api.resolve(o.spline, `${at}.spline`, "curve");
      if (!id) return true;
      editResult(insertSplinePoint(api.cur(), id, P(o.near)), { operation: "insert_spline_point", spline: o.spline });
      return true;
    }
    case "remove_spline_point": {
      const id = api.resolve(o.spline, `${at}.spline`, "curve"), p = api.resolve(o.point, `${at}.point`, "point");
      if (!id || !p) return true;
      editResult(removeSplinePoint(api.cur(), id, p), { operation: "remove_spline_point", spline: o.spline });
      return true;
    }
    case "reverse_spline": {
      const id = api.resolve(o.spline, `${at}.spline`, "curve");
      if (!id) return true;
      editResult(reverseSpline(api.cur(), id), { operation: "reverse_spline", spline: o.spline });
      return true;
    }
    case "break_offset": {
      const h = String(o.of ?? "");
      const pre = iid(h);
      const direct = api.handles.get(h) ?? (api.taken.has(pre) ? pre : null);
      const hiddenNow = hiddenIds(api.cur());
      const ids = direct && api.cur().entities.some((e) => e.id === direct) ? [direct] : api.cur().entities.filter((e) => e.id.startsWith(`${pre}_`) && !hiddenNow.has(e.id)).map((e) => e.id);
      if (!ids.length) return api.issue(`${at}.of`, `${show(h)} is not in this sketch`), true;
      editResult(breakOffset(api.cur(), ids), { operation: "break_offset" });
      return true;
    }
  }
  return false;
}

/** The post operations: after the constraints, in the order given. */
export function compilePostOperation(o: Record<string, unknown> & { type: string }, at: string, api: VocabApi, dimensionName: (k: SConstraint) => string | undefined): void {
  switch (o.type) {
    case "auto_constrain": {
      if (!api.solve) return api.issue(at, "auto_constrain needs the solver (not available here)");
      const r = autoConstrain(api.cur(), api.construction, api.solve, { tol: ((o.tolerance as number | undefined) ?? 0.01) * api.k, angleDeg: (o.angle_tolerance as number | undefined) ?? 0.5 });
      if (!r.ok) return api.issue(at, r.error);
      api.setCur(r.sketch);
      api.measured({ operation: "auto_constrain", added: r.report.added, declined: r.report.declined, dof_before: r.report.dofBefore, dof_after: r.report.dofAfter });
      return;
    }
    case "tie_loose_ends": {
      // With the solver, ends pinned a hair apart (fixed shapes from rounded numbers) are merged
      // instead of tied by a coincident that conflicts with both pins.
      const r = tieLooseEnds(api.cur(), api.construction, (o.tolerance as number) * api.k, api.solve);
      if (!r.ok) return api.issue(at, r.error);
      api.setCur(r.sketch);
      api.measured({ operation: "tie_loose_ends", ...(r.measured ?? {}), note: r.note });
      return;
    }
    case "dimension_display": {
      const name = String(o.dimension ?? "");
      let s = api.cur();
      const index = s.constraints.findIndex((k) => dimensionName(k) === name);
      const dIndex = drivenOf(s).findIndex((k) => dimensionName(k) === name);
      if (index < 0 && dIndex < 0) {
        const names = s.constraints.map((k) => dimensionName(k)).filter(Boolean);
        return api.issue(`${at}.dimension`, `${show(name)} is not a dimension of this sketch${names.length ? `. Dimensions: ${names.join(", ")}` : ""}`);
      }
      const notes: string[] = [];
      let i = index, driven = index < 0;
      if (driven) i = dIndex;
      if (o.show) {
        const cur = (driven ? drivenOf(s) : s.constraints)[i];
        if ((o.show === "diameter") !== (cur.type === "diameter")) {
          const r = toggleRadiusDiameter(s, i, { driven });
          if (!r.ok) return api.issue(`${at}.show`, r.error);
          s = r.sketch;
          notes.push(r.note);
        }
      }
      if (o.prefix !== undefined || o.suffix !== undefined || o.override !== undefined) {
        const r = setDimensionText(s, i, { prefix: o.prefix as string | undefined, suffix: o.suffix as string | undefined, override: o.override as string | undefined }, { driven });
        if (!r.ok) return api.issue(at, r.error);
        s = r.sketch;
        notes.push(r.note);
      }
      if (o.driven === true && !driven) {
        const r = makeDriven(s, i);
        if (!r.ok) return api.issue(at, r.error);
        s = r.sketch;
        driven = true;
        notes.push(r.note);
      } else if (o.driven === false && driven) {
        return api.issue(`${at}.driven`, "making a driven dimension driving again is done in the app or by adding the dimension anew (its value is what it measures)");
      }
      api.setCur(s);
      api.measured({ operation: "dimension_display", dimension: name, note: notes.join("; ") });
      return;
    }
  }
}

// ------------------------------------------------------------------ section into a sketch (sketch_section tool)

export { sectionToSketch, type MeshInput };

// ------------------------------------------------------------------ help

export interface VocabTopic {
  /** What it is, its parameters and what it reports, in a few sentences. */
  help: string;
  /** A worked example: create_sketch (or edit_sketch) arguments, minus document_id. */
  example: { tool: "create_sketch" | "edit_sketch" | "sketch_section" | "sketch_loose_ends" | "insert_dxf_into_sketch"; arguments: Record<string, unknown> };
}

const cs = (entities: unknown[], extra: Record<string, unknown> = {}) => ({ tool: "create_sketch" as const, arguments: { plane: "plane:top", entities, ...extra } });

export const VOCAB_HELP: Record<string, VocabTopic> = {
  circle_2pt: { help: "A circle from the two ends of a diameter. With diameter, p2 gives only the direction and the diameter is a dimension. 4 DOF without it (the circle, and the diameter's turn); fixed pins p1 and p2.", example: cs([{ type: "circle_2pt", id: "c", p1: [0, 0], p2: [20, 0], fixed: true }]) },
  circle_3pt: { help: "The circle through three points (each stays on it). Fixed pins the three points: fully defined.", example: cs([{ type: "circle_3pt", id: "c", points: [[0, 0], [20, 0], [10, 8]], fixed: true }]) },
  tangent_circle: { help: "A circle tangent to two curves (with radius, or near sets it) or three (fully set by them). The side of each curve it touches is the side `near` is on. Lines, circles and arcs.", example: cs([{ type: "rectangle", id: "box", center: [0, 0], width: 40, height: 30, fixed: true }, { type: "tangent_circle", id: "fit", to: ["box.bottom", "box.left", "box.top"], near: [-8, 0] }]) },
  arc_3pt: { help: "An arc from start, through a point, to end. radius locks the size (through then only picks the side).", example: cs([{ type: "arc_3pt", id: "a", start: [0, 0], through: [10, 5], end: [20, 0], fixed: true }]) },
  tangent_arc: { help: "An arc that continues a line or arc from its free end without a kink, to `to` (or by radius and sweep).", example: cs([{ type: "line", id: "base", from: [0, 0], to: [20, 0], fixed: true }, { type: "tangent_arc", id: "bend", from: "base.end", to: [30, 10] }]) },
  rounded_rectangle: { help: "A rectangle with four tangent corner arcs of one radius; width, height and radius are dimensions (expressions allowed). Fixed pins its centre: fully defined.", example: cs([{ type: "rounded_rectangle", id: "plate", center: [0, 0], width: 80, height: 50, radius: 6, fixed: true }]) },
  edge_center_rectangle: { help: "A rectangle placed by the middle of one edge (`edge_center`), the edge along `angle`, the width to the left of it.", example: cs([{ type: "edge_center_rectangle", id: "tab", edge_center: [0, 0], length: 30, width: 12, fixed: true }]) },
  overall_slot: { help: "A straight slot dimensioned end to end (overall_length) and by width, about its centre. (slot is the centre-to-centre one; arc_slot the one about a centre.)", example: cs([{ type: "overall_slot", id: "s", center: [0, 0], overall_length: 40, width: 8, fixed: true }]) },
  arc_slot_3pt: { help: "A slot bent along the arc through start, through and end; width is a dimension.", example: cs([{ type: "arc_slot_3pt", id: "s", start: [20, 0], through: [14.142, 14.142], end: [0, 20], width: 4, fixed: true }]) },
  polygon_edge: { help: "A regular polygon built on one edge from→to (left of it unless side right). A polygon is N lines held equal with corners on a construction circle, not a new entity: trims, fillets and dimensions work on its sides.", example: cs([{ type: "polygon_edge", id: "hex", from: [0, 0], to: [10, 0], sides: 6, length: 10, fixed: true }]) },
  conic: { help: "A conic (rho < 0.5 ellipse, 0.5 parabola, > 0.5 hyperbola) from start to end whose end tangents meet at apex, as cubic Bézier pieces within tolerance of the true rational conic. start/end may be existing point handles (it joins them). The result's measured list gives the deviation reached and the piece count.", example: cs([{ type: "conic", id: "k", start: [0, 0], apex: [20, 15], end: [40, 0], rho: 0.6, tolerance: 0.005 }]) },
  equation_curve: { help: "x(t), y(t) for t from t_start to t_end (radians), about origin, as a pinned fit-point spline within tolerance; closed if it ends where it began (then a region). Reports the deviation and point count.", example: cs([{ type: "equation_curve", id: "rose", x: "15*cos(2*t)*cos(t)", y: "15*cos(2*t)*sin(t)", t_start: 0, t_end: 6.283185307, tolerance: 0.01 }]) },
  airfoil: { help: "A NACA 4-digit airfoil (m p tt: max camber %, its position in tenths, thickness %), leading edge at origin, chord along angle. A closed spline within tolerance (closed trailing edge by default). Reports deviation, max thickness and where.", example: cs([{ type: "airfoil", id: "wing", naca: "2412", chord: 100, origin: [0, 0], angle: 0 }]) },
  text: { help: "Text in Stroke Sans, the built-in single-stroke font (lines, arcs, circles a pen or cutter follows; not filled, so it makes no regions). height is the cap height. Pinned.", example: cs([{ type: "text", id: "label", text: "THRIVIMA 2026", at: [0, 0], height: 8 }]) },
  geometry: { help: "Raw gc-sketch geometry pasted in under fresh ids (with the constraints wholly inside it): the layers insert_dxf_into_sketch reads from a DXF, or curves taken from another sketch with get_feature. as_is keeps its coordinates; center or bottom_left puts its box at `at`.", example: cs([{ type: "geometry", id: "g", sketch: { points: [{ id: "a", x: 0, y: 0 }, { id: "b", x: 30, y: 0 }, { id: "c", x: 15, y: 20 }], entities: [{ type: "line", id: "l1", p1: "a", p2: "b" }, { type: "line", id: "l2", p1: "b", p2: "c" }, { type: "line", id: "l3", p1: "c", p2: "a" }] }, at: [0, 0], anchor: "center" }]) },
  insert_dxf_into_sketch: { help: "Reads a DXF with the server's DXF reader (unit from the file or `units`; DWG and binary DXF are refused with what to do) and pastes its layers into an existing sketch as geometry, placed like `geometry`. Give the DXF text (dxf), an uploaded file's hash, or, with a local MCP server, a path.", example: { tool: "insert_dxf_into_sketch", arguments: { sketch: "Sketch 1", dxf: "0\nSECTION\n2\nENTITIES\n0\nLINE\n8\n0\n10\n0\n20\n0\n11\n40\n21\n0\n0\nENDSEC\n0\nEOF\n", at: [0, 0], anchor: "center" } } },
  svg: { help: "An SVG drawing inserted as geometry (paths, lines, polygons, rounded rects, circles, ellipses; transforms and viewBox honoured; y flipped to read upright). Béziers become exact control-point splines; arcs stay arcs. Text and images are skipped and counted.", example: cs([{ type: "svg", id: "logo", svg: "<svg width=\"20mm\" height=\"20mm\" viewBox=\"0 0 20 20\"><path d=\"M2 2 H18 V18 Q10 10 2 18 Z\"/></svg>", at: [0, 0] }]) },
  trim: { help: "Remove the piece of a curve between its crossings at a point (operations, in order after the shapes).", example: cs([{ type: "line", id: "a", from: [0, 0], to: [20, 0] }, { type: "line", id: "b", from: [10, -5], to: [10, 5] }], { operations: [{ type: "trim", at: [15, 0], curve: "a" }] }) },
  trim_path: { help: "Power trim: every piece the polyline crosses is removed.", example: cs([{ type: "rectangle", id: "r", center: [0, 0], width: 20, height: 10 }, { type: "line", id: "m", from: [0, -10], to: [0, 10] }], { operations: [{ type: "trim_path", path: [[-1, 8], [1, 8]] }] }) },
  extend: { help: "Run a curve's end on to the next curve it meets.", example: cs([{ type: "line", id: "a", from: [0, 0], to: [8, 0] }, { type: "line", id: "w", from: [10, -5], to: [10, 5] }], { operations: [{ type: "extend", curve: "a", near: [8, 0] }] }) },
  split: { help: "Break a line or arc in two at a point; its constraints are kept where they still mean something.", example: cs([{ type: "line", id: "a", from: [0, 0], to: [20, 0] }], { operations: [{ type: "split", curve: "a", at: [10, 0] }] }) },
  intersect: { help: "Cut or extend two lines/arcs to where they meet, keeping each one's side at a_keep / b_keep; they then share the corner point.", example: cs([{ type: "line", id: "a", from: [0, 0], to: [8, 0] }, { type: "line", id: "b", from: [10, 2], to: [10, 10] }], { operations: [{ type: "intersect", a: "a", a_keep: [2, 0], b: "b", b_keep: [10, 8] }] }) },
  offset: { help: "Offset (existing) with detach: use break_offset after it to free the copy from its original (it keeps its shape, no longer follows).", example: cs([{ type: "rounded_rectangle", id: "p", center: [0, 0], width: 40, height: 20, radius: 4, fixed: true }], { operations: [{ type: "offset", id: "lip", of: ["p"], distance: 2, side: "inside" }, { type: "break_offset", of: "lip" }] }) },
  break_offset: { help: "Detach an offset (by its id or one of its copies) from its original: the offset dimension and hidden links go; the copy keeps its sides' directions and tangent corners.", example: cs([{ type: "circle", id: "c", center: [0, 0], diameter: 20, fixed: true }], { operations: [{ type: "offset", id: "ring", of: ["c"], distance: 3 }, { type: "break_offset", of: "ring" }] }) },
  mirror: { help: "Mirror copies across a line, held symmetric to the originals.", example: cs([{ type: "line", id: "axis", from: [0, -10], to: [0, 10], construction: true, fixed: true }, { type: "circle", id: "h", center: [8, 0], diameter: 4 }], { operations: [{ type: "mirror", of: ["h"], axis: "axis" }] }) },
  transform: { help: "Move ([dx, dy]), rotate {about, angle} or scale {about, factor} shapes. Pins move with them; a turn that is not a quarter drops horizontal/vertical (said in measured); scaling scales radii and the selection's own dimensions (variable-driven ones are kept and said).", example: cs([{ type: "rectangle", id: "r", center: [0, 0], width: 20, height: 10, fixed: true }], { operations: [{ type: "transform", of: ["r"], move: [30, 0] }] }) },
  copy: { help: "Copy shapes with their internal constraints by an offset (copy + paste in one).", example: cs([{ type: "rounded_rectangle", id: "p", center: [0, 0], width: 20, height: 10, radius: 2, fixed: true }], { operations: [{ type: "copy", id: "p2", of: ["p"], offset: [30, 0] }] }) },
  divide: { help: "Points dividing a curve into count equal pieces: held equally spaced on lines, arcs and circles (they follow it); at equal arc length on ellipses and splines.", example: cs([{ type: "line", id: "rail", from: [0, 0], to: [100, 0], fixed: true }], { operations: [{ type: "divide", id: "ticks", curve: "rail", count: 4 }] }) },
  insert_spline_point: { help: "Add a point to a spline near a position; reports how far the curve moved.", example: cs([{ type: "spline", id: "s", points: [[0, 0], [10, 10], [20, 0], [30, 10]] }], { operations: [{ type: "insert_spline_point", spline: "s", near: [15, 6] }] }) },
  remove_spline_point: { help: "Remove an inner point of a spline (not an end); reports the shape change.", example: cs([{ type: "spline", id: "s", points: [[0, 0], [10, 10], [20, 0], [30, 10]] }], { operations: [{ type: "remove_spline_point", spline: "s", point: "s.p2" }] }) },
  reverse_spline: { help: "Run a spline the other way: same curve, start and end swapped (sweeps and paths follow the new direction).", example: cs([{ type: "spline", id: "s", points: [[0, 0], [10, 10], [20, 0]] }], { operations: [{ type: "reverse_spline", spline: "s" }] }) },
  auto_constrain: { help: "After the constraints: adds the coincident, T-joint, horizontal/vertical and tangent constraints the drawing shows but does not hold, each tried with the solver and kept only if consistent, not redundant and within tolerance. measured gives the counts and DOF before and after.", example: cs([{ type: "polyline", id: "p", points: [[0, 0], [30, 0.1], [30.1, 20], [0, 20]] }], { operations: [{ type: "auto_constrain", tolerance: 0.01, angle_tolerance: 0.5 }] }) },
  tie_loose_ends: { help: "After the constraints: joins open ends closer than tolerance (coincident) or lands an end on a curve it nearly touches; measured gives found, tied, remaining and the largest gap closed.", example: cs([{ type: "line", id: "a", from: [0, 0], to: [10, 0] }, { type: "line", id: "b", from: [10.02, 0.01], to: [10, 10] }], { operations: [{ type: "tie_loose_ends", tolerance: 0.05 }] }) },
  dimension_display: { help: "After the constraints: show a radius as a diameter (or back), make a dimension driven (a reference that measures and constrains nothing: its DOF comes back), or set prefix / suffix / override text (an override is marked *).", example: cs([{ type: "circle", id: "h", center: [0, 0], radius: 5, fixed: true }], { operations: [{ type: "dimension_display", dimension: "h.radius", show: "diameter", prefix: "4× ", suffix: " THRU" }] }) },
  sketch_section: { help: "Draws where the sketch plane cuts the bodies (their display mesh): mode curves (intersection curve: lines, arcs, circles, splines per face) or spline (fit curves to section: fewest splines within tolerance). Reports the deviation from the section.", example: { tool: "sketch_section", arguments: { sketch: "Sketch 2", mode: "curves", tolerance: 0.01 } } },
  sketch_loose_ends: { help: "Lists the open ends of a sketch's drawn profile, each with its nearest other end and the gap; tie them with the tie_loose_ends operation.", example: { tool: "sketch_loose_ends", arguments: { sketch: "Sketch 1" } } },
};

export const ENTITY_KIND_HELP = (): string => VOCAB_ENTITY_TYPES.join(", ");
