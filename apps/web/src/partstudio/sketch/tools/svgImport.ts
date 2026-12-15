/**
 * Insert SVG into a sketch (feat/sketch-depth). Reads paths, lines,
 * polylines, polygons, rectangles (rounded too), circles and ellipses, with
 * group and element transforms, and turns them into sketch geometry:
 *
 * - straight segments → lines; cubic and quadratic Béziers → control-point
 *   splines of degree 3 and 2 (exact: a clamped spline with 4 or 3 control
 *   points is that Bézier);
 * - arcs and circles → true arcs and circles where the transform keeps
 *   circles round (no skew, equal scale); otherwise an elliptical arc
 *   becomes cubic Bézier pieces (≤ 90° each), whose largest deviation is
 *   reported, and a circle or ellipse an ellipse.
 *
 * Units: the root's width/height with a unit (mm, cm, in, pt, pc, px) and
 * its viewBox set the scale; without a unit, 1 user unit is 1 CSS pixel
 * (25.4 / 96 mm), unless `unit` says user units are millimetres. SVG's y runs
 * down; the sketch's runs up, so the drawing is flipped to read the right
 * way round. Text, images, <use> and clip paths are skipped and counted.
 *
 * Pure (no DOM): a small tag reader, so the MCP server runs it under Node.
 */
import type { Sketch } from "../sketchModel";
import { Placed } from "./placed";
import type { P } from "./build";

type M = [number, number, number, number, number, number]; // a b c d e f: x' = a x + c y + e, y' = b x + d y + f
const I: M = [1, 0, 0, 1, 0, 0];
const mul = (m: M, n: M): M => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const apply = (m: M, p: P): P => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];


/** A similarity (rotation, equal scale, maybe a flip): its scale, or null. */
function similarity(m: M): number | null {
  const sx = Math.hypot(m[0], m[1]), sy = Math.hypot(m[2], m[3]);
  const dotc = m[0] * m[2] + m[1] * m[3];
  return Math.abs(sx - sy) <= 1e-9 * Math.max(sx, sy) && Math.abs(dotc) <= 1e-9 * sx * sy ? sx : null;
}

function parseTransform(src: string | undefined): M {
  let m: M = I;
  if (!src) return m;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  for (let x = re.exec(src); x; x = re.exec(src)) {
    const a = numbers(x[2]);
    let t: M = I;
    switch (x[1]) {
      case "matrix": if (a.length === 6) t = a as M; break;
      case "translate": t = [1, 0, 0, 1, a[0] ?? 0, a[1] ?? 0]; break;
      case "scale": t = [a[0] ?? 1, 0, 0, a[1] ?? a[0] ?? 1, 0, 0]; break;
      case "rotate": {
        const r = ((a[0] ?? 0) * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
        const rot: M = [c, s, -s, c, 0, 0];
        t = a.length >= 3 ? mul(mul([1, 0, 0, 1, a[1], a[2]], rot), [1, 0, 0, 1, -a[1], -a[2]]) : rot;
        break;
      }
      case "skewX": t = [1, 0, Math.tan(((a[0] ?? 0) * Math.PI) / 180), 1, 0, 0]; break;
      case "skewY": t = [1, Math.tan(((a[0] ?? 0) * Math.PI) / 180), 0, 1, 0, 0]; break;
    }
    m = mul(m, t);
  }
  return m;
}

function numbers(s: string): number[] {
  return (s.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []).map(Number);
}

const MM_PER: Record<string, number> = { mm: 1, cm: 10, in: 25.4, pt: 25.4 / 72, pc: 25.4 / 6, px: 25.4 / 96, "": 25.4 / 96 };

function length(v: string | undefined): { n: number; unit: string } | null {
  if (!v) return null;
  const m = /^\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)\s*(mm|cm|in|pt|pc|px|%)?\s*$/i.exec(v);
  return m && m[2] !== "%" ? { n: Number(m[1]), unit: (m[2] ?? "").toLowerCase() } : null;
}

// ---------------------------------------------------------------- tags

interface Tag { name: string; attrs: Record<string, string>; close: boolean; self: boolean }

function* tags(src: string): Generator<Tag> {
  const clean = src.replace(/<!--[\s\S]*?-->/g, "").replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "").replace(/<\?[\s\S]*?\?>/g, "").replace(/<!DOCTYPE[^>]*>/gi, "");
  const re = /<(\/?)([A-Za-z][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
  for (let m = re.exec(clean); m; m = re.exec(clean)) {
    const attrs: Record<string, string> = {};
    const ar = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    for (let a = ar.exec(m[3]); a; a = ar.exec(m[3])) attrs[a[1]] = a[2] ?? a[3];
    yield { name: m[2].replace(/^svg:/, ""), attrs, close: m[1] === "/", self: m[4] === "/" };
  }
}

// ---------------------------------------------------------------- path data

type Seg =
  | { k: "L"; a: P; b: P }
  | { k: "C"; p: [P, P, P, P] }
  | { k: "Q"; p: [P, P, P] }
  | { k: "A"; from: P; to: P; rx: number; ry: number; phi: number; large: boolean; sweep: boolean };

function pathSegs(d: string): { segs: Seg[][]; error?: string } {
  const toks = d.match(/[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? [];
  const subs: Seg[][] = [];
  let cur: Seg[] = [];
  let i = 0, cmd = "", pen: P = [0, 0], start: P = [0, 0], lastCtrl: P | null = null, lastCmd = "";
  const num = () => Number(toks[i++]);
  const has = () => i < toks.length && !/[A-Za-z]/.test(toks[i]);
  while (i < toks.length) {
    if (/[A-Za-z]/.test(toks[i])) cmd = toks[i++];
    else if (!cmd) return { segs: subs, error: "path data must start with a command" };
    const rel = cmd === cmd.toLowerCase();
    const R = (p: P): P => (rel ? [pen[0] + p[0], pen[1] + p[1]] : p);
    const C = cmd.toUpperCase();
    if (C === "Z") {
      if (Math.hypot(pen[0] - start[0], pen[1] - start[1]) > 0) cur.push({ k: "L", a: pen, b: start });
      pen = start;
      if (cur.length) subs.push(cur);
      cur = [];
      lastCmd = "Z";
      continue;
    }
    if (!has()) return { segs: subs, error: `command ${cmd} has no numbers` };
    do {
      switch (C) {
        case "M": {
          if (cur.length) subs.push(cur);
          cur = [];
          pen = R([num(), num()]);
          start = pen;
          cmd = rel ? "l" : "L";
          break;
        }
        case "L": { const b = R([num(), num()]); cur.push({ k: "L", a: pen, b }); pen = b; break; }
        case "H": { const x = num(); const b: P = [rel ? pen[0] + x : x, pen[1]]; cur.push({ k: "L", a: pen, b }); pen = b; break; }
        case "V": { const y = num(); const b: P = [pen[0], rel ? pen[1] + y : y]; cur.push({ k: "L", a: pen, b }); pen = b; break; }
        case "C": { const p1 = R([num(), num()]), p2 = R([num(), num()]), p3 = R([num(), num()]); cur.push({ k: "C", p: [pen, p1, p2, p3] }); lastCtrl = p2; pen = p3; break; }
        case "S": {
          const p1: P = lastCtrl && /[CS]/i.test(lastCmd) ? [2 * pen[0] - lastCtrl[0], 2 * pen[1] - lastCtrl[1]] : pen;
          const p2 = R([num(), num()]), p3 = R([num(), num()]);
          cur.push({ k: "C", p: [pen, p1, p2, p3] });
          lastCtrl = p2;
          pen = p3;
          break;
        }
        case "Q": { const p1 = R([num(), num()]), p2 = R([num(), num()]); cur.push({ k: "Q", p: [pen, p1, p2] }); lastCtrl = p1; pen = p2; break; }
        case "T": {
          const p1: P = lastCtrl && /[QT]/i.test(lastCmd) ? [2 * pen[0] - lastCtrl[0], 2 * pen[1] - lastCtrl[1]] : pen;
          const p2 = R([num(), num()]);
          cur.push({ k: "Q", p: [pen, p1, p2] });
          lastCtrl = p1;
          pen = p2;
          break;
        }
        case "A": {
          const rx = Math.abs(num()), ry = Math.abs(num()), phi = num(), large = num() !== 0, sweep = num() !== 0;
          const to = R([num(), num()]);
          if (rx === 0 || ry === 0) cur.push({ k: "L", a: pen, b: to });
          else cur.push({ k: "A", from: pen, to, rx, ry, phi, large, sweep });
          pen = to;
          break;
        }
        default:
          return { segs: subs, error: `unknown path command ${cmd}` };
      }
      if (!/[CSQT]/.test(C)) lastCtrl = null;
      lastCmd = C;
    } while (has());
  }
  if (cur.length) subs.push(cur);
  return { segs: subs };
}

/** SVG arc endpoint form → centre form (SVG 1.1 F.6.5): centre, radii (scaled up if too small), start angle and sweep, radians. */
function arcCentre(s: Extract<Seg, { k: "A" }>): { c: P; rx: number; ry: number; phi: number; t1: number; dt: number } {
  const phi = (s.phi * Math.PI) / 180, cp = Math.cos(phi), sp = Math.sin(phi);
  const dx = (s.from[0] - s.to[0]) / 2, dy = (s.from[1] - s.to[1]) / 2;
  const x1 = cp * dx + sp * dy, y1 = -sp * dx + cp * dy;
  let rx = s.rx, ry = s.ry;
  const lam = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (lam > 1) [rx, ry] = [rx * Math.sqrt(lam), ry * Math.sqrt(lam)];
  const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
  const den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
  const co = (s.large === s.sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / den));
  const cx1 = (co * rx * y1) / ry, cy1 = (-co * ry * x1) / rx;
  const c: P = [cp * cx1 - sp * cy1 + (s.from[0] + s.to[0]) / 2, sp * cx1 + cp * cy1 + (s.from[1] + s.to[1]) / 2];
  const ang = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const t1 = ang(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry);
  let dt = ang((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry);
  if (!s.sweep && dt > 0) dt -= 2 * Math.PI;
  else if (s.sweep && dt < 0) dt += 2 * Math.PI;
  return { c, rx, ry, phi, t1, dt };
}

/** Cubic Bézier pieces (≤ 90°) of an elliptical arc, in its own (user) space, and the radial error of that fit relative to the radius. */
function arcBeziers(a: { c: P; rx: number; ry: number; phi: number; t1: number; dt: number }): { pieces: [P, P, P, P][]; relError: number } {
  const n = Math.max(1, Math.ceil(Math.abs(a.dt) / (Math.PI / 2) - 1e-9));
  const d = a.dt / n;
  const k = (4 / 3) * Math.tan(d / 4);
  const cp = Math.cos(a.phi), sp = Math.sin(a.phi);
  const E = (t: number): P => [a.c[0] + a.rx * Math.cos(t) * cp - a.ry * Math.sin(t) * sp, a.c[1] + a.rx * Math.cos(t) * sp + a.ry * Math.sin(t) * cp];
  const dE = (t: number): P => [-a.rx * Math.sin(t) * cp - a.ry * Math.cos(t) * sp, -a.rx * Math.sin(t) * sp + a.ry * Math.cos(t) * cp];
  const pieces: [P, P, P, P][] = [];
  for (let i = 0; i < n; i++) {
    const t0 = a.t1 + i * d, t1 = t0 + d;
    const p0 = E(t0), p3 = E(t1), d0 = dE(t0), d1 = dE(t1);
    pieces.push([p0, [p0[0] + k * d0[0], p0[1] + k * d0[1]], [p3[0] - k * d1[0], p3[1] - k * d1[1]], p3]);
  }
  // The classic bound for a circular piece of angle d: (h⁶ ≈) 4/27·sin⁶(d/4)/cos²(d/4).
  const s4 = Math.sin(Math.abs(d) / 4), c4 = Math.cos(d / 4);
  return { pieces, relError: (4 / 27) * (s4 ** 6) / (c4 * c4) };
}

// ---------------------------------------------------------------- import

export interface SvgImportOptions {
  /** Where to put the drawing: its box's centre (default) or bottom-left corner, in sketch mm. */
  at?: P;
  anchor?: "center" | "bottom_left";
  /** Scale it so its box is this wide (mm), keeping its proportions. */
  width?: number;
  /** User units without a unit on the root: CSS pixels (default) or millimetres. */
  unit?: "px" | "mm";
  /** Pin the geometry where it lands (default true). */
  pin?: boolean;
}

export interface SvgImportReport {
  entities: Record<string, number>;
  skipped: Record<string, number>;
  /** mm per SVG user unit, after any `width` fit. */
  scale: number;
  size: [number, number];
  /** Largest distance from a true elliptical arc to the Bézier pieces it became, mm (0 when every arc stayed an arc). */
  arcDeviation: number;
  warnings: string[];
}

export type SvgImport = { ok: true; sketch: Sketch; made: string[]; report: SvgImportReport } | { ok: false; error: string };

const SKIP = new Set(["text", "tspan", "image", "use", "clipPath", "mask", "pattern", "filter", "linearGradient", "radialGradient", "marker", "symbol", "style", "script", "foreignObject", "title", "desc", "metadata"]);

export function importSvg(base: Sketch, svg: string, o: SvgImportOptions = {}): SvgImport {
  if (!/<svg[\s>]/i.test(svg)) return { ok: false, error: "That is not SVG: there is no <svg> element." };
  type Shape = { segs: Seg[][]; m: M } | { circle: { c: P; rx: number; ry: number }; m: M };
  const shapes: Shape[] = [];
  const skipped: Record<string, number> = {};
  const warnings: string[] = [];
  const stack: { m: M; name: string; hidden: boolean }[] = [];
  let root: M = I;
  let skipDepth = 0;
  const hiddenStyle = (a: Record<string, string>) => a.display === "none" || /display\s*:\s*none/.test(a.style ?? "") || a.visibility === "hidden";
  for (const t of tags(svg)) {
    if (t.close) {
      const top = stack.pop();
      if (top && (SKIP.has(top.name) || top.name === "defs")) skipDepth = Math.max(0, skipDepth - 1);
      continue;
    }
    const parent = stack.length ? stack[stack.length - 1] : { m: I, hidden: false, name: "" };
    if (t.name === "svg" && !stack.length) {
      const vb = t.attrs.viewBox ? numbers(t.attrs.viewBox) : null;
      const w = length(t.attrs.width), h = length(t.attrs.height);
      let k = o.unit === "mm" ? 1 : MM_PER.px;
      let sx = k, sy = k, tx = 0, ty = 0;
      if (vb && vb.length === 4 && vb[2] > 0 && vb[3] > 0) {
        if (w && w.unit) sx = (w.n * MM_PER[w.unit]) / vb[2];
        else if (w) sx = (w.n * k) / vb[2];
        if (h && h.unit) sy = (h.n * MM_PER[h.unit]) / vb[3];
        else if (h) sy = (h.n * k) / vb[3];
        else sy = sx;
        if (!w && h) sx = sy;
        if (!w && !h) sx = sy = k;
        tx = -vb[0];
        ty = -vb[1];
      } else if (w && w.unit) {
        k = MM_PER[w.unit];
        sx = sy = k;
      }
      if (Math.abs(sx - sy) > 1e-9 * Math.max(sx, sy)) warnings.push("The width and height scale the drawing unequally (preserveAspectRatio is not applied).");
      // Flip y so the drawing reads the right way up on the sketch plane.
      root = mul([sx, 0, 0, -sy, 0, 0], [1, 0, 0, 1, tx, ty]);
      stack.push({ m: root, name: "svg", hidden: false });
      continue;
    }
    const m = mul(parent.m, parseTransform(t.attrs.transform));
    const hidden = parent.hidden || hiddenStyle(t.attrs);
    if (SKIP.has(t.name) || t.name === "defs") {
      if (SKIP.has(t.name)) skipped[t.name] = (skipped[t.name] ?? 0) + 1;
      if (!t.self) {
        stack.push({ m, name: t.name, hidden: true });
        skipDepth++;
      }
      continue;
    }
    if (!t.self) stack.push({ m, name: t.name, hidden });
    if (skipDepth || hidden) continue;
    const a = t.attrs;
    const f = (k: string, d = 0) => (a[k] != null && a[k] !== "" ? Number.parseFloat(a[k]) : d);
    let d: string | null = null;
    switch (t.name) {
      case "path": d = a.d ?? ""; break;
      case "line": d = `M${f("x1")},${f("y1")} L${f("x2")},${f("y2")}`; break;
      case "polyline":
      case "polygon": {
        const n = numbers(a.points ?? "");
        if (n.length >= 4) d = `M${n.slice(0, 2).join(",")} L${n.slice(2).join(" ")}${t.name === "polygon" ? " Z" : ""}`;
        break;
      }
      case "rect": {
        const x = f("x"), y = f("y"), w = f("width"), h = f("height");
        if (!(w > 0 && h > 0)) break;
        let rx = a.rx != null ? f("rx") : a.ry != null ? f("ry") : 0;
        let ry = a.ry != null ? f("ry") : rx;
        rx = Math.min(rx, w / 2);
        ry = Math.min(ry, h / 2);
        d = rx > 0 && ry > 0
          ? `M${x + rx},${y} H${x + w - rx} A${rx},${ry} 0 0 1 ${x + w},${y + ry} V${y + h - ry} A${rx},${ry} 0 0 1 ${x + w - rx},${y + h} H${x + rx} A${rx},${ry} 0 0 1 ${x},${y + h - ry} V${y + ry} A${rx},${ry} 0 0 1 ${x + rx},${y} Z`
          : `M${x},${y} H${x + w} V${y + h} H${x} Z`;
        break;
      }
      case "circle": if (f("r") > 0) shapes.push({ circle: { c: [f("cx"), f("cy")], rx: f("r"), ry: f("r") }, m }); break;
      case "ellipse": if (f("rx") > 0 && f("ry") > 0) shapes.push({ circle: { c: [f("cx"), f("cy")], rx: f("rx"), ry: f("ry") }, m }); break;
      case "g": case "a": case "svg": case "switch": break;
      default: skipped[t.name] = (skipped[t.name] ?? 0) + 1;
    }
    if (d != null) {
      const p = pathSegs(d);
      if (p.error) warnings.push(`A ${t.name} was cut short: ${p.error}.`);
      if (p.segs.length) shapes.push({ segs: p.segs, m });
    }
  }
  if (!shapes.length) return { ok: false, error: `The SVG has no geometry to import${Object.keys(skipped).length ? ` (skipped: ${Object.entries(skipped).map(([k, v]) => `${v} ${k}`).join(", ")})` : ""}.` };

  // The box of everything (from end and control points), for placing and fitting.
  const all: P[] = [];
  for (const s of shapes) {
    if ("circle" in s) {
      const { c, rx, ry } = s.circle;
      for (const q of [[c[0] - rx, c[1] - ry], [c[0] + rx, c[1] + ry], [c[0] - rx, c[1] + ry], [c[0] + rx, c[1] - ry]] as P[]) all.push(apply(s.m, q));
    } else for (const sub of s.segs) for (const g of sub) {
      if (g.k === "L") all.push(apply(s.m, g.a), apply(s.m, g.b));
      else if (g.k === "A") {
        const ac = arcCentre(g);
        for (let i = 0; i <= 16; i++) {
          const t = ac.t1 + (ac.dt * i) / 16;
          all.push(apply(s.m, [ac.c[0] + ac.rx * Math.cos(t) * Math.cos(ac.phi) - ac.ry * Math.sin(t) * Math.sin(ac.phi), ac.c[1] + ac.rx * Math.cos(t) * Math.sin(ac.phi) + ac.ry * Math.sin(t) * Math.cos(ac.phi)]));
        }
      } else for (const q of g.p) all.push(apply(s.m, q));
    }
  }
  const xs = all.map((p) => p[0]), ys = all.map((p) => p[1]);
  const box = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
  const bw = box.x1 - box.x0, bh = box.y1 - box.y0;
  const fit = o.width != null ? (bw > 0 ? o.width / bw : 1) : 1;
  const at = o.at ?? [0, 0];
  const ref: P = o.anchor === "bottom_left" ? [box.x0, box.y0] : [(box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2];
  const place: M = mul([fit, 0, 0, fit, at[0] - ref[0] * fit, at[1] - ref[1] * fit], I);
  const size = Math.hypot(bw, bh) * fit;
  const pl = new Placed(base, { pin: o.pin ?? true, merge: Math.max(1e-7, size * 1e-7) });
  const counts: Record<string, number> = {};
  const bump = (k: string, id: string | null) => {
    if (id) counts[k] = (counts[k] ?? 0) + 1;
  };
  let arcDev = 0;
  for (const s of shapes) {
    const m = mul(place, s.m);
    const sim = similarity(m);
    if ("circle" in s) {
      const { c, rx, ry } = s.circle;
      const cc = apply(m, c);
      if (sim != null && Math.abs(rx - ry) <= 1e-12 * rx) bump("circle", pl.circle(cc, rx * sim));
      else {
        // The image of an ellipse under the linear part: its axes from the 2×2 SVD.
        const { major, minor } = ellipseAxes(m, rx, ry);
        bump("ellipse", pl.ellipse(cc, major, Math.hypot(...minor) / Math.hypot(...major)));
      }
      continue;
    }
    for (const sub of s.segs) {
      for (const g of sub) {
        if (g.k === "L") bump("line", pl.line(apply(m, g.a), apply(m, g.b)));
        else if (g.k === "C") bump("spline", pl.spline(g.p.map((q) => apply(m, q)), { interpolate: false, degree: 3 }));
        else if (g.k === "Q") bump("spline", pl.spline(g.p.map((q) => apply(m, q)), { interpolate: false, degree: 2 }));
        else {
          const ac = arcCentre(g);
          if (sim != null && Math.abs(ac.rx - ac.ry) <= 1e-9 * ac.rx) {
            // A true arc: its centre and ends mapped; the turn flips with a mirror (the y flip is one).
            const c2 = apply(m, ac.c);
            const det = m[0] * m[3] - m[1] * m[2];
            const p0 = apply(m, g.from);
            const from = Math.atan2(p0[1] - c2[1], p0[0] - c2[0]);
            bump("arc", pl.arc(c2, ac.rx * sim, from, det < 0 ? -ac.dt : ac.dt));
          } else {
            const bz = arcBeziers(ac);
            const scaleMax = Math.max(Math.hypot(m[0], m[1]), Math.hypot(m[2], m[3]));
            arcDev = Math.max(arcDev, bz.relError * Math.max(ac.rx, ac.ry) * scaleMax);
            for (const pc of bz.pieces) bump("spline", pl.spline(pc.map((q) => apply(m, q)), { interpolate: false, degree: 3 }));
          }
        }
      }
    }
  }
  const made = pl.made;
  if (!made.length) return { ok: false, error: "Everything in the SVG was too small to draw." };
  const scale = Math.hypot(place[0], place[1]) * Math.hypot(root[0], root[1]);
  return { ok: true, sketch: pl.done(), made, report: { entities: counts, skipped, scale, size: [bw * fit, bh * fit], arcDeviation: arcDev, warnings } };
}

/** The axes of the ellipse (rx, ry about the origin, axis-aligned) under the linear part of `m`. */
function ellipseAxes(m: M, rx: number, ry: number): { major: P; minor: P } {
  // A = L · diag(rx, ry); its singular vectors scaled by the singular values are the axes.
  const a = m[0] * rx, b = m[2] * ry, c = m[1] * rx, d = m[3] * ry;
  const E = (a + d) / 2, F = (a - d) / 2, G = (c + b) / 2, H = (c - b) / 2;
  const Q = Math.hypot(E, H), R = Math.hypot(F, G);
  const s1 = Q + R, s2 = Math.abs(Q - R);
  const a1 = Math.atan2(G, F), a2 = Math.atan2(H, E);
  const theta = (a2 + a1) / 2;
  const u: P = [Math.cos(theta), Math.sin(theta)];
  return { major: [u[0] * s1, u[1] * s1], minor: [-u[1] * s2, u[0] * s2] };
}

