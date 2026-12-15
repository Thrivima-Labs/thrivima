/**
 * Placed geometry: what imports (SVG, DXF, a mesh section) put in a sketch.
 * Coincident spots become one point, so a path's pieces stay joined and its
 * loops close; with `pin`, the geometry is held exactly where it was read
 * with no redundant equation (gc-sketch flags those):
 *
 * - line and spline points: pinned;
 * - an arc: its ends pinned, its centre held by a radius (or, for a half
 *   circle, where the radius would repeat the arc's own equal-radii
 *   condition, by the chord through it);
 * - a circle: centre pinned, radius dimension;
 * - an ellipse: centre and major-axis end pinned, minor radius dimension.
 */
import type { Sketch } from "../sketchModel";
import { add, dist, SketchEdit, type P } from "./build";

export class Placed {
  readonly ed: SketchEdit;
  readonly made: string[] = [];
  readonly pin: boolean;
  /** Spots closer than this are one point. */
  readonly merge: number;
  private spots: { at: P; id: string }[] = [];

  constructor(s: Sketch, o: { pin?: boolean; merge?: number } = {}) {
    this.ed = new SketchEdit(s);
    this.pin = o.pin ?? true;
    this.merge = o.merge ?? 1e-6;
  }

  private fix(id: string) {
    if (!this.pin) return;
    const p = this.ed.at(id);
    this.ed.add({ type: "fix", p: id, x: p[0], y: p[1] });
  }

  /** The point at `q`: one already made within `merge`, or a new (pinned) one. */
  point(q: P): string {
    const hit = this.spots.find((x) => dist(x.at, q) <= this.merge);
    if (hit) return hit.id;
    const id = this.ed.point(q);
    this.fix(id);
    this.spots.push({ at: q, id });
    return id;
  }

  line(a: P, b: P): string | null {
    if (dist(a, b) <= this.merge) return null;
    const id = this.ed.line(this.point(a), this.point(b));
    this.made.push(id);
    return id;
  }

  /** An arc about `c` of radius `r` from angle `from` (radians) sweeping `sweep` (counter-clockwise when positive). */
  arc(c: P, r: number, from: number, sweep: number, ends?: [P, P]): string | null {
    if (!(r > this.merge) || Math.abs(sweep) < 1e-9) return null;
    if (Math.abs(Math.abs(sweep) - 2 * Math.PI) < 1e-9) return this.circle(c, r);
    // Given ends (a section's own points) keep the arc joined to its neighbours exactly.
    const pa = this.point(ends?.[0] ?? add(c, [r * Math.cos(from), r * Math.sin(from)]));
    const pb = this.point(ends?.[1] ?? add(c, [r * Math.cos(from + sweep), r * Math.sin(from + sweep)]));
    if (pa === pb) return null;
    const cid = this.ed.point(c);
    const id = sweep > 0 ? this.ed.arc(cid, pa, pb) : this.ed.arc(cid, pb, pa);
    if (this.pin) {
      if (Math.abs(Math.abs(sweep) - Math.PI) < 1e-3) this.ed.add({ type: "point_on_line", p: cid, line: this.ed.hiddenLine(pa, pb, [id]) });
      else this.ed.add({ type: "radius", circle: id, r });
    }
    this.made.push(id);
    return id;
  }

  circle(c: P, r: number): string | null {
    if (!(r > this.merge)) return null;
    const cid = this.ed.point(c);
    this.fix(cid);
    const id = this.ed.circle(cid, r);
    if (this.pin) this.ed.add({ type: "radius", circle: id, r });
    this.made.push(id);
    return id;
  }

  /** An ellipse about `c`, `major` the vector to the end of its major axis, `ratio` minor ÷ major. */
  ellipse(c: P, major: P, ratio: number): string | null {
    const R = Math.hypot(...major);
    if (!(R > this.merge) || !(ratio > 0)) return null;
    const cid = this.ed.point(c);
    const mid = this.ed.point(add(c, major));
    this.fix(cid);
    this.fix(mid);
    const id = this.ed.entity({ type: "ellipse", id: "", center: cid, major: mid, ratio });
    if (this.pin) this.ed.add({ type: "minor_radius", ellipse: id, r: R * ratio });
    this.made.push(id);
    return id;
  }

  /** A spline through (`interpolate`) or with control points `pts`; closed when its ends meet. */
  spline(pts: readonly P[], o: { interpolate: boolean; degree?: number }): string | null {
    if (pts.length < 2) return null;
    const ids = pts.map((q, i) => (i === 0 || i === pts.length - 1 ? this.point(q) : this.inner(q)));
    if (new Set(ids).size < 2) return null;
    const id = this.ed.entity({ type: "spline", id: "", points: ids, degree: o.degree ?? 3, interpolate: o.interpolate });
    this.made.push(id);
    return id;
  }

  /** A spline's inner point: never merged with a spot (two control points can coincide on purpose). */
  private inner(q: P): string {
    const id = this.ed.point(q);
    this.fix(id);
    return id;
  }

  done(): Sketch {
    return this.ed.done();
  }
}
