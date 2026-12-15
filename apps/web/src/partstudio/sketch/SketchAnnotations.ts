/**
 * Dimension labels and constraint glyphs of one sketch, as HTML labels in the
 * sketch plane. Anchors come from the polylines its `SketchLayer` last drew,
 * so call `update` after the layer's.
 */
import * as THREE from "three";
import { CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import { formatLength } from "../../ui/format";
import { angleDigits, lengthDigits } from "./tools/prefs";
import type { OverlayContext } from "../../viewport/Viewport";
import type { SketchLayer } from "../../viewport/sketch/SketchLayer";
import { CONSTRAINT_NAMES, constraintGlyphSvg, constraintKind } from "./icons/constraints";
import { dimensionName, dimensionValue, entityCenter, entityPoints, frameMatrix, pointMap, toWorld, type SConstraint, type Sketch } from "./sketchModel";

export interface AnnotationView {
  sketch: Sketch;
  /** Labels for dimensions: constraint index → editable. */
  onDimensionClick?: (index: number) => void;
  onGlyphClick?: (index: number) => void;
  selectedConstraint: number | null;
  showGlyphs: boolean;
  /** A dimension waiting for its value: drawn, but not part of the sketch yet. */
  pending?: SConstraint | null;
}

export class SketchAnnotations {
  private readonly group = new THREE.Group();
  private labels: CSS2DObject[] = [];

  constructor(
    private ctx: OverlayContext,
    private layer: SketchLayer,
  ) {
    this.group.matrixAutoUpdate = false;
    this.group.matrix.copy(frameMatrix(layer.frame));
    this.group.matrixWorldNeedsUpdate = true;
    ctx.scene.add(this.group);
  }

  dispose() {
    this.clear();
    this.ctx.scene.remove(this.group);
    this.ctx.render();
  }

  private clear() {
    for (const l of this.labels) {
      l.element.remove();
      l.removeFromParent();
    }
    this.labels = [];
  }

  update(v: AnnotationView) {
    this.clear();
    const s = v.sketch;
    const P = pointMap(s);
    // Glyphs on one line stand in a row along it instead of on top of each other.
    const rowSize = new Map<string, number>();
    const rowNext = new Map<string, number>();
    if (v.showGlyphs) for (const c of s.constraints) {
      const e = rowEntity(c);
      if (e) rowSize.set(e, (rowSize.get(e) ?? 0) + 1);
    }
    const step = this.layer.pickRadius(22);
    const add = (c: SConstraint, i: number | null) => {
      const val = dimensionValue(c);
      let anchor = this.anchorOf(c, s, P, val != null ? labelSize(formatDimension(c, val)) : undefined);
      if (!anchor) return;
      if (val == null && !v.showGlyphs) return;
      const kind = val == null ? constraintKind(c) : null;
      if (val == null && !kind) return;
      const row = kind ? rowEntity(c) : null;
      if (row) {
        const k = rowNext.get(row) ?? 0;
        rowNext.set(row, k + 1);
        anchor = this.along(row, anchor, (k - ((rowSize.get(row) ?? 1) - 1) / 2) * step);
      }
      const el = document.createElement("button");
      el.type = "button";
      el.className = val != null ? "sk-dim num" : "sk-glyph";
      if (i == null) el.classList.add("is-pending");
      else if (v.selectedConstraint === i) el.classList.add("is-selected");
      if (kind) {
        el.appendChild(constraintGlyphSvg(kind));
        el.setAttribute("aria-label", CONSTRAINT_NAMES[kind]);
        el.title = CONSTRAINT_NAMES[kind];
      } else {
        el.textContent = formatDimension(c, val!);
        el.title = dimensionName(c) ?? "Dimension";
      }
      el.addEventListener("pointerdown", (ev) => ev.stopPropagation());
      if (i != null)
        el.addEventListener("click", (ev) => {
          ev.stopPropagation();
          if (val != null) v.onDimensionClick?.(i);
          else v.onGlyphClick?.(i);
        });
      const obj = new CSS2DObject(el);
      obj.position.set(anchor[0], anchor[1], 0.03);
      this.group.add(obj);
      this.labels.push(obj);
    };
    s.constraints.forEach((c, i) => add(c, i));
    if (v.pending) add(v.pending, null);
    this.ctx.render();
  }

  /** Where a constraint's label sits, in plane coordinates (the inline editor opens there). */
  anchor(c: SConstraint, s: Sketch): [number, number] | null {
    const val = dimensionValue(c);
    return this.anchorOf(c, s, pointMap(s), val != null ? labelSize(formatDimension(c, val)) : undefined) ?? null;
  }

  /** `at` moved `dist` along entity `id`'s direction. */
  private along(id: string, at: [number, number], dist: number): [number, number] {
    const poly = this.layer.polyline(id);
    if (!poly || poly.length < 2 || !dist) return at;
    const a = poly[0], b = poly[poly.length - 1];
    const n = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return n > 0 ? [at[0] + ((b[0] - a[0]) / n) * dist, at[1] + ((b[1] - a[1]) / n) * dist] : at;
  }

  /**
   * `labelPx`: a dimension's text size in CSS px. Labels are centred on their
   * anchor, so text beside a line is pushed out by half its extent across the
   * line on screen, to keep clear of the line and the glyphs on its other side.
   */
  private anchorOf(c: SConstraint, s: Sketch, P: Map<string, { x: number; y: number }>, labelPx?: [number, number]): [number, number] | null | undefined {
    const off = this.layer.pickRadius(14);
    const frame = this.layer.frame;
    const screen = (x: number, y: number) => {
      const w = toWorld(frame, x, y);
      return this.ctx.project([w.x, w.y, w.z]);
    };
    const outBy = (a: [number, number], b: [number, number]) => {
      if (!labelPx) return off;
      const pa = screen(a[0], a[1]), pb = screen(b[0], b[1]);
      const len = Math.hypot(pb.x - pa.x, pb.y - pa.y);
      if (!(len > 0)) return off;
      // Unit normal on screen: how much of the label's width and height lies across the line.
      const nx = -(pb.y - pa.y) / len, ny = (pb.x - pa.x) / len;
      return this.layer.pickRadius(Math.abs(nx) * (labelPx[0] / 2) + Math.abs(ny) * (labelPx[1] / 2) + 6);
    };
    const mid = (id: string): [number, number] | null => {
      const poly = this.layer.polyline(id);
      if (poly) {
        const a = poly[Math.floor((poly.length - 1) / 2)], b = poly[Math.ceil((poly.length - 1) / 2)];
        return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      }
      const p = P.get(id);
      return p ? [p.x, p.y] : null;
    };
    // Dimension text goes outside the sketch (away from its centre) and
    // constraint glyphs inside, so they do not cover each other (SK-1; M3
    // brings a collision pass).
    const centres = shapeCentres(s);
    const normalOff = (id: string, m: [number, number], where: "out" | "in", scale = 1): [number, number] => {
      const poly = this.layer.polyline(id);
      if (!poly || poly.length < 2) return [m[0], m[1] + off * scale];
      const e = s.entities.find((x) => x.id === id);
      const centre = (e && centres.get(entityPoints(e)[0])) ?? m;
      const a = poly[0], b = poly[poly.length - 1];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const nrm = [-(b[1] - a[1]) / len, (b[0] - a[0]) / len];
      let sign = Math.sign((m[0] - centre[0]) * nrm[0] + (m[1] - centre[1]) * nrm[1]) || 1;
      if (where === "in") sign = -sign;
      const dist = (where === "out" ? outBy(a, b) : off) * scale;
      return [m[0] + nrm[0] * dist * sign, m[1] + nrm[1] * dist * sign];
    };
    switch (c.type) {
      case "length": {
        const m = mid(c.line);
        return m && normalOff(c.line, m, "out");
      }
      case "horizontal":
      case "vertical": {
        const m = mid(c.line);
        return m && normalOff(c.line, m, "in");
      }
      case "radius":
      case "diameter": {
        const poly = this.layer.polyline(c.circle);
        if (!poly) return null;
        // Just outside the curve: an arc's middle, or a circle's upper right.
        const e = s.entities.find((x) => x.id === c.circle);
        const ce = entityCenter(e);
        const ctr = ce ? P.get(ce) : undefined;
        const p = poly[Math.floor((poly.length - 1) * (e?.type === "arc" ? 0.5 : 0.125))];
        if (!ctr) return [p[0] + off * 0.7, p[1] + off * 0.7];
        const d = [p[0] - ctr.x, p[1] - ctr.y];
        const n = Math.hypot(d[0], d[1]) || 1;
        const u: [number, number] = [d[0] / n, d[1] / n];
        // Pushed out along the radius by half the text's extent that way on screen.
        let dist = off * 1.2;
        if (labelPx) {
          const a = screen(p[0], p[1]), b = screen(p[0] + u[0], p[1] + u[1]);
          const len = Math.hypot(b.x - a.x, b.y - a.y);
          if (len > 0) dist = this.layer.pickRadius((Math.abs(b.x - a.x) / len) * (labelPx[0] / 2) + (Math.abs(b.y - a.y) / len) * (labelPx[1] / 2) + 6);
        }
        return [p[0] + u[0] * dist, p[1] + u[1] * dist];
      }
      case "distance":
      case "h_distance":
      case "v_distance":
      case "coincident":
      case "concentric":
      case "symmetric": {
        const a = mid(c.a), b = mid(c.b);
        if (!a || !b) return null;
        return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + off * (c.type === "coincident" ? 0.6 : 1)];
      }
      case "angle": {
        const a = mid(c.a);
        return a && normalOff(c.a, a, "out");
      }
      case "parallel":
      case "perpendicular":
      case "equal":
      case "tangent":
      case "curvature": {
        const a = mid(c.a);
        return a && normalOff(c.a, a, "in");
      }
      case "fix": {
        const p = P.get(c.p);
        return p ? [p.x + off * 0.7, p.y - off * 0.7] : null;
      }
      case "point_on_line": {
        // Beside the point, a little way along its line (towards the line's
        // middle), so the two at a fillet's sharp corner keep apart.
        const p = P.get(c.p);
        const m = mid(c.line);
        if (!p || !m) return p ? [p.x, p.y] : null;
        const d = [m[0] - p.x, m[1] - p.y];
        const n = Math.hypot(d[0], d[1]);
        const k = n > 0 ? Math.min(off * 1.6, n / 2) / n : 0;
        return normalOff(c.line, [p.x + d[0] * k, p.y + d[1] * k], "in", 0.7);
      }
      case "point_on_circle":
      case "midpoint": {
        const p = P.get(c.p);
        return p ? [p.x + off * 0.7, p.y + off * 0.7] : null;
      }
    }
  }
}

/**
 * The middle of each connected shape (entities joined through shared
 * points), by point: "outside" for label placement points away from it.
 */
function shapeCentres(s: Sketch): Map<string, [number, number]> {
  const parent = new Map<string, string>();
  const find = (a: string): string => {
    let r = a;
    while (parent.get(r) !== undefined && parent.get(r) !== r) r = parent.get(r)!;
    parent.set(a, r);
    return r;
  };
  for (const p of s.points) parent.set(p.id, p.id);
  for (const e of s.entities) {
    const [first, ...rest] = entityPoints(e);
    for (const q of rest) if (parent.has(first) && parent.has(q)) parent.set(find(q), find(first));
  }
  const box = new Map<string, [number, number, number, number]>();
  for (const p of s.points) {
    const r = find(p.id);
    const b = box.get(r) ?? [Infinity, Infinity, -Infinity, -Infinity];
    box.set(r, [Math.min(b[0], p.x), Math.min(b[1], p.y), Math.max(b[2], p.x), Math.max(b[3], p.y)]);
  }
  const out = new Map<string, [number, number]>();
  for (const p of s.points) {
    const b = box.get(find(p.id))!;
    out.set(p.id, [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]);
  }
  return out;
}

/** The line a glyph's row runs along, for glyphs anchored at a line's middle. */
function rowEntity(c: SConstraint): string | null {
  switch (c.type) {
    case "horizontal":
    case "vertical":
      return c.line;
    case "parallel":
    case "perpendicular":
    case "equal":
    case "tangent":
    case "curvature":
      return c.a;
    default:
      return null;
  }
}

/** A dimension label's size in CSS px, estimated from its text (11 px Inter, 5 px padding). */
const labelSize = (text: string): [number, number] => [text.length * 6.3 + 12, 18];

/** "80.00 mm", "⌀20.00 mm", "R5.00 mm", "45.00°": two decimals and the unit (SK-10). */
export function formatDimension(c: SConstraint, v: number): string {
  if (c.type === "angle") return `${formatLength(v, "mm", angleDigits()).replace(/ mm$/, "")}°`;
  const len = formatLength(v, "mm", lengthDigits());
  if (c.type === "diameter") return `⌀${len}`;
  if (c.type === "radius") return `R${len}`;
  return len;
}
