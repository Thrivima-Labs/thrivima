/**
 * Typed coordinates in the drawing readout (R5F-11), modelled on AutoCAD's
 * dynamic input and Fusion 360's sketch fields:
 *
 *   `12, -4`       absolute x, y from the sketch origin
 *   `@5, 3`        relative to the last point placed
 *   `40<30`        polar: 40 at 30° from the origin
 *   `@40<30`       polar from the last point
 *
 * Each part takes an expression (`#l_upper - 4.95`). The point is placed
 * there AND held there by driving dimensions that keep the expressions, so the
 * geometry follows the variables: horizontal and vertical distances for x, y
 * (a zero becomes an alignment), and for polar a construction line with its
 * length and its angle to the X axis. Pure: the session parses with its own
 * expression evaluator and commits the result.
 */
import { REF_ORIGIN, REF_X } from "./refs";
import { nextId, type SConstraint, type Sketch } from "./sketchModel";

export type Pt = [number, number];

export interface CoordText {
  rel: boolean;
  polar: boolean;
  /** x (or r) and y (or θ) as typed. */
  a: string;
  b: string;
}

/** A typed part: its value, and the expression to keep when it names a variable. */
export interface Num {
  value: number;
  expr?: string;
}

export type Coord = { rel: boolean; polar: false; x: Num; y: Num } | { rel: boolean; polar: true; r: Num; deg: Num };

/** Splits at a top-level `sep` (not inside parentheses, as in `max(a, b)`). */
function splitTop(text: string, sep: string): [string, string] | null {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (depth === 0 && ch === sep) return [text.slice(0, i), text.slice(i + 1)];
  }
  return null;
}

/** The coordinate syntax in `text`, or null when it is a plain value (a length, say). */
export function splitCoord(text: string): CoordText | null {
  let t = text.trim();
  const rel = t.startsWith("@");
  if (rel) t = t.slice(1).trim();
  const polar = splitTop(t, "<");
  if (polar) return { rel, polar: true, a: polar[0].trim(), b: polar[1].trim() };
  const xy = splitTop(t, ",") ?? splitTop(t, ";");
  if (xy) return { rel, polar: false, a: xy[0].trim(), b: xy[1].trim() };
  return rel ? { rel, polar: false, a: t, b: "" } : null;
}

/** `ct`'s parts read by `one` (the session's expression parser): the coordinate, or null when a part is not a value. */
export function parseCoordText(ct: CoordText, one: (text: string, kind: "length" | "angle") => Num | null): Coord | null {
  if (!ct.a || !ct.b) return null;
  const a = one(ct.a, "length"), b = one(ct.b, ct.polar ? "angle" : "length");
  if (!a || !b) return null;
  return ct.polar ? { rel: ct.rel, polar: true, r: a, deg: b } : { rel: ct.rel, polar: false, x: a, y: b };
}

/**
 * Where a tool's next step aims when the pointer has not been on the canvas
 * (the tool picked from the toolbar, the first point typed): along +X from
 * the last click, so typed sizes still place the shape.
 */
export function aimWithoutPointer(clicks: readonly { x: number; y: number }[]): Pt | null {
  const last = clicks.at(-1);
  return last ? [last.x + 1, last.y] : null;
}

/** Where the typed point goes: `last` is the point placed before (relative input), else the origin. */
export function coordTarget(c: Coord, last: Pt | null): Pt {
  const base: Pt = c.rel && last ? last : [0, 0];
  if (!c.polar) return [base[0] + c.x.value, base[1] + c.y.value];
  const t = (c.deg.value * Math.PI) / 180;
  return [base[0] + c.r.value * Math.cos(t), base[1] + c.r.value * Math.sin(t)];
}

/** A pin: once a point exists at `at`, these dimensions hold it there (see `applyPins`). */
export interface Pin {
  at: Pt;
  coord: Coord;
  /** The point the input was relative to: a point id (the origin's for absolute input), or where a point not yet made will be. */
  from: string | Pt;
}

const withExpr = (c: SConstraint, e?: string): SConstraint => (e ? ({ ...c, expr: e } as unknown as SConstraint) : c);
const ZERO = 1e-9;

/** The constraints that hold `p` at `coord` from `from`, plus a construction line for polar input. */
export function pinConstraints(s: Sketch, p: string, pin: Pin & { from: string }): { sketch: Sketch; construction: string[] } {
  const from = pin.from;
  const c = pin.coord;
  const add: SConstraint[] = [];
  if (!c.polar) {
    // Signed: b − a. A zero is an alignment, not a 0 mm dimension (the DSL refused 0, R5F-07).
    add.push(Math.abs(c.x.value) < ZERO && !c.x.expr ? { type: "h_distance", a: from, b: p, d: 0, align: true } : withExpr({ type: "h_distance", a: from, b: p, d: c.x.value }, c.x.expr));
    add.push(Math.abs(c.y.value) < ZERO && !c.y.expr ? { type: "v_distance", a: from, b: p, d: 0, align: true } : withExpr({ type: "v_distance", a: from, b: p, d: c.y.value }, c.y.expr));
    return { sketch: { ...s, constraints: [...s.constraints, ...add] }, construction: [] };
  }
  // Polar: a construction line from the reference point, with its length and its angle to the X axis.
  const line = nextId(s, "l");
  const sk: Sketch = { ...s, entities: [...s.entities, { type: "line", id: line, p1: from, p2: p }] };
  add.push(withExpr({ type: "length", line, d: Math.abs(c.r.value) }, c.r.expr));
  add.push(withExpr({ type: "angle", a: REF_X, b: line, deg: wrap(c.deg.value) }, c.deg.expr));
  return { sketch: { ...sk, constraints: [...sk.constraints, ...add] }, construction: [line] };
}

/** A pin's spot as plain absolute values, for when the point it was relative to is gone. */
function absolute(pin: Pin): Coord {
  return { rel: false, polar: false, x: { value: pin.at[0] }, y: { value: pin.at[1] } };
}

const wrap = (deg: number) => {
  const d = ((deg % 360) + 360) % 360;
  return d > 180 ? d - 360 : d;
};

/**
 * `after` (a shape just drawn on `before`) with each pin applied to the point
 * that now sits at its spot: a point the shape made, else none (an existing
 * point is already held by what made it). Pins left unmatched are returned.
 */
export function applyPins(before: Sketch, after: Sketch, pins: readonly Pin[], tol = 1e-6): { sketch: Sketch; construction: string[]; left: Pin[] } {
  const old = new Set(before.points.map((q) => q.id));
  let sketch = after;
  const construction: string[] = [];
  const left: Pin[] = [];
  const used = new Set<string>();
  for (const pin of pins) {
    const p = sketch.points.find((q) => !old.has(q.id) && !used.has(q.id) && Math.hypot(q.x - pin.at[0], q.y - pin.at[1]) < tol);
    if (!p) {
      left.push(pin);
      continue;
    }
    used.add(p.id);
    // A point the shape fixed at the origin needs no dimensions to get there.
    if (pin.from === REF_ORIGIN && sketch.constraints.some((k) => k.type === "fix" && k.p === p.id)) continue;
    // Relative to a point the same shape made (a line's first click): that point, found where it was placed.
    const at = pin.from;
    const from = typeof at === "string" ? at : sketch.points.find((q) => q.id !== p.id && Math.hypot(q.x - at[0], q.y - at[1]) < tol)?.id;
    const r = from ? pinConstraints(sketch, p.id, { ...pin, from }) : pinConstraints(sketch, p.id, { ...pin, from: REF_ORIGIN, coord: absolute(pin) });
    sketch = r.sketch;
    construction.push(...r.construction);
  }
  return { sketch, construction, left };
}

/** What the point's X and Y from the origin are held by now: the typed text to show in Edit point. */
export function pointCoordTexts(s: Sketch, p: string, fmt: (v: number) => string): { x: string; y: string } {
  const pt = s.points.find((q) => q.id === p);
  const held = (type: "h_distance" | "v_distance") => {
    const c = s.constraints.find((k) => k.type === type && ((k.a === REF_ORIGIN && k.b === p) || (k.b === REF_ORIGIN && k.a === p)));
    if (!c || (c.type !== "h_distance" && c.type !== "v_distance")) return null;
    const e = (c as { expr?: string }).expr;
    const sign = c.a === REF_ORIGIN ? 1 : -1;
    // The expression is the size; the stored value keeps the side (applyExpressions).
    if (e) return sign * c.d < 0 && !e.trim().startsWith("-") ? `-(${e})` : e;
    return fmt(sign * c.d);
  };
  return { x: held("h_distance") ?? fmt(pt?.x ?? 0), y: held("v_distance") ?? fmt(pt?.y ?? 0) };
}

/**
 * The sketch with point `p` held at (x, y) from the origin: its old X and Y
 * dimensions (or alignments, or a Fix) to the origin give way to new ones
 * keeping the expressions, and the point moves there for the solver.
 */
export function setPointCoords(s: Sketch, p: string, x: Num, y: Num): Sketch {
  const toOrigin = (k: SConstraint) =>
    (k.type === "h_distance" || k.type === "v_distance") && ((k.a === REF_ORIGIN && k.b === p) || (k.b === REF_ORIGIN && k.a === p));
  const kept = s.constraints.filter((k) => !toOrigin(k) && !(k.type === "fix" && k.p === p));
  const moved: Sketch = { ...s, points: s.points.map((q) => (q.id === p ? { ...q, x: x.value, y: y.value } : q)), constraints: kept };
  return pinConstraints(moved, p, { at: [x.value, y.value], coord: { rel: false, polar: false, x, y }, from: REF_ORIGIN }).sketch;
}
