/**
 * The drawing readout's model (UX-E, plan 4.7 M4 task 15): which values a
 * shape being drawn shows, which of them can be typed, and the shape a set
 * of typed values makes. Pure, so the session, the agents' command arguments
 * and the tests share one definition.
 */
import { angleOf, drawCircle, drawLine, drawRect, lineEnd, rectCorner, spot, sweepOf, type Click, type Pt } from "./draw";
import { REF_X } from "./refs";
import type { SConstraint, Sketch } from "./sketchModel";
import type { Tool } from "./tools";

export type HudKey = "length" | "angle" | "width" | "height" | "diameter" | "radius" | "sweep" | "minor" | "x" | "y";

export interface HudField {
  key: HudKey;
  /** "Width", "Length": the field's name, also its accessible name. */
  label: string;
  /** The short form in the readout: "W", "L", "⌀". */
  short: string;
  unit: "mm" | "in" | "°";
  /** What the shape measures now. */
  value: number;
}

const FIELD: Record<HudKey, Omit<HudField, "value">> = {
  length: { key: "length", label: "Length", short: "L", unit: "mm" },
  angle: { key: "angle", label: "Angle", short: "∠", unit: "°" },
  width: { key: "width", label: "Width", short: "W", unit: "mm" },
  height: { key: "height", label: "Height", short: "H", unit: "mm" },
  // The label names the measure and its sign, so a radius is never typed where a diameter goes (usability run).
  diameter: { key: "diameter", label: "Diameter ⌀", short: "⌀", unit: "mm" },
  radius: { key: "radius", label: "Radius R", short: "R", unit: "mm" },
  sweep: { key: "sweep", label: "Sweep", short: "∠", unit: "°" },
  minor: { key: "minor", label: "Minor radius", short: "r", unit: "mm" },
  // Where the next point goes (R5F-11): absolute from the origin, or `@dx, dy`, `r<θ` typed in X.
  x: { key: "x", label: "X", short: "X", unit: "mm" },
  y: { key: "y", label: "Y", short: "Y", unit: "mm" },
};

const field = (key: HudKey, value: number): HudField => ({ ...FIELD[key], value });

/**
 * Which point a typed X, Y places: "Corner", "Centre", "Start"… A typed rectangle used to land on a corner
 * nobody had said, and a typed centre went into a corner (usability run). Empty when nothing more is known.
 */
export function pointRole(tool: Tool | string, clicks = 0): string {
  if (tool === "point") return "Point";
  if (tool === "line" || tool === "line-tangent") return clicks ? "End" : "Start";
  if (tool === "rect-center") return clicks ? "Corner" : "Centre";
  if (/^rect/.test(tool)) return "Corner";
  if (/^(circle|arc|polygon|slot-arc)$/.test(tool) || tool === "slot" || tool === "slot-center") return clicks ? "" : "Centre";
  if (tool === "slot-overall") return clicks ? "" : "End";
  return "";
}

/** The X and Y fields of a point about to be placed, reading `p`, named for the point they place. */
export const xyFields = (p: Pt, role = ""): HudField[] => [
  { ...field("x", p[0]), ...(role ? { label: `${role} X` } : {}) },
  { ...field("y", p[1]), ...(role ? { label: `${role} Y` } : {}) },
];

/** The values a typed shape takes, in the order Tab visits them. */
export const TYPED: Partial<Record<Tool, readonly HudKey[]>> = {
  line: ["length", "angle"],
  rect: ["width", "height"],
  circle: ["diameter"],
};

/** An arc takes its radius typed once its centre is placed: Enter then places the start at that radius. */
const ARC_RADIUS: readonly HudKey[] = ["radius"];
/** And its sweep (degrees, counter-clockwise) once the start is placed, or an end point typed as x, y in that box. */
const ARC_SWEEP: readonly HudKey[] = ["sweep"];

/** Tools whose next click can be typed as a coordinate instead (R5F-11): the point, and the first click of a shape. */
const PLACES: ReadonlySet<Tool> = new Set<Tool>(["point", "line", "rect", "circle", "arc"]);
const XY: readonly HudKey[] = ["x", "y"];

/** Does the next click of `t` place a point that X and Y can be typed for? */
export const placesPoint = (t: Tool, clicks = 0): boolean => PLACES.has(t) && (t === "point" || clicks === 0);

/**
 * Before the first click a shape with sizes takes them first, as before typed
 * coordinates (R, 80, Tab, 50, Enter), then X and Y for where it starts.
 */
const SIZE_THEN_XY: Partial<Record<Tool, readonly HudKey[]>> = Object.fromEntries(
  Object.entries(TYPED).map(([t, keys]) => [t, [...keys!, ...XY]]),
);

/** Does `t` take its sizes typed before its first click (and start where X, Y say)? */
export const sizedBeforeClick = (t: Tool, clicks = 0): boolean => clicks === 0 && !!TYPED[t];

export const typedKeys = (t: Tool, clicks = 0): readonly HudKey[] =>
  sizedBeforeClick(t, clicks) ? SIZE_THEN_XY[t]! : placesPoint(t, clicks) ? XY : t === "arc" ? (clicks === 1 ? ARC_RADIUS : clicks === 2 ? ARC_SWEEP : []) : TYPED[t] ?? [];

const at = (c: Click): Pt => [c.x, c.y];

/**
 * What the readout shows for the shape in progress. `clicks` are the tool's
 * clicks so far; before the first one a typed shape starts at `start`.
 */
export function readout(tool: Tool, clicks: readonly Click[], pointer: Pt | null, start?: Click | null): HudField[] {
  // Typed coordinates need no pointer: the fields start at the pointer when there is one, else the origin.
  const xy = placesPoint(tool, clicks.length) ? xyFields([pointer?.[0] ?? 0, pointer?.[1] ?? 0], pointRole(tool, clicks.length)) : [];
  if (xy.length && !sizedBeforeClick(tool, clicks.length)) return xy;
  return [...sizes(tool, clicks, pointer, start), ...xy];
}

function sizes(tool: Tool, clicks: readonly Click[], pointer: Pt | null, start?: Click | null): HudField[] {
  const first = clicks[0] ?? start ?? null;
  if (!first || !pointer) return [];
  switch (tool) {
    case "line": {
      const from = at(clicks.at(-1) ?? first);
      return [field("length", Math.hypot(pointer[0] - from[0], pointer[1] - from[1])), field("angle", angleOf(from, pointer))];
    }
    case "rect":
      return [field("width", Math.abs(pointer[0] - first.x)), field("height", Math.abs(pointer[1] - first.y))];
    case "circle":
      return [field("diameter", 2 * Math.hypot(pointer[0] - first.x, pointer[1] - first.y))];
    case "arc": {
      if (!clicks.length) return [];
      const c = at(clicks[0]);
      if (clicks.length === 1) return [field("radius", Math.hypot(pointer[0] - c[0], pointer[1] - c[1]))];
      const s = at(clicks[1]);
      return [field("radius", Math.hypot(s[0] - c[0], s[1] - c[1])), field("sweep", sweepOf(c, s, pointer))];
    }
    default:
      return [];
  }
}

export type TypedValues = Partial<Record<HudKey, number>>;

/** An angle in (-180, 180], as the solver measures from one line to another. */
const normalAngle = (deg: number) => {
  const d = ((deg % 360) + 360) % 360;
  return d > 180 ? d - 360 : d;
};

export type TypedShape =
  | { ok: true; sketch: Sketch; label: string; /** Where a line chain goes on. */ chain?: { start: Click; end: Click } }
  | { ok: false; error: string; key: HudKey };

/** Smallest size a typed value may have, in mm. */
const TINY = 1e-6;

/**
 * The shape `values` make, with each typed value locked as a driving
 * dimension. Values left empty follow the pointer, as when clicking.
 */
export function typedShape(tool: Tool, s: Sketch, clicks: readonly Click[], pointer: Pt | null, start: Click, values: TypedValues): TypedShape {
  const first = clicks[0] ?? start;
  const p: Pt = pointer ?? at(first);
  switch (tool) {
    case "rect": {
      const w = Math.abs(values.width ?? p[0] - first.x);
      const h = Math.abs(values.height ?? p[1] - first.y);
      if (!(w > TINY)) return { ok: false, key: "width", error: "Enter a width other than zero." };
      if (!(h > TINY)) return { ok: false, key: "height", error: "Enter a height other than zero." };
      const far = rectCorner(at(first), p, w, h, { width: values.width, height: values.height, fromTyped: !!first.typed });
      return { ok: true, label: "Rectangle", sketch: drawRect(s, first, spot(far[0], far[1]), { width: values.width == null ? undefined : w, height: values.height == null ? undefined : h }) };
    }
    case "line": {
      const from = clicks.at(-1) ?? first;
      const L = values.length ?? Math.hypot(p[0] - from.x, p[1] - from.y);
      if (!(L > TINY)) return { ok: false, key: "length", error: "Enter a length greater than zero." };
      const A = values.angle ?? angleOf(at(from), p);
      const end = lineEnd(at(from), L, A);
      // A typed angle is kept exactly: level or upright as that constraint, any other as an
      // angle dimension to the X axis, which is reference geometry (refs.ts).
      const ortho = Math.abs(((A % 90) + 90) % 90) < 1e-9;
      const infer = values.angle == null || ortho;
      const r = drawLine(s, from, spot(end[0], end[1]), { length: values.length, infer });
      if (values.angle != null && !ortho) r.sketch = { ...r.sketch, constraints: [...r.sketch.constraints, { type: "angle", a: REF_X, b: r.line, deg: normalAngle(A) }] };
      // The chain's first point: made by this line when it is the chain's first.
      const chainStart = clicks[0] ?? first;
      return { ok: true, label: "Line", sketch: r.sketch, chain: { start: { ...chainStart, id: chainStart.id ?? r.start }, end: { id: r.end, x: end[0], y: end[1] } } };
    }
    case "circle": {
      const d = values.diameter ?? 2 * Math.hypot(p[0] - first.x, p[1] - first.y);
      if (!(d > TINY)) return { ok: false, key: "diameter", error: "Enter a diameter greater than zero." };
      return { ok: true, label: "Circle", sketch: drawCircle(s, first, d / 2, { diameter: values.diameter != null }) };
    }
    default:
      return { ok: false, key: "length", error: "This tool takes no typed values." };
  }
}

/**
 * Faint dimension lines for the shape in progress (UX-E): the dimensions
 * typing would create, on a throwaway sketch of the shape as drawn now.
 */
export function tempDimensions(tool: Tool, clicks: readonly Click[], pointer: Pt | null): { sketch: Sketch; constraints: SConstraint[] } | null {
  if (!pointer || !clicks.length) return null;
  const empty: Sketch = { points: [], entities: [], constraints: [] };
  const free = (c: Click): Click => spot(c.x, c.y);
  const c0 = free(clicks[0]);
  switch (tool) {
    case "rect": {
      if (Math.abs(pointer[0] - c0.x) < TINY || Math.abs(pointer[1] - c0.y) < TINY) return null;
      const sk = drawRect(empty, c0, spot(pointer[0], pointer[1]));
      const lines = sk.entities.map((e) => e.id);
      return { sketch: sk, constraints: [{ type: "length", line: lines[0], d: 0 }, { type: "length", line: lines[1], d: 0 }] };
    }
    case "line": {
      const from = free(clicks.at(-1)!);
      if (Math.hypot(pointer[0] - from.x, pointer[1] - from.y) < TINY) return null;
      const r = drawLine(empty, from, spot(pointer[0], pointer[1]), { infer: false });
      return { sketch: r.sketch, constraints: [{ type: "length", line: r.line, d: 0 }] };
    }
    case "circle": {
      const r = Math.hypot(pointer[0] - c0.x, pointer[1] - c0.y);
      if (r < TINY) return null;
      const sk = drawCircle(empty, c0, r);
      return { sketch: sk, constraints: [{ type: "diameter", circle: sk.entities[0].id, d: 0 }] };
    }
    default:
      return null;
  }
}

/**
 * Where the pointer would be for the shape the typed values make, so the
 * rubber band, the readout and the faint dimensions show the typed size.
 */
export function typedPointer(tool: Tool, clicks: readonly Click[], pointer: Pt | null, start: Click, values: TypedValues): Pt | null {
  const first = clicks[0] ?? start;
  const p: Pt = pointer ?? [first.x, first.y];
  switch (tool) {
    case "rect": {
      const w = Math.abs(values.width ?? p[0] - first.x);
      const h = Math.abs(values.height ?? p[1] - first.y);
      return rectCorner(at(first), p, w, h, { width: values.width, height: values.height, fromTyped: !!first.typed });
    }
    case "line": {
      const from = clicks.at(-1) ?? first;
      const L = values.length ?? Math.hypot(p[0] - from.x, p[1] - from.y);
      return lineEnd(at(from), L, values.angle ?? angleOf(at(from), p));
    }
    case "circle":
    case "arc": {
      // An arc's typed radius applies only while its start is being placed.
      if (tool === "arc" && (clicks.length !== 1 || values.radius == null)) return pointer;
      const dx = p[0] - first.x, dy = p[1] - first.y;
      const n = Math.hypot(dx, dy);
      const r = tool === "arc" ? values.radius! : (values.diameter ?? 2 * n) / 2;
      return n > TINY ? [first.x + (dx / n) * r, first.y + (dy / n) * r] : [first.x + r, first.y];
    }
    default:
      return pointer;
  }
}
