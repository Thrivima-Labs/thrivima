/**
 * The sketch's annotations as a screen-space overlay (plan 4.7 M3, D-15):
 * dimension values are HTML (`.sk-dim`, read by the e2e), their extension
 * lines, dimension lines and arrows are SVG, and constraint symbols
 * (`.sk-glyph`) stand in rows beside their geometry. Everything is laid out
 * again from plane coordinates on every camera change, so labels keep their
 * place and size at any zoom (SK-14), and a collision pass keeps symbols off
 * dimension text (SK-1).
 *
 * Label elements are kept from one update to the next, so a double-click or
 * a drag on a label is never interrupted by a re-render.
 */
import type { OverlayContext } from "../../viewport/types";
import { dimContext, dimGeometry, defaultAt, placedAt, shapeCentres, withPlacedAt, type DimGeom } from "./dimensions";
import { dimensionLabel, drivenOf, drivenValue } from "./tools/dimDisplay";
import { CONSTRAINT_NAMES, constraintGlyphSvg, constraintKind, type ConstraintKind } from "./icons/constraints";
import { REF_ORIGIN, REF_X, REF_Y, withRefs } from "./refs";
import type { Pt } from "./scene";
import { dimensionName, dimensionValue, entityPoints, exprOf, pointMap, toWorld, type Frame, type SConstraint, type Sketch } from "./sketchModel";

/** What a right-click or a key landed on. */
export type AnnotationTarget = { kind: "dimension"; index: number } | { kind: "glyph"; index: number };

/** A temporary dimension of the tool being used: faint and dashed, no text (the readout carries the value). */
export interface TempDim {
  c: SConstraint;
  /** The sketch it measures (the shape being drawn). */
  sketch: Sketch;
  /** Where its value would sit; outside the shape when absent. */
  at?: Pt;
}

export interface AnnotationInput {
  sketch: Sketch;
  showGlyphs: boolean;
  selectedConstraint: number | null;
  /** Constraint indices the solver can't satisfy: drawn in red. */
  conflicts: ReadonlySet<number>;
  /** A dimension waiting for its value. */
  pending: SConstraint | null;
  /** The pending (or edited) value was refused as conflicting: it is drawn in red too. */
  pendingConflict?: boolean;
  /** The Dimension tool's preview, following the pointer. */
  preview: SConstraint | null;
  temp: readonly TempDim[];
  /** A dimension being dragged: its text follows the pointer before the move is committed. */
  dragging?: { index: number; at: Pt } | null;
  /** The sketch's own axes through its origin, dashed and faint: what the origin snap and "fix at origin" refer to. */
  origin?: boolean;
  /** The axis under the pointer, and the selected ones (REF_X, REF_Y): they light up like any sketch line. */
  axisHover?: string | null;
  axisSelected?: ReadonlySet<string>;
  /** What the next click will add, as glyphs beside the snapped pointer (plan 4.7 M4 task 13). */
  inferred?: { at: Pt; kinds: readonly ConstraintKind[] } | null;
  /**
   * Typed points' X and Y dimensions from the origin show only for these
   * points (hovered or selected, with their curves); absent, they always show.
   */
  coordFocus?: ReadonlySet<string> | null;
}

/** The typed point a dimension holds at its X or Y from the origin (coordInput.ts pins), when it is one; a placed one was put there on purpose. */
export function coordPinPoint(c: SConstraint): string | null {
  if ((c.type !== "h_distance" && c.type !== "v_distance") || placedAt(c)) return null;
  return c.a === REF_ORIGIN ? c.b : c.b === REF_ORIGIN ? c.a : null;
}

export interface AnnotationHandlers {
  /** A click on a value (`click`: where, and whether it was the second of a double-click). */
  onEdit(index: number, click?: { clientX: number; clientY: number; double: boolean; shift: boolean }): void;
  onSelectGlyph(index: number): void;
  /** `done` once the pointer is released: the move becomes one undo step. `at: null` cancels the drag. */
  onMoveText(index: number, at: Pt | null, done: boolean): void;
  onContextMenu(target: AnnotationTarget, at: { x: number; y: number }): void;
  /** A symbol under the pointer: its constrained geometry lights up. Null when it leaves. */
  onHoverGlyph(index: number | null): void;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const ARROW_LEN = 8;
const ARROW_HALF = 3;
const GLYPH = 18;
const GLYPH_STEP = 21;
/** Pixels a press must travel before it drags a label instead of clicking it. */
const DRAG_PX = 4;

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
const overlaps = (a: Box, b: Box, pad = 2) => a.x0 < b.x1 + pad && b.x0 < a.x1 + pad && a.y0 < b.y1 + pad && b.y0 < a.y1 + pad;

export class Annotations {
  private readonly svg: SVGSVGElement;
  private readonly labels: HTMLDivElement;
  private readonly els = new Map<string, HTMLElement>();
  private readonly widths = new Map<string, number>();
  private input: AnnotationInput | null = null;
  private readonly offCamera: () => void;
  private readonly inferEl: HTMLDivElement;
  private press: { key: string; index: number; x: number; y: number; moved: boolean; pointer: number } | null = null;
  /** Screen boxes of the labels as last laid out, for tests and the value editor. */
  readonly boxes = new Map<string, Box>();
  /** Labels shown only while their point is looked at (a typed point's X and Y): clicks pass through them. */
  readonly peeks = new Set<string>();

  constructor(
    private ctx: OverlayContext,
    private frame: Frame,
    root: HTMLElement,
    private planePoint: (e: { clientX: number; clientY: number }) => Pt | null,
    private handlers: AnnotationHandlers,
  ) {
    this.svg = document.createElementNS(SVG_NS, "svg");
    this.svg.setAttribute("class", "sk-annot-svg");
    this.svg.setAttribute("aria-hidden", "true");
    this.labels = document.createElement("div");
    this.labels.className = "sk-annot-labels";
    this.inferEl = document.createElement("div");
    this.inferEl.className = "sk-infer";
    // The readout names the snap in words; these glyphs repeat it for the eye only.
    this.inferEl.setAttribute("aria-hidden", "true");
    this.inferEl.hidden = true;
    root.append(this.svg, this.labels, this.inferEl);
    this.offCamera = ctx.onCameraChange(() => this.layout());
  }

  dispose() {
    this.offCamera();
    this.svg.remove();
    this.labels.remove();
    this.inferEl.remove();
    this.els.clear();
  }

  update(input: AnnotationInput) {
    this.input = input;
    this.layout();
  }

  private project = (p: Pt) => {
    const w = toWorld(this.frame, p[0], p[1]);
    return this.ctx.project([w.x, w.y, w.z]);
  };

  /** Where a dimension's value sits on screen (canvas pixels): the value editor opens there. */
  textPoint(c: SConstraint, sketch: Sketch): Pt | null {
    const k = dimContext(sketch, this.ctx.worldPerPixel());
    return placedAt(c) ?? defaultAt(c, k);
  }

  /**
   * The plane's x and y axes, long enough to cross the view at any zoom and
   * clipped to it: the overlay's SVG may overflow for labels, the axes must not.
   */
  private originSvg(wpp: number, w: number, h: number, v: AnnotationInput): string {
    const L = Math.max(200, wpp * 2400);
    const seg = (a: Pt, b: Pt, id: string) => {
      const p = this.project(a), q = this.project(b);
      const c = clipSegment([p.x, p.y], [q.x, q.y], w, h);
      if (!c) return "";
      const state = v.axisSelected?.has(id) ? " is-selected" : v.axisHover === id ? " is-hover" : "";
      return `<line class="sk-origin-axis${state}" data-ref="${id}" x1="${c[0][0].toFixed(1)}" y1="${c[0][1].toFixed(1)}" x2="${c[1][0].toFixed(1)}" y2="${c[1][1].toFixed(1)}"/>`;
    };
    return seg([-L, 0], [L, 0], REF_X) + seg([0, -L], [0, L], REF_Y);
  }

  layout() {
    const v = this.input;
    if (!v) return;
    const rect = this.ctx.dom.getBoundingClientRect();
    this.svg.setAttribute("viewBox", `0 0 ${Math.max(1, rect.width)} ${Math.max(1, rect.height)}`);
    const wpp = this.ctx.worldPerPixel();
    const s = v.sketch;
    const centres = shapeCentres(s);
    // A pending or previewed dimension may refer to the origin or an axis before the sketch holds them (refs.ts).
    const k = dimContext(withRefs(s), wpp, centres);
    const seen = new Set<string>();
    const svgParts: string[] = [];
    if (v.origin) svgParts.push(this.originSvg(wpp, rect.width, rect.height, v));
    const dimBoxes: Box[] = [];

    this.peeks.clear();
    const placeDim = (key: string, c: SConstraint, index: number | null, look: "normal" | "pending" | "preview" | "temp", sk = s, driven = false, peek = false) => {
      const kk = sk === s ? k : dimContext(sk, wpp);
      const dragged = index != null && v.dragging?.index === index ? v.dragging.at : null;
      const at = dragged ?? placedAt(c) ?? defaultAt(c, kk);
      if (!at) return;
      const g = dimGeometry(c, kk, at);
      if (!g) return;
      const conflict = (index != null && v.conflicts.has(index)) || (look === "pending" && !!v.pendingConflict) || (index != null && index === v.selectedConstraint && !!v.pendingConflict);
      const selected = index != null && v.selectedConstraint === index;
      const cls = ["sk-dimline", look !== "normal" && `is-${look}`, conflict && "is-conflict", selected && "is-selected"].filter(Boolean).join(" ");
      svgParts.push(this.geomSvg(g, cls));
      if (look === "temp") return;
      // A driven (reference) dimension shows what it measures, in parentheses; text overrides are marked.
      const val = driven ? drivenValue(sk, c) : dimensionValue(c);
      if (val == null) return;
      const label = dimensionLabel(c, val, { driven });
      const text = label.text;
      const el = this.labelEl(key, look === "preview" ? "sk-dim-preview" : "sk-dim");
      el.classList.toggle("is-reference", driven);
      el.classList.toggle("is-overridden", label.overridden);
      el.dataset.driven = driven ? key.slice(1) : "";
      seen.add(key);
      if (el.textContent !== text) el.textContent = text;
      el.classList.toggle("num", true);
      el.classList.toggle("is-pending", look === "pending");
      el.classList.toggle("is-selected", selected);
      el.classList.toggle("is-conflict", conflict);
      // Hover put it there, over the curve the pointer is on: the click is for that curve (p3-2d2).
      el.classList.toggle("is-peek", peek);
      if (peek) this.peeks.add(key);
      const expr = exprOf(c);
      el.classList.toggle("is-driven", !!expr);
      el.dataset.index = index == null ? "" : String(index);
      el.title = driven ? `${dimensionName(c) ?? "Dimension"}: ${label.title}` : index == null ? "" : `${dimensionName(c) ?? "Dimension"}${expr ? ` = ${expr}` : ""}${label.title ? ` (${label.title})` : ""}: click to edit, drag to move`;
      el.setAttribute("aria-label", `${dimensionName(c) ?? "Dimension"} ${text}${expr ? `, driven by ${expr}` : ""}${label.title ? `, ${label.title}` : ""}`);
      const p = this.project(g.text);
      const w = this.width(key, el, text), h = 18;
      const box = { x0: p.x - w / 2, y0: p.y - h / 2, x1: p.x + w / 2, y1: p.y + h / 2 };
      el.style.transform = `translate(${Math.round(box.x0)}px, ${Math.round(box.y0)}px)`;
      el.hidden = !p.visible;
      this.boxes.set(key, box);
      dimBoxes.push(box);
    };

    s.constraints.forEach((c, i) => {
      if (dimensionValue(c) == null) return;
      // A typed point's X and Y wait until it is looked at (2d-d-04); a conflict or a selection always shows.
      const pinned = v.coordFocus ? coordPinPoint(c) : null;
      const always = !pinned || v.conflicts.has(i) || v.selectedConstraint === i || v.dragging?.index === i;
      if (!always && !v.coordFocus!.has(pinned)) return;
      placeDim(`d${i}`, c, i, "normal", s, false, !always);
    });
    drivenOf(s).forEach((c, i) => placeDim(`r${i}`, c, null, "normal", s, true));
    if (v.pending) placeDim("pending", v.pending, null, "pending");
    if (v.preview) placeDim("preview", v.preview, null, "preview");
    v.temp.forEach((t, i) => placeDim(`t${i}`, t.at ? withPlacedAt(t.c, t.at) : t.c, null, "temp", t.sketch));

    if (v.showGlyphs) this.placeGlyphs(v, s, centres, dimBoxes, seen);
    this.placeInferred(v.inferred ?? null);

    this.svg.innerHTML = svgParts.join("");
    for (const [key, el] of this.els) {
      if (seen.has(key)) continue;
      el.remove();
      this.els.delete(key);
      this.boxes.delete(key);
    }
  }

  /** The inference badge: small glyphs up and to the right of the snapped point, clear of the readout below it. */
  private placeInferred(inf: { at: Pt; kinds: readonly ConstraintKind[] } | null) {
    const el = this.inferEl;
    const key = inf?.kinds.join(" ") ?? "";
    if (!inf || !inf.kinds.length) {
      el.hidden = true;
      return;
    }
    if (el.dataset.kinds !== key) {
      el.replaceChildren(...inf.kinds.map((k) => {
        const g = document.createElement("span");
        g.className = "sk-infer-glyph";
        g.dataset.kind = k;
        g.append(constraintGlyphSvg(k));
        return g;
      }));
      el.dataset.kinds = key;
      el.title = `The click adds: ${inf.kinds.map((k) => CONSTRAINT_NAMES[k].toLowerCase()).join(", ")}`;
    }
    const p = this.project(inf.at);
    el.hidden = !p.visible;
    el.style.transform = `translate(${Math.round(p.x + 10)}px, ${Math.round(p.y - 30)}px)`;
  }

  /** Constraint symbols in rows beside their geometry, moved along the row (then across it) until they clear dimension text. */
  private placeGlyphs(v: AnnotationInput, s: Sketch, centres: Map<string, Pt>, dimBoxes: Box[], seen: Set<string>) {
    const P = pointMap(s);
    const taken: Box[] = [...dimBoxes];
    const rows = new Map<string, number[]>();
    const loose: number[] = [];
    s.constraints.forEach((c, i) => {
      if (!constraintKind(c)) return;
      const row = rowEntity(c);
      if (row && s.entities.some((e) => e.id === row && e.type === "line")) rows.set(row, [...(rows.get(row) ?? []), i]);
      else loose.push(i);
    });
    const screen = (id: string): { a: { x: number; y: number }; b: { x: number; y: number } } | null => {
      const e = s.entities.find((x) => x.id === id);
      if (e?.type !== "line") return null;
      const a = P.get(e.p1), b = P.get(e.p2);
      return a && b ? { a: this.project([a.x, a.y]), b: this.project([b.x, b.y]) } : null;
    };
    const put = (i: number, candidates: { x: number; y: number }[]) => {
      const c = s.constraints[i];
      const kind = constraintKind(c)!;
      const key = `g${i}`;
      const el = this.labelEl(key, "sk-glyph");
      seen.add(key);
      if (el.dataset.kind !== kind) {
        el.replaceChildren(constraintGlyphSvg(kind));
        el.dataset.kind = kind;
      }
      el.dataset.index = String(i);
      el.title = CONSTRAINT_NAMES[kind];
      el.setAttribute("aria-label", `${CONSTRAINT_NAMES[kind]} constraint`);
      el.classList.toggle("is-selected", v.selectedConstraint === i);
      el.classList.toggle("is-conflict", v.conflicts.has(i));
      const half = GLYPH / 2;
      const boxAt = (p: { x: number; y: number }) => ({ x0: p.x - half, y0: p.y - half, x1: p.x + half, y1: p.y + half });
      const free = candidates.find((p) => !taken.some((t) => overlaps(boxAt(p), t))) ?? candidates[0];
      const box = boxAt(free);
      taken.push(box);
      this.boxes.set(key, box);
      el.style.transform = `translate(${Math.round(box.x0)}px, ${Math.round(box.y0)}px)`;
    };

    for (const [id, list] of rows) {
      const seg = screen(id);
      if (!seg) {
        loose.push(...list);
        continue;
      }
      const dx = seg.b.x - seg.a.x, dy = seg.b.y - seg.a.y;
      const L = Math.hypot(dx, dy) || 1;
      // A line this short on screen (zoomed far out) gets no symbols: they would bury it.
      if (L < GLYPH_STEP * 1.5) continue;
      const u = { x: dx / L, y: dy / L };
      let n = { x: -u.y, y: u.x };
      // Inside the shape: towards its middle, away from the dimensions that sit outside.
      const e = s.entities.find((x) => x.id === id)!;
      const centre = centres.get(entityPoints(e)[0]);
      const mid = { x: (seg.a.x + seg.b.x) / 2, y: (seg.a.y + seg.b.y) / 2 };
      if (centre) {
        const c = this.project(centre);
        if ((c.x - mid.x) * n.x + (c.y - mid.y) * n.y < 0) n = { x: -n.x, y: -n.y };
      }
      const off = GLYPH / 2 + 6;
      list.forEach((i, j) => {
        const slot = j - (list.length - 1) / 2;
        const cands: { x: number; y: number }[] = [];
        // Along the row first, then the same on the other side of the line.
        for (const side of [1, -1])
          for (const shift of [0, 1, -1, 2, -2, 3, -3])
            cands.push({ x: mid.x + u.x * (slot + shift) * GLYPH_STEP + n.x * off * side, y: mid.y + u.y * (slot + shift) * GLYPH_STEP + n.y * off * side });
        put(i, cands);
      });
    }

    for (const i of loose) {
      const at = this.looseAnchor(s.constraints[i], P);
      if (!at) continue;
      const p = this.project(at);
      const d = GLYPH / 2 + 5;
      put(i, [
        { x: p.x + d, y: p.y - d },
        { x: p.x + d, y: p.y + d },
        { x: p.x - d, y: p.y - d },
        { x: p.x - d, y: p.y + d },
        { x: p.x + 2 * d, y: p.y - d },
        { x: p.x - 2 * d, y: p.y + d },
      ]);
    }
  }

  /** Where a symbol that is not in a line's row goes: by its point, or between its two curves. */
  private looseAnchor(c: SConstraint, P: Map<string, { x: number; y: number }>): Pt | null {
    const at = (id: string): Pt | null => {
      const p = P.get(id);
      if (p) return [p.x, p.y];
      const e = this.input?.sketch.entities.find((x) => x.id === id);
      if (!e) return null;
      const pts = entityPoints(e).map((q) => P.get(q)).filter((q): q is { x: number; y: number } => !!q);
      if (e.type === "circle" && pts[0]) return [pts[0].x + e.r * Math.SQRT1_2, pts[0].y + e.r * Math.SQRT1_2];
      if (!pts.length) return null;
      return [pts.reduce((a, q) => a + q.x, 0) / pts.length, pts.reduce((a, q) => a + q.y, 0) / pts.length];
    };
    switch (c.type) {
      case "fix":
      case "point_on_line":
      case "point_on_circle":
      case "point_on_curve":
      case "midpoint":
        return at(c.p);
      case "coincident":
        return at(c.a);
      case "symmetric":
      case "concentric":
      case "tangent":
      case "curvature":
      case "parallel":
      case "perpendicular":
      case "equal": {
        const a = at(c.a), b = at(c.b);
        return a && b ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] : a ?? b;
      }
      case "equal_angle": {
        const pts = [at(c.a), at(c.b)].filter((p): p is Pt => !!p);
        if (pts.length) return [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
        const alt = [at(c.c), at(c.d)].filter((p): p is Pt => !!p);
        return alt.length ? [alt.reduce((s, p) => s + p[0], 0) / alt.length, alt.reduce((s, p) => s + p[1], 0) / alt.length] : null;
      }
      case "horizontal":
      case "vertical":
        return at(c.line);
      case "h_distance":
      case "v_distance": {
        // Only alignments get here (dimensions are placed apart): between the two points.
        const a = at(c.a), b = at(c.b);
        return a && b ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] : a ?? b;
      }
      default:
        return null;
    }
  }

  private width(key: string, el: HTMLElement, text: string): number {
    const cacheKey = `${key}:${text}`;
    let w = this.widths.get(cacheKey);
    if (w == null) {
      w = el.offsetWidth || text.length * 6.6 + 12;
      this.widths.set(cacheKey, w);
    }
    return w;
  }

  private geomSvg(g: DimGeom, cls: string): string {
    const pts: string[] = [];
    const f = (n: number) => n.toFixed(1);
    for (const [a, b] of g.lines) {
      const p = this.project(a), q = this.project(b);
      pts.push(`M${f(p.x)} ${f(p.y)}L${f(q.x)} ${f(q.y)}`);
    }
    for (const arc of g.arcs) {
      const n = Math.max(8, Math.ceil(Math.abs(arc.sweep) / 0.08));
      for (let i = 0; i <= n; i++) {
        const t = arc.a0 + (arc.sweep * i) / n;
        const p = this.project([arc.c[0] + arc.r * Math.cos(t), arc.c[1] + arc.r * Math.sin(t)]);
        pts.push(`${i ? "L" : "M"}${f(p.x)} ${f(p.y)}`);
      }
    }
    const heads: string[] = [];
    for (const a of g.arrows) {
      const tip = this.project(a.tip);
      const back = this.project([a.tip[0] - a.dir[0] * this.ctx.worldPerPixel(), a.tip[1] - a.dir[1] * this.ctx.worldPerPixel()]);
      const dx = tip.x - back.x, dy = tip.y - back.y;
      const L = Math.hypot(dx, dy);
      if (!(L > 1e-6)) continue;
      const ux = dx / L, uy = dy / L;
      const bx = tip.x - ux * ARROW_LEN, by = tip.y - uy * ARROW_LEN;
      heads.push(`M${f(tip.x)} ${f(tip.y)}L${f(bx - uy * ARROW_HALF)} ${f(by + ux * ARROW_HALF)}L${f(bx + uy * ARROW_HALF)} ${f(by - ux * ARROW_HALF)}Z`);
    }
    return `<g class="${cls}"><path class="sk-dimline-stroke" d="${pts.join("")}"/><path class="sk-dimline-head" d="${heads.join("")}"/></g>`;
  }

  /** A label element, created once per key and kept while it is shown. */
  private labelEl(key: string, cls: string): HTMLElement {
    let el = this.els.get(key);
    if (el && !el.classList.contains(cls)) {
      el.remove();
      el = undefined;
    }
    if (el) return el;
    const b = document.createElement("button");
    b.type = "button";
    b.className = cls;
    if (cls !== "sk-dim-preview") this.wire(b, key);
    else b.tabIndex = -1;
    this.labels.appendChild(b);
    this.els.set(key, b);
    return b;
  }

  private wire(el: HTMLElement, key: string) {
    const indexOf = () => (el.dataset.index ? Number(el.dataset.index) : null);
    const isDim = () => el.classList.contains("sk-dim");
    el.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      const index = indexOf();
      if (e.button !== 0 || index == null) return;
      this.press = { key, index, x: e.clientX, y: e.clientY, moved: false, pointer: e.pointerId };
      el.setPointerCapture(e.pointerId);
    });
    // A right-click opens the menu without taking focus, so Esc gives it back to where it was.
    el.addEventListener("mousedown", (e) => {
      if (e.button === 2) e.preventDefault();
    });
    el.addEventListener("pointermove", (e) => {
      const p = this.press;
      if (!p || p.pointer !== e.pointerId || !isDim()) return;
      if (!p.moved && Math.hypot(e.clientX - p.x, e.clientY - p.y) < DRAG_PX) return;
      p.moved = true;
      const at = this.planePoint(e);
      if (at) this.handlers.onMoveText(p.index, at, false);
    });
    const release = (e: PointerEvent, cancelled: boolean) => {
      const p = this.press;
      if (!p || p.pointer !== e.pointerId) return;
      this.press = null;
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
      if (p.moved) {
        const at = cancelled ? null : this.planePoint(e);
        this.handlers.onMoveText(p.index, at, true);
        // The click that follows a drag must not open the editor.
        el.dataset.dragged = "1";
        setTimeout(() => delete el.dataset.dragged, 0);
      }
    };
    el.addEventListener("pointerup", (e) => release(e, false));
    el.addEventListener("pointercancel", (e) => release(e, true));
    const activate = (e: Event) => {
      e.stopPropagation();
      if (el.dataset.dragged) return;
      const index = indexOf();
      if (index == null) return;
      const m = e as MouseEvent;
      if (isDim()) this.handlers.onEdit(index, { clientX: m.clientX, clientY: m.clientY, double: e.type === "dblclick", shift: m.shiftKey || m.ctrlKey || m.metaKey });
      else this.handlers.onSelectGlyph(index);
    };
    el.addEventListener("click", activate);
    // A double-click on a value edits it whatever tool is active (plan section 2.6).
    el.addEventListener("dblclick", activate);
    el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const index = indexOf();
      if (index == null) return;
      this.handlers.onContextMenu({ kind: isDim() ? "dimension" : "glyph", index }, { x: e.clientX, y: e.clientY });
    });
    el.addEventListener("keydown", (e) => {
      const index = indexOf();
      if (index == null) return;
      if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
        e.preventDefault();
        e.stopPropagation();
        const r = el.getBoundingClientRect();
        this.handlers.onContextMenu({ kind: isDim() ? "dimension" : "glyph", index }, { x: r.left + r.width / 2, y: r.bottom });
      }
    });
    // A symbol or a value under the pointer lights up what it constrains.
    if (key.startsWith("g") || /^d\d/.test(key)) {
      el.addEventListener("pointerenter", () => {
        const index = indexOf();
        if (index != null) this.handlers.onHoverGlyph(index);
      });
      el.addEventListener("pointerleave", () => this.handlers.onHoverGlyph(null));
    }
  }
}

/** The line a symbol's row runs along, for symbols that belong at a line's middle. */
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

/** The part of segment a–b inside [0, w] × [0, h] (Liang–Barsky), or null when none is. */
export function clipSegment(a: Pt, b: Pt, w: number, h: number): [Pt, Pt] | null {
  if (![a[0], a[1], b[0], b[1]].every(Number.isFinite)) return null;
  const dx = b[0] - a[0], dy = b[1] - a[1];
  let t0 = 0, t1 = 1;
  const edges: [number, number][] = [[-dx, a[0]], [dx, w - a[0]], [-dy, a[1]], [dy, h - a[1]]];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return null;
      continue;
    }
    const t = q / p;
    if (p < 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    if (t0 > t1) return null;
  }
  return [[a[0] + t0 * dx, a[1] + t0 * dy], [a[0] + t1 * dx, a[1] + t1 * dy]];
}
