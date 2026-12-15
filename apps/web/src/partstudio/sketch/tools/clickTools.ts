/**
 * The advanced drawing tools as click-by-click specs (pure): how many clicks
 * each takes, its status hint at each step, its live readout (UX-E), the
 * values that can be typed at each step, its rubber band, and the shape it
 * makes. The session hook (useSketchTools) runs them like Line and Rectangle.
 */
import { lineEnd, spot, type Click } from "../draw";
import type { HudField, HudKey, TypedValues } from "../readout";
import { entityPolyline } from "../scene";
import { emptySketch, pointMap, type Sketch } from "../sketchModel";
import { add, at, cross, degOf, dist, dot, mul, perp, sub, unit, type P } from "./build";
import type { AdvancedTool } from "./defs";
import { hiddenIds } from "./meta";
import { ellipsePoint } from "../spline";
import { ellipse, ellipseArcSpan, ellipseGeometry, ellipsePreview, ellipticalArc, spline, splinePreview, type SplineMode } from "./freeform";
import {
  arc3, arc3Geometry, arcSlot, arcSlotPath, centerRect, continuation, overallSlot, polygon, rect3, rect3Corners, slot, slotWidthAt, tangentArc, tangentArcGeometry,
  tangentCurvesAt, type Shape,
} from "./shapes";
import { arc3Slot, arc3SlotGeometry, centerSlot, circle2, circle3, edgeCenterRect, midLine, polygonByEdge, polygonEdgeCorners, roundedRect } from "./shapes2";
import { circleThrough } from "./build";
import { conic } from "./conic";

export interface ToolOptions {
  /** Polygon sides. */
  sides: number;
  /** Polygon: the click is the middle of a side, not a corner. */
  circumscribed: boolean;
  /** Spline: through the clicked points, or with them as its control polygon. */
  splineMode: SplineMode;
  /** Rounded rectangle: the corner radius (mm), a dimension. */
  cornerRadius: number;
  /** Conic: its fullness, 0 < rho < 1 (0.5 a parabola). */
  rho: number;
  /** Point divide: how many pieces. */
  divideCount: number;
}

export const DEFAULT_OPTIONS: ToolOptions = { sides: 6, circumscribed: false, splineMode: "through", cornerRadius: 3, rho: 0.5, divideCount: 4 };

export type ClickTool =
  | "rect-center" | "rect-3pt" | "arc-3pt" | "arc-tangent" | "slot" | "slot-overall" | "slot-arc" | "polygon" | "ellipse" | "arc-ellipse" | "spline"
  | "circle-2pt" | "circle-3pt" | "rect-rounded" | "rect-edge" | "slot-center" | "slot-arc3" | "polygon-edge" | "conic" | "line-mid";

export const isClickTool = (t: string): t is ClickTool => t in SPECS;

/** A field of the readout: what it shows, under which name. */
const F = (key: HudKey, label: string, short: string, unit: "mm" | "°", value: number): HudField => ({ key, label, short, unit, value });

export interface ClickToolSpec {
  /** Clicks that complete the shape. */
  steps: number;
  /** The status line after `n` clicks. */
  hint(n: number, o: ToolOptions): string;
  /** What the readout shows after `n` clicks with the pointer at `p`. */
  readout(c: readonly Click[], p: P, o: ToolOptions, s: Sketch): HudField[];
  /** The fields that can be typed after `n` clicks, in Tab order. */
  typed(n: number): readonly HudKey[];
  /**
   * Values typed after the clicks so far: where the next click goes (and
   * the values to lock as dimensions when the shape is made), or the error.
   */
  next(c: readonly Click[], p: P, v: TypedValues, o: ToolOptions): { at: P } | { error: string; key: HudKey };
  /** The shape all the clicks make (the last at `p`), with what was typed locked. */
  make(s: Sketch, c: readonly Click[], p: P | Click, locked: TypedValues, o: ToolOptions): Shape;
  /** The rubber band before the shape has all its clicks but the last. */
  partial?(c: readonly Click[], p: P, o: ToolOptions, s: Sketch): P[][];
  /** Checks the first click; an error is shown as a hint and the click ignored. */
  first?(s: Sketch, c: Click): string | null;
  /**
   * Any number of clicks (`steps` is Infinity): Enter, a second click on
   * the last point, or a click on the first point (`close`) finishes.
   */
  open?: boolean;
  /** The closed shape the clicks make when the last one lands on the first. */
  close?(s: Sketch, c: readonly Click[], o: ToolOptions): Shape;
  /** Fewest clicks that make the shape (open tools). */
  least?: number;
}

const pick = (p: P | Click): P => (Array.isArray(p) ? p : at(p));
const ang = (a: P, b: P) => {
  const d = degOf(sub(b, a));
  return d < 0 ? d + 360 : d;
};

/** Lines a typed length and angle give, from `from` towards the pointer. */
function lengthAngle(from: P, p: P, v: TypedValues): P {
  return lineEnd(from, v.length ?? dist(from, p), v.angle ?? ang(from, p));
}

const SPECS: Record<ClickTool, ClickToolSpec> = {
  "rect-center": {
    steps: 2,
    hint: (n) => (n === 0 ? "Centre rectangle: click the centre" : "Click a corner, or type the width · Tab height"),
    readout: (c, p) => (c.length ? [F("width", "Width", "W", "mm", 2 * Math.abs(p[0] - c[0].x)), F("height", "Height", "H", "mm", 2 * Math.abs(p[1] - c[0].y))] : []),
    typed: (n) => (n === 1 ? ["width", "height"] : []),
    next: (c, p, v) => {
      const o = at(c[0]);
      const w = v.width ?? 2 * Math.abs(p[0] - o[0]), h = v.height ?? 2 * Math.abs(p[1] - o[1]);
      if (!(w > 1e-6)) return { error: "Enter a width greater than zero.", key: "width" };
      if (!(h > 1e-6)) return { error: "Enter a height greater than zero.", key: "height" };
      return { at: [o[0] + (p[0] < o[0] ? -w : w) / 2, o[1] + (p[1] < o[1] ? -h : h) / 2] };
    },
    make: (s, c, p, l) => centerRect(s, c[0], Array.isArray(p) ? spot(p[0], p[1]) : p, { width: l.width, height: l.height }),
  },
  "rect-3pt": {
    steps: 3,
    hint: (n) => (n === 0 ? "3-point rectangle: click the first corner" : n === 1 ? "Click the end of the first edge, or type its length · Tab angle" : "Click to set the width, or type it"),
    readout: (c, p) => {
      if (c.length === 1) return [F("length", "Length", "L", "mm", dist(at(c[0]), p)), F("angle", "Angle", "∠", "°", ang(at(c[0]), p))];
      if (c.length === 2) {
        const g = rect3Corners(at(c[0]), at(c[1]), p);
        return [F("width", "Width", "W", "mm", g?.width ?? 0)];
      }
      return [];
    },
    typed: (n) => (n === 1 ? ["length", "angle"] : n === 2 ? ["width"] : []),
    next: (c, p, v) => {
      if (c.length === 1) {
        if (v.length != null && !(v.length > 1e-6)) return { error: "Enter a length greater than zero.", key: "length" };
        return { at: lengthAngle(at(c[0]), p, v) };
      }
      const w = v.width;
      if (w == null || !(w > 1e-6)) return { error: "Enter a width greater than zero.", key: "width" };
      const g = rect3Corners(at(c[0]), at(c[1]), p, w);
      return g ? { at: g.corners[2] } : { error: "Move to one side of the first edge.", key: "width" };
    },
    make: (s, c, p, l) => rect3(s, c[0], c[1], pick(p), { length: l.length, width: l.width }),
    partial: (c, p) => (c.length === 1 ? [[at(c[0]), p]] : []),
  },
  "arc-3pt": {
    steps: 3,
    hint: (n) => (n === 0 ? "3-point arc: click the start point" : n === 1 ? "Click the end point, or type the chord length · Tab angle" : "Click a point on the arc (its side sets the direction), or type the radius"),
    readout: (c, p) => {
      if (c.length === 1) return [F("length", "Chord", "L", "mm", dist(at(c[0]), p)), F("angle", "Angle", "∠", "°", ang(at(c[0]), p))];
      if (c.length === 2) {
        const g = arc3Geometry(at(c[0]), at(c[1]), p);
        return g ? [F("radius", "Radius", "R", "mm", g.r)] : [];
      }
      return [];
    },
    typed: (n) => (n === 1 ? ["length", "angle"] : n === 2 ? ["radius"] : []),
    next: (c, p, v) => {
      if (c.length === 1) return { at: lengthAngle(at(c[0]), p, v) };
      const r = v.radius;
      if (r == null || !(r > 1e-6)) return { error: "Enter a radius greater than zero.", key: "radius" };
      const g = arc3Geometry(at(c[0]), at(c[1]), p, r);
      if (!g) return { error: `Use a radius of at least ${(dist(at(c[0]), at(c[1])) / 2).toFixed(2)} mm to reach both ends.`, key: "radius" };
      // A point on the arc, on the pointer's side: the middle of the arc.
      const mid = mul(add(at(c[0]), at(c[1])), 0.5);
      // A half circle has its centre on the chord: the pointer's side of the chord picks the bulge (2db-02).
      const u = unit(sub(at(c[1]), at(c[0])));
      const left = cross(u, sub(p, at(c[0]))) >= 0;
      const n = dist(g.center, mid) > 1e-9 ? unit(sub(mid, g.center)) : mul(perp(u), left ? 1 : -1);
      return { at: add(g.center, mul(n, r)) };
    },
    make: (s, c, p, l) => arc3(s, c[0], c[1], pick(p), { radius: l.radius }),
    partial: (c, p) => (c.length === 1 ? [[at(c[0]), p]] : []),
  },
  "arc-tangent": {
    steps: 2,
    hint: (n) => (n === 0 ? "Tangent arc: click the end of a line or arc" : "Click the end point (the side sets the direction), or type the radius · Tab sweep"),
    readout: (c, p, _o, s) => {
      const g = tangentGeo(s, c[0], p);
      return g ? [F("radius", "Radius", "R", "mm", g.r), F("sweep", "Sweep", "∠", "°", g.sweep)] : [];
    },
    typed: (n) => (n === 1 ? ["radius", "sweep"] : []),
    next: (_c, p, v) => {
      if (v.radius != null && !(v.radius > 1e-6)) return { error: "Enter a radius greater than zero.", key: "radius" };
      if (v.sweep != null && !(v.sweep > 1e-6 && v.sweep < 360)) return { error: "Enter a sweep between 0° and 360°.", key: "sweep" };
      return { at: p };
    },
    make: (s, c, p, l) => tangentArc(s, c[0].id!, p, { radius: l.radius, sweep: l.sweep }),
    first: (s, c) => (c.id && tangentCurvesAt(s, c.id).length ? null : "Start a tangent arc at the free end of a line or arc."),
  },
  slot: slotSpec("Slot", "centre", (s, c, _p, w, l) => slot(s, c[0], c[1], w, { length: l.length, lockWidth: l.width != null })),
  "slot-overall": slotSpec("Overall slot", "end", (s, c, _p, w, l) => overallSlot(s, c[0], c[1], w, { length: l.length, lockWidth: l.width != null })),
  "slot-arc": {
    steps: 4,
    hint: (n) =>
      n === 0 ? "Arc slot: click the centre of the arc" : n === 1 ? "Click the start of the slot, or type the radius" : n === 2 ? "Click the end (round the centre), or type the sweep" : "Click to set the width, or type it",
    readout: (c, p) => {
      if (c.length === 1) return [F("radius", "Radius", "R", "mm", dist(at(c[0]), p))];
      if (c.length === 2) {
        const path = arcSlotPath(at(c[0]), at(c[1]), p);
        return path ? [F("sweep", "Sweep", "∠", "°", Math.abs(path.a1 - path.a0))] : [];
      }
      if (c.length === 3) return [F("width", "Width", "W", "mm", 2 * Math.abs(dist(at(c[0]), p) - dist(at(c[0]), at(c[1]))))];
      return [];
    },
    typed: (n) => (n === 1 ? ["radius"] : n === 2 ? ["sweep"] : n === 3 ? ["width"] : []),
    next: (c, p, v) => {
      const o = at(c[0]);
      if (c.length === 1) {
        const r = v.radius;
        if (r == null || !(r > 1e-6)) return { error: "Enter a radius greater than zero.", key: "radius" };
        return { at: add(o, mul(dist(o, p) > 1e-9 ? unit(sub(p, o)) : [1, 0], r)) };
      }
      if (c.length === 2) {
        const sw = v.sweep;
        if (sw == null || !(Math.abs(sw) > 1e-3 && Math.abs(sw) < 360)) return { error: "Enter a sweep between 0° and 360°.", key: "sweep" };
        const a0 = ang(o, at(c[1]));
        // The pointer's side of the start sets the direction.
        const side = Math.sign(cross2(sub(at(c[1]), o), sub(p, o))) || 1;
        const a = ((a0 + side * Math.abs(sw)) * Math.PI) / 180;
        const r = dist(o, at(c[1]));
        return { at: [o[0] + r * Math.cos(a), o[1] + r * Math.sin(a)] };
      }
      const w = v.width;
      if (w == null || !(w > 1e-6)) return { error: "Enter a width greater than zero.", key: "width" };
      return { at: add(o, mul(unit(sub(p, o)), dist(o, at(c[1])) + w / 2)) };
    },
    make: (s, c, p, l) => {
      const o = at(c[0]);
      const w = l.width ?? 2 * Math.abs(dist(o, pick(p)) - dist(o, at(c[1])));
      return arcSlot(s, c[0], c[1], at(c[2]), w, { radius: l.radius, sweep: l.sweep != null ? signedSweep(o, at(c[1]), at(c[2]), l.sweep) : undefined, lockWidth: l.width != null });
    },
    partial: (c, p) => {
      if (c.length === 1) return [[at(c[0]), p]];
      if (c.length === 2) {
        const o = at(c[0]);
        const path = arcSlotPath(o, at(c[1]), p);
        if (!path) return [[o, at(c[1])]];
        const pts: P[] = [];
        for (let k = 0; k <= 48; k++) {
          const a = ((path.a0 + ((path.a1 - path.a0) * k) / 48) * Math.PI) / 180;
          pts.push([o[0] + path.r * Math.cos(a), o[1] + path.r * Math.sin(a)]);
        }
        return [[o, at(c[1])], pts, [o, pts[pts.length - 1]]];
      }
      return [];
    },
  },
  ellipse: {
    steps: 3,
    hint: (n) => (n === 0 ? "Ellipse: click the centre" : n === 1 ? "Click the end of the major axis, or type the major radius · Tab angle" : "Click to set the width, or type the minor radius"),
    readout: (c, p) => {
      if (c.length === 1) return [F("radius", "Major radius", "R", "mm", dist(at(c[0]), p)), F("angle", "Angle", "∠", "°", ang(at(c[0]), p))];
      if (c.length === 2) return [F("minor", "Minor radius", "r", "mm", minorOf(at(c[0]), at(c[1]), p))];
      return [];
    },
    typed: (n) => (n === 1 ? ["radius", "angle"] : n === 2 ? ["minor"] : []),
    next: (c, p, v) => {
      if (c.length === 1) {
        if (v.radius != null && !(v.radius > 1e-6)) return { error: "Enter a radius greater than zero.", key: "radius" };
        return { at: lineEnd(at(c[0]), v.radius ?? dist(at(c[0]), p), v.angle ?? ang(at(c[0]), p)) };
      }
      const r = v.minor;
      if (r == null || !(r > 1e-6)) return { error: "Enter a minor radius greater than zero.", key: "minor" };
      const u = unit(sub(at(c[1]), at(c[0])));
      const side = cross2(u, sub(p, at(c[0]))) < 0 ? -1 : 1;
      return { at: add(at(c[0]), mul(perp(u), side * r)) };
    },
    make: (s, c, p, l) => ellipse(s, c[0], c[1], pick(p), { major: l.radius, minor: l.minor }),
    partial: (c, p) => (c.length === 1 ? [[at(c[0]), p]] : []),
  },
  "arc-ellipse": {
    steps: 4,
    hint: (n) =>
      n === 0 ? "Elliptical arc: click the centre"
      : n === 1 ? "Click the end of the major axis, or type the major radius · Tab angle"
      : n === 2 ? "Click the start of the arc (its distance from the axis sets the width), or type the minor radius"
      : "Click the end, counter-clockwise from the start, or type the sweep",
    readout: (c, p) => {
      if (c.length === 1) return [F("radius", "Major radius", "R", "mm", dist(at(c[0]), p)), F("angle", "Angle", "∠", "°", ang(at(c[0]), p))];
      if (c.length === 2) return [F("minor", "Minor radius", "r", "mm", minorOf(at(c[0]), at(c[1]), p))];
      if (c.length === 3) {
        const g = ellipseGeometry(at(c[0]), at(c[1]), at(c[2]));
        const span = g && ellipseArcSpan(g, at(c[2]), p);
        return span ? [F("sweep", "Sweep", "∠", "°", ((span[1] - span[0]) * 180) / Math.PI)] : [];
      }
      return [];
    },
    typed: (n) => (n === 1 ? ["radius", "angle"] : n === 2 ? ["minor"] : n === 3 ? ["sweep"] : []),
    next: (c, p, v) => {
      const o = at(c[0]);
      if (c.length === 1) {
        if (v.radius != null && !(v.radius > 1e-6)) return { error: "Enter a radius greater than zero.", key: "radius" };
        return { at: lineEnd(o, v.radius ?? dist(o, p), v.angle ?? ang(o, p)) };
      }
      if (c.length === 2) {
        const r = v.minor;
        if (r == null || !(r > 1e-6)) return { error: "Enter a minor radius greater than zero.", key: "minor" };
        // The start goes on that ellipse, at the pointer's angle round it.
        const g = ellipseGeometry(o, at(c[1]), null, { minor: r });
        if (!g) return { error: "Set the major axis first.", key: "minor" };
        return { at: pointOnEllipse(g, p) };
      }
      const sw = v.sweep;
      if (sw == null || !(sw > 1e-3 && sw < 360)) return { error: "Enter a sweep between 0° and 360°.", key: "sweep" };
      const g = ellipseGeometry(o, at(c[1]), at(c[2]));
      const span = g && ellipseArcSpan(g, at(c[2]), p, sw);
      return g && span ? { at: ellipsePoint(g.c, g.a, g.k, span[1]) } : { error: "Set the start of the arc first.", key: "sweep" };
    },
    make: (s, c, p, l) => ellipticalArc(s, c[0], c[1], c[2], pick(p), { major: l.radius, minor: l.minor, sweep: l.sweep }),
    partial: (c, p) => {
      if (c.length === 1) return [[at(c[0]), p]];
      if (c.length === 2) {
        const g = ellipseGeometry(at(c[0]), at(c[1]), p);
        return g ? [ellipsePreview(g), [sub(at(c[0]), g.a), add(at(c[0]), g.a)]] : [[at(c[0]), at(c[1])]];
      }
      return [];
    },
  },
  spline: {
    steps: Infinity,
    open: true,
    least: 2,
    hint: (n, o) =>
      n === 0 ? `Spline (${o.splineMode === "through" ? "through points" : "control points"}): click the first point`
      : n === 1 ? "Click the next point, or type the length · Tab angle"
      : "Click the next point · Enter or a second click on the last point finishes · click the first point to close",
    readout: (c, p) => (c.length ? [F("length", "Length", "L", "mm", dist(at(c[c.length - 1]), p)), F("angle", "Angle", "∠", "°", ang(at(c[c.length - 1]), p))] : []),
    typed: (n) => (n >= 1 ? ["length", "angle"] : []),
    next: (c, p, v) => {
      if (v.length != null && !(v.length > 1e-6)) return { error: "Enter a length greater than zero.", key: "length" };
      return { at: lengthAngle(at(c[c.length - 1]), p, v) };
    },
    make: (s, c, p, _l, o) => spline(s, [...c, p], { mode: o.splineMode }),
    close: (s, c, o) => spline(s, c, { mode: o.splineMode, closed: true }),
    partial: (c, p, o) => splinePreview([...c.map(at), p], o.splineMode),
  },
  polygon: {
    steps: 2,
    hint: (n, o) => (n === 0 ? `Polygon (${o.sides} sides): click the centre` : o.circumscribed ? "Click the middle of a side, or type the radius" : "Click a corner, or type the radius"),
    readout: (c, p, o) => (c.length ? [F("radius", o.circumscribed ? "Inner radius" : "Radius", "R", "mm", dist(at(c[0]), p)), F("angle", "Angle", "∠", "°", ang(at(c[0]), p))] : []),
    typed: (n) => (n === 1 ? ["radius", "angle"] : []),
    next: (c, p, v) => {
      if (v.radius != null && !(v.radius > 1e-6)) return { error: "Enter a radius greater than zero.", key: "radius" };
      return { at: lengthAngle(at(c[0]), p, { length: v.radius, angle: v.angle }) };
    },
    make: (s, c, p, l, o) => polygon(s, c[0], p, o.sides, { circumscribed: o.circumscribed, radius: l.radius }),
  },
  // ---- feat/sketch-depth
  "circle-2pt": {
    steps: 2,
    hint: (n) => (n === 0 ? "2-point circle: click one end of the diameter" : "Click the other end, or type the diameter · Tab angle"),
    readout: (c, p) => (c.length ? [F("diameter", "Diameter", "⌀", "mm", dist(at(c[0]), p)), F("angle", "Angle", "∠", "°", ang(at(c[0]), p))] : []),
    typed: (n) => (n === 1 ? ["diameter", "angle"] : []),
    next: (c, p, v) => {
      if (v.diameter != null && !(v.diameter > 1e-6)) return { error: "Enter a diameter greater than zero.", key: "diameter" };
      return { at: lineEnd(at(c[0]), v.diameter ?? dist(at(c[0]), p), v.angle ?? ang(at(c[0]), p)) };
    },
    make: (s, c, p, l) => circle2(s, c[0], p, { diameter: l.diameter }),
  },
  "circle-3pt": {
    steps: 3,
    hint: (n) => (n === 0 ? "3-point circle: click the first point on it" : n === 1 ? "Click the second point, or type its distance · Tab angle" : "Click the third point, or type its distance from the second · Tab angle"),
    readout: (c, p) => {
      const last = at(c[c.length - 1]);
      const pos = [F("length", "Distance", "L", "mm", dist(last, p)), F("angle", "Angle", "∠", "°", ang(last, p))];
      if (c.length !== 2) return pos;
      const g = circleThrough(at(c[0]), at(c[1]), p);
      return g ? [...pos, F("diameter", "Diameter", "⌀", "mm", 2 * g.r)] : pos;
    },
    typed: (n) => (n >= 1 ? ["length", "angle"] : []),
    next: (c, p, v) => {
      if (v.length != null && !(v.length > 1e-6)) return { error: "Enter a distance greater than zero.", key: "length" };
      return { at: lengthAngle(at(c[c.length - 1]), p, v) };
    },
    make: (s, c, p) => circle3(s, c[0], c[1], p),
    partial: (c, p) => (c.length === 1 ? [[at(c[0]), p]] : []),
  },
  "rect-rounded": {
    steps: 2,
    hint: (n, o) => (n === 0 ? `Rounded rectangle (R${o.cornerRadius}): click the first corner` : "Click the opposite corner, or type the width · Tab height"),
    readout: (c, p) => (c.length ? [F("width", "Width", "W", "mm", Math.abs(p[0] - c[0].x)), F("height", "Height", "H", "mm", Math.abs(p[1] - c[0].y))] : []),
    typed: (n) => (n === 1 ? ["width", "height"] : []),
    next: (c, p, v) => {
      const o = at(c[0]);
      const w = v.width ?? Math.abs(p[0] - o[0]), h = v.height ?? Math.abs(p[1] - o[1]);
      if (!(w > 1e-6)) return { error: "Enter a width greater than zero.", key: "width" };
      if (!(h > 1e-6)) return { error: "Enter a height greater than zero.", key: "height" };
      return { at: [o[0] + (p[0] < o[0] ? -w : w), o[1] + (p[1] < o[1] ? -h : h)] };
    },
    make: (s, c, p, l, o) => roundedRect(s, c[0], pick(p), o.cornerRadius, { width: l.width, height: l.height }),
  },
  "rect-edge": {
    steps: 3,
    hint: (n) => (n === 0 ? "Edge-centre rectangle: click the middle of the first edge" : n === 1 ? "Click the end of that edge, or type its length · Tab angle" : "Click to set the width, or type it"),
    readout: (c, p) => {
      if (c.length === 1) return [F("length", "Length", "L", "mm", 2 * dist(at(c[0]), p)), F("angle", "Angle", "∠", "°", ang(at(c[0]), p))];
      if (c.length === 2) {
        const u = unit(sub(at(c[1]), at(c[0])));
        return [F("width", "Width", "W", "mm", Math.abs(cross2(u, sub(p, at(c[0])))))];
      }
      return [];
    },
    typed: (n) => (n === 1 ? ["length", "angle"] : n === 2 ? ["width"] : []),
    next: (c, p, v) => {
      if (c.length === 1) {
        if (v.length != null && !(v.length > 1e-6)) return { error: "Enter a length greater than zero.", key: "length" };
        return { at: lineEnd(at(c[0]), v.length != null ? v.length / 2 : dist(at(c[0]), p), v.angle ?? ang(at(c[0]), p)) };
      }
      const w = v.width;
      if (w == null || !(w > 1e-6)) return { error: "Enter a width greater than zero.", key: "width" };
      const u = unit(sub(at(c[1]), at(c[0])));
      const side = cross2(u, sub(p, at(c[0]))) < 0 ? -1 : 1;
      return { at: add(at(c[0]), mul(perp(u), side * w)) };
    },
    make: (s, c, p, l) => edgeCenterRect(s, c[0], c[1], pick(p), { length: l.length, width: l.width }),
    partial: (c, p) => (c.length === 1 ? [[sub(mul(at(c[0]), 2), p), p]] : []),
  },
  "line-mid": {
    steps: 2,
    hint: (n) => (n === 0 ? "Midpoint line: click the middle of the line" : "Click one end, or type the length · Tab angle"),
    readout: (c, p) => (c.length ? [F("length", "Length", "L", "mm", 2 * dist(at(c[0]), p)), F("angle", "Angle", "∠", "°", ang(at(c[0]), p))] : []),
    typed: (n) => (n === 1 ? ["length", "angle"] : []),
    next: (c, p, v) => {
      if (v.length != null && !(v.length > 1e-6)) return { error: "Enter a length greater than zero.", key: "length" };
      return { at: lineEnd(at(c[0]), v.length != null ? v.length / 2 : dist(at(c[0]), p), v.angle ?? ang(at(c[0]), p)) };
    },
    make: (s, c, p, l) => midLine(s, c[0], p, { length: l.length }),
    partial: (c, p) => (c.length === 1 ? [[sub(mul(at(c[0]), 2), p), p]] : []),
  },
  "slot-center": {
    steps: 3,
    hint: (n) => (n === 0 ? "Centre-point slot: click the centre of the slot" : n === 1 ? "Click the centre of one end, or type the length · Tab angle" : "Click to set the width, or type it"),
    readout: (c, p) => {
      if (c.length === 1) return [F("length", "Length", "L", "mm", 2 * dist(at(c[0]), p)), F("angle", "Angle", "∠", "°", ang(at(c[0]), p))];
      if (c.length === 2) return [F("width", "Width", "W", "mm", slotWidthAt(at(c[0]), at(c[1]), p))];
      return [];
    },
    typed: (n) => (n === 1 ? ["length", "angle"] : n === 2 ? ["width"] : []),
    next: (c, p, v) => {
      if (c.length === 1) {
        if (v.length != null && !(v.length > 1e-6)) return { error: "Enter a length greater than zero.", key: "length" };
        return { at: lineEnd(at(c[0]), v.length != null ? v.length / 2 : dist(at(c[0]), p), v.angle ?? ang(at(c[0]), p)) };
      }
      const w = v.width;
      if (w == null || !(w > 1e-6)) return { error: "Enter a width greater than zero.", key: "width" };
      const n = perp(unit(sub(at(c[1]), at(c[0]))));
      const side = dot(sub(p, at(c[0])), n) < 0 ? -1 : 1;
      return { at: add(at(c[1]), mul(n, (side * w) / 2)) };
    },
    make: (s, c, p, l) => centerSlot(s, c[0], c[1], l.width ?? slotWidthAt(at(c[0]), at(c[1]), pick(p)), { length: l.length, lockWidth: l.width != null }),
    partial: (c, p) => (c.length === 1 ? [[sub(mul(at(c[0]), 2), p), p]] : []),
  },
  "slot-arc3": {
    steps: 4,
    hint: (n) => (n === 0 ? "3-point arc slot: click the start" : n === 1 ? "Click the end, or type its distance · Tab angle" : n === 2 ? "Click a point the slot passes through, or type its distance from the start · Tab angle" : "Click to set the width, or type it"),
    readout: (c, p) => {
      if (c.length === 3) {
        const g = arc3SlotGeometry(at(c[0]), at(c[1]), at(c[2]));
        return g ? [F("width", "Width", "W", "mm", 2 * Math.abs(dist(g.center, p) - g.r))] : [];
      }
      return c.length ? [F("length", "Distance", "L", "mm", dist(at(c[0]), p)), F("angle", "Angle", "∠", "°", ang(at(c[0]), p))] : [];
    },
    typed: (n) => (n === 3 ? ["width"] : n >= 1 ? ["length", "angle"] : []),
    next: (c, p, v) => {
      if (c.length < 3) {
        if (v.length != null && !(v.length > 1e-6)) return { error: "Enter a distance greater than zero.", key: "length" };
        return { at: lengthAngle(at(c[0]), p, v) };
      }
      const w = v.width;
      if (w == null || !(w > 1e-6)) return { error: "Enter a width greater than zero.", key: "width" };
      const g = c.length >= 3 ? arc3SlotGeometry(at(c[0]), at(c[1]), at(c[2])) : null;
      return g ? { at: add(g.center, mul(unit(sub(p, g.center)), g.r + w / 2)) } : { at: p };
    },
    make: (s, c, p, l) => {
      const g = arc3SlotGeometry(at(c[0]), at(c[1]), at(c[2]));
      const w = l.width ?? (g ? 2 * Math.abs(dist(g.center, pick(p)) - g.r) : 0);
      return arc3Slot(s, c[0], c[1], at(c[2]), w, { lockWidth: l.width != null });
    },
    partial: (c, p) => {
      if (c.length === 1) return [[at(c[0]), p]];
      if (c.length === 2) {
        const g = arc3SlotGeometry(at(c[0]), at(c[1]), p);
        if (!g) return [[at(c[0]), at(c[1])]];
        const a0 = Math.atan2(at(c[0])[1] - g.center[1], at(c[0])[0] - g.center[0]);
        return [Array.from({ length: 49 }, (_, k) => add(g.center, [g.r * Math.cos(a0 + ((g.sweep * Math.PI) / 180) * (k / 48)), g.r * Math.sin(a0 + ((g.sweep * Math.PI) / 180) * (k / 48))]) as P)];
      }
      return [];
    },
  },
  "polygon-edge": {
    steps: 2,
    hint: (n, o) => (n === 0 ? `Polygon by edge (${o.sides} sides): click the start of an edge` : "Click the end of the edge (the pointer's side is where the polygon goes), or type its length · Tab angle"),
    readout: (c, p) => (c.length ? [F("length", "Edge", "L", "mm", dist(at(c[0]), p)), F("angle", "Angle", "∠", "°", ang(at(c[0]), p))] : []),
    typed: (n) => (n === 1 ? ["length", "angle"] : []),
    next: (c, p, v) => {
      if (v.length != null && !(v.length > 1e-6)) return { error: "Enter a length greater than zero.", key: "length" };
      return { at: lengthAngle(at(c[0]), p, v) };
    },
    make: (s, c, p, l, o) => polygonByEdge(s, c[0], p, o.sides, { length: l.length }),
    partial: (c, p, o) => {
      if (!c.length) return [];
      const g = polygonEdgeCorners(at(c[0]), p, o.sides);
      return g ? [[...g.corners, g.corners[0]]] : [[at(c[0]), p]];
    },
  },
  conic: {
    steps: 3,
    hint: (n, o) => (n === 0 ? `Conic (rho ${o.rho}): click the start` : n === 1 ? "Click the end, or type its distance · Tab angle" : "Click the apex, where the end tangents meet, or type its distance from the start · Tab angle"),
    readout: (c, p) => (c.length ? [F("length", "Distance", "L", "mm", dist(at(c[0]), p)), F("angle", "Angle", "∠", "°", ang(at(c[0]), p))] : []),
    typed: (n) => (n >= 1 ? ["length", "angle"] : []),
    next: (c, p, v) => {
      if (v.length != null && !(v.length > 1e-6)) return { error: "Enter a distance greater than zero.", key: "length" };
      return { at: lengthAngle(at(c[0]), p, v) };
    },
    make: (s, c, p, _l, o) => {
      const r = conic(s, c[0], c[1], pick(p), o.rho);
      return "error" in r ? r : { sketch: r.sketch, construction: r.construction, made: r.made };
    },
    partial: (c, p) => (c.length === 1 ? [[at(c[0]), p]] : []),
  },
};

const cross2 = (a: P, b: P) => a[0] * b[1] - a[1] * b[0];

/** The minor radius a point sets: its distance from the major axis through c and m. */
const minorOf = (c: P, m: P, p: P) => (dist(c, m) > 1e-9 ? Math.abs(cross2(unit(sub(m, c)), sub(p, c))) : 0);

/** The point of ellipse `g` at `p`'s angle round it. */
function pointOnEllipse(g: { c: P; a: P; k: number }, p: P): P {
  const R2 = g.a[0] * g.a[0] + g.a[1] * g.a[1];
  const d = sub(p, g.c);
  const u = (d[0] * g.a[0] + d[1] * g.a[1]) / R2, w = (g.a[0] * d[1] - g.a[1] * d[0]) / R2;
  const t = Math.atan2(w / g.k, u);
  const b = mul(perp(g.a), g.k);
  return add(g.c, add(mul(g.a, Math.cos(t)), mul(b, Math.sin(t))));
}

/** A typed sweep with the direction the end click took. */
function signedSweep(o: P, s: P, e: P, sweep: number): number {
  return Math.sign(cross2(sub(s, o), sub(e, o))) < 0 ? -Math.abs(sweep) : Math.abs(sweep);
}

function tangentGeo(s: Sketch, c: Click | undefined, p: P) {
  if (!c?.id) return null;
  const curve = tangentCurvesAt(s, c.id).at(-1);
  if (!curve) return null;
  const t = continuation(s, curve, c.id);
  return t ? tangentArcGeometry(at(c), t, p) : null;
}

function slotSpec(name: string, what: "centre" | "end", build: (s: Sketch, c: readonly Click[], p: P | Click, width: number, l: TypedValues) => Shape): ClickToolSpec {
  return {
    steps: 3,
    hint: (n) => (n === 0 ? `${name}: click the first ${what}` : n === 1 ? `Click the second ${what}, or type the length · Tab angle` : "Click to set the width, or type it"),
    readout: (c, p) => {
      if (c.length === 1) return [F("length", what === "end" ? "Overall length" : "Length", "L", "mm", dist(at(c[0]), p)), F("angle", "Angle", "∠", "°", ang(at(c[0]), p))];
      if (c.length === 2) return [F("width", "Width", "W", "mm", slotWidthAt(at(c[0]), at(c[1]), p))];
      return [];
    },
    typed: (n) => (n === 1 ? ["length", "angle"] : n === 2 ? ["width"] : []),
    next: (c, p, v) => {
      if (c.length === 1) {
        if (v.length != null && !(v.length > 1e-6)) return { error: "Enter a length greater than zero.", key: "length" };
        return { at: lengthAngle(at(c[0]), p, v) };
      }
      const w = v.width;
      if (w == null || !(w > 1e-6)) return { error: "Enter a width greater than zero.", key: "width" };
      const u = unit(sub(at(c[1]), at(c[0])));
      const n = perp(u);
      const side = dot(sub(p, at(c[0])), n) < 0 ? -1 : 1;
      return { at: add(at(c[1]), mul(n, (side * w) / 2)) };
    },
    make: (s, c, p, l) => build(s, c, p, l.width ?? slotWidthAt(at(c[0]), at(c[1]), pick(p)), l),
    partial: (c, p) => (c.length === 1 ? [[at(c[0]), p]] : []),
  };
}

export const clickSpec = (t: AdvancedTool): ClickToolSpec | null => (isClickTool(t) ? SPECS[t] : null);

/** Clicks as free spots: a preview on an empty sketch must not refer to the real sketch's points. */
const free = (c: readonly Click[]) => c.map((k) => spot(k.x, k.y));

/**
 * The rubber band: the shape as it would be made with the pointer as the
 * last click (its curves, construction included, helpers left out), or the
 * partial guide lines before that.
 */
export function clickPreview(t: ClickTool, s: Sketch, c: readonly Click[], p: P | null, locked: TypedValues, o: ToolOptions): P[][] {
  const spec = SPECS[t];
  if (!p || !c.length) return [];
  if (c.length < spec.steps - 1) return spec.partial?.(c, p, o, s) ?? [];
  // The tangent arc needs the real curve it leaves; every other shape previews on its own.
  const base = t === "arc-tangent" ? s : emptySketch();
  const r = spec.make(base, t === "arc-tangent" ? c : free(c), p, locked, o);
  if ("error" in r) return spec.partial?.(c, p, o, s) ?? [];
  const P0 = pointMap(r.sketch);
  const hidden = hiddenIds(r.sketch);
  return r.made.filter((id) => !hidden.has(id)).map((id) => r.sketch.entities.find((e) => e.id === id)).flatMap((e) => (e ? [entityPolyline(e, P0)] : []));
}
