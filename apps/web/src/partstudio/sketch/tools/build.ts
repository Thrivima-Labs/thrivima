/**
 * A sketch edit under construction, for the advanced tools: it hands out
 * ids, turns tool clicks into points (with the constraints a snap implies,
 * as draw.ts does), and records hidden helpers. `done()` is the whole edit,
 * one undo step.
 */
import { materialize, type Click } from "../draw";
import { pointMap, type SConstraint, type SEntity, type Sketch, type SPoint } from "../sketchModel";
import { helpersOf, patternsOf, withMeta, type Helper, type PatternDef } from "./meta";

export type P = [number, number];

export const add = (a: P, b: P): P => [a[0] + b[0], a[1] + b[1]];
export const sub = (a: P, b: P): P => [a[0] - b[0], a[1] - b[1]];
export const mul = (a: P, k: number): P => [a[0] * k, a[1] * k];
export const dot = (a: P, b: P) => a[0] * b[0] + a[1] * b[1];
export const cross = (a: P, b: P) => a[0] * b[1] - a[1] * b[0];
export const len = (a: P) => Math.hypot(a[0], a[1]);
export const dist = (a: P, b: P) => Math.hypot(b[0] - a[0], b[1] - a[1]);
/** Unit vector; [1, 0] for a zero vector. */
export const unit = (a: P): P => {
  const n = len(a);
  return n > 1e-12 ? [a[0] / n, a[1] / n] : [1, 0];
};
/** Turned 90° counter-clockwise. */
export const perp = (a: P): P => [-a[1], a[0]];
export const rotate = (a: P, about: P, rad: number): P => {
  const c = Math.cos(rad), s = Math.sin(rad);
  const d = sub(a, about);
  return [about[0] + d[0] * c - d[1] * s, about[1] + d[0] * s + d[1] * c];
};
export const dirOf = (deg: number): P => [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
export const degOf = (v: P) => (Math.atan2(v[1], v[0]) * 180) / Math.PI;
export const at = (c: Click): P => [c.x, c.y];

/** The circle through three points, or null when they are (nearly) in a line. */
export function circleThrough(a: P, b: P, c: P): { center: P; r: number } | null {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  const scale = Math.max(dist(a, b), dist(b, c), dist(a, c));
  if (Math.abs(d) < 1e-9 * scale * scale) return null;
  const a2 = dot(a, a), b2 = dot(b, b), c2 = dot(c, c);
  const center: P = [(a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d, (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d];
  return { center, r: dist(center, a) };
}

export class SketchEdit {
  points: SPoint[];
  entities: SEntity[];
  constraints: SConstraint[];
  helpers: Helper[];
  patterns: PatternDef[];
  private used: Set<string>;
  /** Entities this edit made, in order. */
  readonly made: string[] = [];
  readonly madePoints: string[] = [];
  readonly madeHelpers: string[] = [];

  // A plain field, not a parameter property: Node's type stripping (the MCP server runs these sources) cannot erase those.
  readonly base: Sketch;

  constructor(base: Sketch) {
    this.base = base;
    this.points = [...base.points];
    this.entities = [...base.entities];
    this.constraints = [...base.constraints];
    this.helpers = [...helpersOf(base)];
    this.patterns = [...patternsOf(base)];
    this.used = new Set([...base.points.map((p) => p.id), ...base.entities.map((e) => e.id)]);
  }

  fresh(prefix: string): string {
    let i = 1;
    while (this.used.has(`${prefix}${i}`)) i++;
    const id = `${prefix}${i}`;
    this.used.add(id);
    return id;
  }

  point(p: P): string {
    const id = this.fresh("p");
    this.points.push({ id, x: p[0], y: p[1] });
    this.madePoints.push(id);
    return id;
  }

  /** Where point `id` is now. */
  at(id: string): P {
    const p = this.points.find((q) => q.id === id);
    if (!p) throw new Error(`no point ${id}`);
    return [p.x, p.y];
  }

  /** The point a tool click stands for: an existing one, or a new one tied to what it snapped to. */
  click(c: Click): string {
    if (c.id && this.points.some((p) => p.id === c.id)) return c.id;
    const extra: SConstraint[] = [];
    const r = materialize(this.snapshot(), c, extra);
    const p = r.s.points.find((q) => q.id === r.id)!;
    this.used.add(r.id);
    this.points.push(p);
    this.madePoints.push(r.id);
    this.constraints.push(...extra);
    return r.id;
  }

  line(p1: string, p2: string): string {
    const id = this.fresh("l");
    this.entities.push({ type: "line", id, p1, p2 });
    this.made.push(id);
    return id;
  }

  circle(center: string, r: number): string {
    const id = this.fresh("c");
    this.entities.push({ type: "circle", id, center, r });
    this.made.push(id);
    return id;
  }

  /** Counter-clockwise from `start` to `end` about `center`. */
  arc(center: string, start: string, end: string): string {
    const id = this.fresh("a");
    this.entities.push({ type: "arc", id, center, start, end });
    this.made.push(id);
    return id;
  }

  /** A copy of `e` (any kind) under a fresh id, with the points it is given. */
  entity(e: SEntity): string {
    const id = this.fresh(e.type === "spline" ? "s" : "e");
    this.entities.push({ ...e, id });
    this.made.push(id);
    return id;
  }

  /** A hidden construction line that lives while `owners` do (with `any`, while one of them does; meta.ts). */
  hiddenLine(p1: string, p2: string, owners: string[], any = false): string {
    const id = this.fresh("h");
    this.entities.push({ type: "line", id, p1, p2 });
    this.helpers.push(any ? { id, owners, any } : { id, owners });
    this.madeHelpers.push(id);
    return id;
  }

  hiddenCircle(center: string, r: number, owners: string[]): string {
    const id = this.fresh("h");
    this.entities.push({ type: "circle", id, center, r });
    this.helpers.push({ id, owners });
    this.madeHelpers.push(id);
    return id;
  }

  /** Lets a helper serve entities made after it. */
  own(helper: string, owners: string[]) {
    const h = this.helpers.find((x) => x.id === helper);
    if (h) h.owners = [...new Set([...h.owners, ...owners])];
  }

  add(...cs: SConstraint[]) {
    this.constraints.push(...cs);
  }

  snapshot(): Sketch {
    return withMeta({ ...this.base, points: this.points, entities: this.entities, constraints: this.constraints }, { helpers: this.helpers, patterns: this.patterns });
  }

  done(): Sketch {
    return this.snapshot();
  }
}

/** Where every point of `s` is. */
export function positions(s: Sketch): Map<string, P> {
  const out = new Map<string, P>();
  for (const [id, p] of pointMap(s)) out.set(id, [p.x, p.y]);
  return out;
}
