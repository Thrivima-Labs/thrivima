/**
 * Path helpers for CAD glyphs: shape builders that emit SVG path data on the
 * 24 px grid, and a path measurer. Dashed glyph parts need their length so the
 * dash pattern can be fitted to start and end on a dash at every icon size.
 */

/** Rounds away float noise so generated path data stays short and stable. */
const f = (v: number) => String(Math.round(v * 1000) / 1000);

/** A full circle as one closed subpath. */
/* @__NO_SIDE_EFFECTS__ */
export function circle(cx: number, cy: number, r: number): string {
  return ellipse(cx, cy, r, r);
}

/** A full axis-aligned ellipse as one closed subpath; iso circles are ellipses with ry = rx / 2. */
/* @__NO_SIDE_EFFECTS__ */
export function ellipse(cx: number, cy: number, rx: number, ry: number): string {
  return `M${f(cx - rx)} ${f(cy)}a${f(rx)} ${f(ry)} 0 1 0 ${f(2 * rx)} 0a${f(rx)} ${f(ry)} 0 1 0 ${f(-2 * rx)} 0z`;
}

/** A rectangle with Lucide's 2 px corner radius by default. */
/* @__NO_SIDE_EFFECTS__ */
export function rect(x: number, y: number, w: number, h: number, r = 2): string {
  const k = Math.max(0, Math.min(r, w / 2, h / 2));
  if (!k) return `M${f(x)} ${f(y)}h${f(w)}v${f(h)}h${f(-w)}z`;
  return (
    `M${f(x + k)} ${f(y)}h${f(w - 2 * k)}a${f(k)} ${f(k)} 0 0 1 ${f(k)} ${f(k)}v${f(h - 2 * k)}` +
    `a${f(k)} ${f(k)} 0 0 1 ${f(-k)} ${f(k)}h${f(2 * k - w)}a${f(k)} ${f(k)} 0 0 1 ${f(-k)} ${f(-k)}v${f(2 * k - h)}` +
    `a${f(k)} ${f(k)} 0 0 1 ${f(k)} ${f(-k)}z`
  );
}

/** A polyline through the given points; `close` joins the last point back to the first. */
/* @__NO_SIDE_EFFECTS__ */
export function poly(points: readonly (readonly [number, number])[], close = false): string {
  return points.map(([x, y], i) => `${i ? "L" : "M"}${f(x)} ${f(y)}`).join("") + (close ? "z" : "");
}

/** An arrowhead (two strokes meeting at the tip) for a shaft that arrives travelling along (dx, dy). */
/* @__NO_SIDE_EFFECTS__ */
export function arrowHead(tipX: number, tipY: number, dx: number, dy: number, size = 3): string {
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  // Wings at 45 degrees either side of the shaft, Lucide's arrow angle; `size` is each wing's run along the shaft.
  const a: [number, number] = [tipX - size * (ux + uy), tipY - size * (uy - ux)];
  const b: [number, number] = [tipX - size * (ux - uy), tipY - size * (uy + ux)];
  return poly([a, [tipX, tipY], b]);
}

/** A straight arrow from (x1, y1) to (x2, y2): shaft and head as two subpaths. */
/* @__NO_SIDE_EFFECTS__ */
export function arrow(x1: number, y1: number, x2: number, y2: number, size = 3): string {
  return poly([[x1, y1], [x2, y2]]) + arrowHead(x2, y2, x2 - x1, y2 - y1, size);
}

/** A double-headed straight arrow from (x1, y1) to (x2, y2): shaft and both heads. */
/* @__NO_SIDE_EFFECTS__ */
export function doubleArrow(x1: number, y1: number, x2: number, y2: number, size = 3): string {
  return poly([[x1, y1], [x2, y2]]) + arrowHead(x2, y2, x2 - x1, y2 - y1, size) + arrowHead(x1, y1, x1 - x2, y1 - y2, size);
}

/** The point at `deg` degrees on a circle; screen coordinates, so angles grow clockwise (0 is east, 90 is south). */
/* @__NO_SIDE_EFFECTS__ */
export function onCircle(cx: number, cy: number, r: number, deg: number): [number, number] {
  const t = (deg * Math.PI) / 180;
  return [cx + r * Math.cos(t), cy + r * Math.sin(t)];
}

/** A circular arc from `fromDeg` to `toDeg` (clockwise when toDeg is larger), one subpath. */
/* @__NO_SIDE_EFFECTS__ */
export function arc(cx: number, cy: number, r: number, fromDeg: number, toDeg: number): string {
  const [x0, y0] = onCircle(cx, cy, r, fromDeg);
  const [x1, y1] = onCircle(cx, cy, r, toDeg);
  const sweep = toDeg > fromDeg ? 1 : 0;
  const large = Math.abs(toDeg - fromDeg) > 180 ? 1 : 0;
  return `M${f(x0)} ${f(y0)}A${f(r)} ${f(r)} 0 ${large} ${sweep} ${f(x1)} ${f(y1)}`;
}

/** An arc with a head at its end (`heads: 2` puts one at the start too): rotation arrows. */
/* @__NO_SIDE_EFFECTS__ */
export function arcArrow(cx: number, cy: number, r: number, fromDeg: number, toDeg: number, size = 2.5, heads: 1 | 2 = 1): string {
  const dir = toDeg > fromDeg ? 1 : -1;
  const tangent = (deg: number, s: number): [number, number] => {
    const t = (deg * Math.PI) / 180;
    return [-Math.sin(t) * s, Math.cos(t) * s];
  };
  const [x1, y1] = onCircle(cx, cy, r, toDeg);
  const [dx1, dy1] = tangent(toDeg, dir);
  let d = arc(cx, cy, r, fromDeg, toDeg) + arrowHead(x1, y1, dx1, dy1, size);
  if (heads === 2) {
    const [x0, y0] = onCircle(cx, cy, r, fromDeg);
    const [dx0, dy0] = tangent(fromDeg, -dir);
    d += arrowHead(x0, y0, dx0, dy0, size);
  }
  return d;
}

/**
 * The GraphiCAD iso projection: x runs right and down at 2:1, y left and down
 * at 2:1, z straight up. A box of a by b by h whose top back corner is at
 * (tx, ty) on the grid; `outline` is its silhouette, `edges` the three inner
 * edges, `top` the top face, `front` the two side faces (front left, front right).
 */
/* @__NO_SIDE_EFFECTS__ */
export function isoBox(tx: number, ty: number, a: number, b: number, h: number) {
  const T: [number, number] = [tx, ty];
  const RT: [number, number] = [tx + a, ty + a / 2];
  const FT: [number, number] = [tx + a - b, ty + (a + b) / 2];
  const LT: [number, number] = [tx - b, ty + b / 2];
  const RB: [number, number] = [RT[0], RT[1] + h];
  const FB: [number, number] = [FT[0], FT[1] + h];
  const LB: [number, number] = [LT[0], LT[1] + h];
  return {
    outline: poly([T, RT, RB, FB, LB, LT], true),
    edges: poly([LT, FT, RT]) + poly([FT, FB]),
    top: poly([T, RT, FT, LT], true),
    front: [poly([LT, FT, FB, LB], true), poly([FT, RT, RB, FB], true)] as const,
    points: { T, RT, FT, LT, RB, FB, LB },
  };
}

// ---------------------------------------------------------------- measuring

const ARITY: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
const NUMBER = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/;

interface Segment {
  cmd: string;
  args: number[];
}

/** Splits path data into commands with their numeric arguments (arc flags may be packed, as in "a2 2 0 011 1"). */
export function parsePath(d: string): Segment[] {
  const out: Segment[] = [];
  let i = 0;
  let cmd = "";
  const skip = () => {
    while (i < d.length && (d[i] === "," || d[i] === " " || d[i] === "\n" || d[i] === "\t" || d[i] === "\r")) i++;
  };
  const num = () => {
    skip();
    const m = NUMBER.exec(d.slice(i));
    if (!m) throw new Error(`Bad path data at ${i}: ${d}`);
    i += m[0].length;
    return parseFloat(m[0]);
  };
  const flag = () => {
    skip();
    const c = d[i++];
    if (c !== "0" && c !== "1") throw new Error(`Bad arc flag at ${i - 1}: ${d}`);
    return c === "1" ? 1 : 0;
  };
  for (;;) {
    skip();
    if (i >= d.length) break;
    if (/[a-zA-Z]/.test(d[i])) {
      cmd = d[i++];
      if (!(cmd.toUpperCase() in ARITY)) throw new Error(`Unknown path command ${cmd}: ${d}`);
      if (cmd === "Z" || cmd === "z") {
        out.push({ cmd, args: [] });
        continue;
      }
    } else if (!cmd || cmd === "Z" || cmd === "z") {
      throw new Error(`Path data must start with a command: ${d}`);
    }
    const upper = cmd.toUpperCase();
    const args = upper === "A" ? [num(), num(), num(), flag(), flag(), num(), num()] : Array.from({ length: ARITY[upper] }, num);
    out.push({ cmd, args });
    // Coordinates after a moveto are implicit linetos.
    if (cmd === "M") cmd = "L";
    else if (cmd === "m") cmd = "l";
  }
  return out;
}

type Pt = [number, number];
const dist = (a: Pt, b: Pt) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const STEPS = 48;

function sampled(fn: (t: number) => Pt, visit?: (p: Pt) => void): number {
  let len = 0;
  let prev = fn(0);
  for (let s = 1; s <= STEPS; s++) {
    const p = fn(s / STEPS);
    visit?.(p);
    len += dist(prev, p);
    prev = p;
  }
  return len;
}

/** Arc length of an SVG elliptical arc, via the endpoint-to-centre conversion of SVG 1.1 appendix F.6.5. */
function arcLength(p0: Pt, rxIn: number, ryIn: number, rotDeg: number, large: number, sweep: number, p1: Pt, visit?: (p: Pt) => void): number {
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (!rx || !ry) return dist(p0, p1);
  if (p0[0] === p1[0] && p0[1] === p1[1]) return 0;
  const phi = (rotDeg * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const dx = (p0[0] - p1[0]) / 2;
  const dy = (p0[1] - p1[1]) / 2;
  const x1 = cos * dx + sin * dy;
  const y1 = -sin * dx + cos * dy;
  const lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (lambda > 1) {
    rx *= Math.sqrt(lambda);
    ry *= Math.sqrt(lambda);
  }
  const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
  const den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
  const coef = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / den));
  const cx1 = (coef * rx * y1) / ry;
  const cy1 = (-coef * ry * x1) / rx;
  const angle = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const theta1 = angle(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry);
  let delta = angle((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry);
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  else if (sweep && delta < 0) delta += 2 * Math.PI;
  const cx = cos * cx1 - sin * cy1 + (p0[0] + p1[0]) / 2;
  const cy = sin * cx1 + cos * cy1 + (p0[1] + p1[1]) / 2;
  return sampled((t) => {
    const a = theta1 + delta * t;
    const x = rx * Math.cos(a);
    const y = ry * Math.sin(a);
    return [cx + cos * x - sin * y, cy + sin * x + cos * y];
  }, visit);
}

export interface PathMeasure {
  /** Total length in user units (curves and arcs are sampled; error well under 0.1 %). */
  length: number;
  /** Extent of the path itself, strokes excluded: [minX, minY, maxX, maxY]. */
  box: [number, number, number, number];
  /** True when the path ends with a closepath, so a dash pattern must wrap seamlessly. */
  closed: boolean;
  /** Number of subpaths; a dashed glyph part should have exactly one. */
  subpaths: number;
}

/** Measures path data the way a browser strokes it: closepath segments included. */
export function measurePath(d: string): PathMeasure {
  let length = 0;
  let closed = false;
  let subpaths = 0;
  let cur: Pt = [0, 0];
  let start: Pt = [0, 0];
  // The previous segment's second control point, for S and T reflection.
  let lastCubic: Pt | null = null;
  let lastQuad: Pt | null = null;
  const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  const visit = (p: Pt) => {
    box[0] = Math.min(box[0], p[0]);
    box[1] = Math.min(box[1], p[1]);
    box[2] = Math.max(box[2], p[0]);
    box[3] = Math.max(box[3], p[1]);
  };
  for (const { cmd, args } of parsePath(d)) {
    const rel = cmd === cmd.toLowerCase();
    const at = (x: number, y: number): Pt => (rel ? [cur[0] + x, cur[1] + y] : [x, y]);
    const C = cmd.toUpperCase();
    let nextCubic: Pt | null = null;
    let nextQuad: Pt | null = null;
    switch (C) {
      case "M":
        cur = at(args[0], args[1]);
        visit(cur);
        start = cur;
        subpaths++;
        closed = false;
        break;
      case "L": {
        const p = at(args[0], args[1]);
        visit(p);
        length += dist(cur, p);
        cur = p;
        closed = false;
        break;
      }
      case "H": {
        const p: Pt = [rel ? cur[0] + args[0] : args[0], cur[1]];
        visit(p);
        length += dist(cur, p);
        cur = p;
        closed = false;
        break;
      }
      case "V": {
        const p: Pt = [cur[0], rel ? cur[1] + args[0] : args[0]];
        visit(p);
        length += dist(cur, p);
        cur = p;
        closed = false;
        break;
      }
      case "Z":
        length += dist(cur, start);
        cur = start;
        closed = true;
        break;
      case "C":
      case "S": {
        const c1: Pt = C === "C" ? at(args[0], args[1]) : lastCubic ? [2 * cur[0] - lastCubic[0], 2 * cur[1] - lastCubic[1]] : cur;
        const c2 = C === "C" ? at(args[2], args[3]) : at(args[0], args[1]);
        const p = C === "C" ? at(args[4], args[5]) : at(args[2], args[3]);
        const p0 = cur;
        length += sampled((t) => {
          const u = 1 - t;
          return [
            u * u * u * p0[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * p[0],
            u * u * u * p0[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * p[1],
          ];
        }, visit);
        nextCubic = c2;
        cur = p;
        closed = false;
        break;
      }
      case "Q":
      case "T": {
        const c: Pt = C === "Q" ? at(args[0], args[1]) : lastQuad ? [2 * cur[0] - lastQuad[0], 2 * cur[1] - lastQuad[1]] : cur;
        const p = C === "Q" ? at(args[2], args[3]) : at(args[0], args[1]);
        const p0 = cur;
        length += sampled((t) => {
          const u = 1 - t;
          return [u * u * p0[0] + 2 * u * t * c[0] + t * t * p[0], u * u * p0[1] + 2 * u * t * c[1] + t * t * p[1]];
        }, visit);
        nextQuad = c;
        cur = p;
        closed = false;
        break;
      }
      case "A": {
        const p = at(args[5], args[6]);
        length += arcLength(cur, args[0], args[1], args[2], args[3], args[4], p, visit);
        visit(p);
        cur = p;
        closed = false;
        break;
      }
    }
    lastCubic = nextCubic;
    lastQuad = nextQuad;
  }
  return { length, closed, subpaths, box };
}

/**
 * A dash pattern for a stroke of width `stroke` (user units) along a path of
 * `length`. Dashes use round caps, so each visible dash is `0.4 + 1` strokes
 * long and each gap at least `1.9 - 1` strokes. Open paths start and end on a
 * dash (the end points of removed material stay visible); closed paths wrap
 * seamlessly. Returns null when the path is too short to dash.
 */
export function fitDashes(length: number, closed: boolean, stroke: number): [number, number] | null {
  if (!(length > 0) || !(stroke > 0)) return null;
  const dash = 0.4 * stroke;
  const period = 2.3 * stroke;
  if (closed) {
    const n = Math.floor(length / period);
    if (n < 2) return null;
    const p = length / n;
    return [round(dash), round(p - dash)];
  }
  const n = Math.floor((length - dash) / period);
  if (n < 1) return null;
  const p = (length - dash) / n;
  return [round(dash), round(p - dash)];
}

const round = (v: number) => Math.round(v * 1000) / 1000;
