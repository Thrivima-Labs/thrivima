/**
 * The five-axis CNC slide's workpiece and program, free of three.js so it can
 * be tested: aluminium stock with the part inside it, and a toolpath that
 * roughs the stock away in z-levels, finishes the walls while the table tilts
 * and turns, then drills the holes. Millimetres, part-local: y up from the
 * table, the part centred on x = z = 0.
 */

export type P3 = [number, number, number];

export const STOCK = { x: 84, y: 50, z: 64 } as const;
export const PART = {
  base: { x: 80, z: 60, top: 14, r: 4 },
  body: { x: 48, z: 40, top: 34, r: 6 },
  boss: { r: 13, top: 46, bore: 6 },
  /** Ø6 holes through the base, (x, z). */
  holes: [[-30, -20], [30, -20], [-30, 20], [30, 20]] as readonly (readonly [number, number])[],
  hole: 3,
} as const;
/** A Ø8 flat end mill. */
export const TOOL_R = 4;
/** Z-level roughing depths, top down; the last is the base's top. */
export const LAYERS = [44, 38, 30, 22, 14] as const;
/** Above everything: rapid moves travel here. */
export const CLEAR = 56;
/** Seconds of each phase: a time-lapse, not a real feed rate. */
export const PHASES = { rough: 2.2, finish: 1.2, drill: 0.8 } as const;

/** Signed distance (x, z) to a rounded rectangle centred on the origin: negative inside. */
function roundedRect(x: number, z: number, w: number, d: number, r: number): number {
  const qx = Math.abs(x) - (w / 2 - r);
  const qz = Math.abs(z) - (d / 2 - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qz), 0) - r;
}

/**
 * Distance from (x, z) to the part's material at height y and above: the
 * sections only shrink upward (base, body, boss), so the section at y is the
 * widest a tool standing at y can meet.
 */
export function clearance(x: number, z: number, y: number): number {
  if (y >= PART.boss.top) return Infinity;
  if (y >= PART.body.top) return Math.hypot(x, z) - PART.boss.r;
  if (y >= PART.base.top) return roundedRect(x, z, PART.body.x, PART.body.z, PART.body.r);
  return roundedRect(x, z, PART.base.x, PART.base.z, PART.base.r);
}

export type Phase = "rough" | "finish" | "drill" | "home";

export interface Waypoint {
  /** Tool tip, part-local. */
  p: P3;
  /** Seconds from the program's start. */
  t: number;
  phase: Phase;
  /** Roughing layer index, or −1. */
  layer: number;
  /** Feeding in material (not a rapid move). */
  cut: boolean;
  /** Drilling: the hole this plunge finishes, or −1. */
  hole: number;
}

export interface Program {
  points: Waypoint[];
  duration: number;
  start: Record<Exclude<Phase, "home">, number>;
}

/** Half-width of the band a row at z must skip at layer y, or 0 when the row is clear. */
function skip(z: number, y: number): number {
  if (clearance(0, z, y) >= TOOL_R) return 0;
  let lo = 0;
  let hi: number = STOCK.x;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (clearance(mid, z, y) < TOOL_R) lo = mid;
    else hi = mid;
  }
  return hi;
}

/** Points around an offset rounded rectangle (the tool's centre path round a wall), anticlockwise from +x. */
function loop(w: number, d: number, r: number, y: number, n = 48): P3[] {
  const pts: P3[] = [];
  const cx = w / 2 - r;
  const cz = d / 2 - r;
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * 2;
    // Each point sits on the arc of its quadrant's corner; consecutive points in different quadrants make the straight sides.
    const qx = a < Math.PI / 2 || a >= (3 * Math.PI) / 2 ? 1 : -1;
    const qz = a < Math.PI ? 1 : -1;
    pts.push([qx * cx + r * Math.cos(a), y, qz * cz + r * Math.sin(a)]);
  }
  pts.push(pts[0]);
  return pts;
}

export function program(): Program {
  type Raw = Omit<Waypoint, "t">;
  const raw: Raw[] = [];
  const add = (p: P3, phase: Phase, cut: boolean, layer = -1, hole = -1) => raw.push({ p, phase, cut, layer, hole });
  const xEnd = STOCK.x / 2 + TOOL_R - 1;
  const rows = Array.from({ length: 9 }, (_, i) => -STOCK.z / 2 + i * 8);

  // Roughing: rows along x, stepping over in z, skipping round the part where it stands at this level.
  LAYERS.forEach((y, layer) => {
    add([-xEnd, CLEAR, rows[0]], "rough", false, layer);
    add([-xEnd, y, rows[0]], "rough", false, layer);
    rows.forEach((z, i) => {
      const dir = i % 2 ? -1 : 1;
      const from = -dir * xEnd;
      const to = dir * xEnd;
      if (i) add([from, y, z], "rough", true, layer);
      const e = skip(z, y);
      if (e) {
        add([-dir * e, y, z], "rough", true, layer);
        add([-dir * e, CLEAR, z], "rough", false, layer);
        add([dir * e, CLEAR, z], "rough", false, layer);
        add([dir * e, y, z], "rough", false, layer);
      }
      add([to, y, z], "rough", true, layer);
    });
    add([raw[raw.length - 1].p[0], CLEAR, rows[rows.length - 1]], "rough", false, layer);
  });

  // Finishing: the tool's centre round the body's wall, then the base's, one radius out.
  const body = loop(PART.body.x + 2 * TOOL_R, PART.body.z + 2 * TOOL_R, PART.body.r + TOOL_R, 24);
  const base = loop(PART.base.x + 2 * TOOL_R, PART.base.z + 2 * TOOL_R, PART.base.r + TOOL_R, 7);
  add([body[0][0], CLEAR, body[0][2]], "finish", false);
  for (const p of body) add(p, "finish", true);
  add([body[0][0], CLEAR, body[0][2]], "finish", false);
  add([base[0][0], CLEAR, base[0][2]], "finish", false);
  for (const p of base) add(p, "finish", true);
  add([base[0][0], CLEAR, base[0][2]], "finish", false);

  // Drilling: the four base holes through, then the boss's bore.
  const holes: [number, number, number, number][] = [...PART.holes.map(([x, z]): [number, number, number, number] => [x, z, PART.base.top + 8, -2]), [0, 0, PART.boss.top + 8, PART.body.top - 2]];
  holes.forEach(([x, z, above, bottom], i) => {
    add([x, CLEAR, z], "drill", false);
    add([x, above, z], "drill", false);
    add([x, bottom, z], "drill", true, -1, i);
    add([x, CLEAR, z], "drill", false);
  });
  add([0, CLEAR + 24, 0], "home", false);

  // Time: each phase gets its budget, spent in proportion to distance, so the feed looks constant.
  const points: Waypoint[] = [];
  const start = { rough: 0, finish: PHASES.rough, drill: PHASES.rough + PHASES.finish };
  let t = 0;
  for (const phase of ["rough", "finish", "drill", "home"] as const) {
    const idx = raw.map((w, i) => (w.phase === phase ? i : -1)).filter((i) => i >= 0);
    const seg = idx.map((i) => (i ? Math.hypot(...([0, 1, 2] as const).map((k) => raw[i].p[k] - raw[i - 1].p[k]) as [number, number, number]) : 0));
    const total = seg.reduce((a, b) => a + b, 0) || 1;
    const budget = phase === "home" ? 0.4 : PHASES[phase];
    idx.forEach((i, j) => {
      t += (seg[j] / total) * budget;
      points.push({ ...raw[i], t });
    });
  }
  return { points, duration: t, start };
}

/** Where the tool is at time `t`: its tip, and the last waypoint passed. */
export function toolAt(prog: Program, t: number, into: P3 = [0, 0, 0]): { p: P3; index: number } {
  const pts = prog.points;
  if (t <= pts[0].t) {
    into[0] = pts[0].p[0];
    into[1] = pts[0].p[1];
    into[2] = pts[0].p[2];
    return { p: into, index: 0 };
  }
  let lo = 0;
  let hi = pts.length - 1;
  if (t >= pts[hi].t) {
    into[0] = pts[hi].p[0];
    into[1] = pts[hi].p[1];
    into[2] = pts[hi].p[2];
    return { p: into, index: hi };
  }
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pts[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const a = pts[lo];
  const b = pts[hi];
  const k = b.t > a.t ? (t - a.t) / (b.t - a.t) : 1;
  for (let i = 0; i < 3; i++) into[i] = a.p[i] + (b.p[i] - a.p[i]) * k;
  return { p: into, index: lo };
}

/** The table's tilt (A) and turn (C) at time `t`: still while roughing and drilling, both moving while the walls are finished. */
export function tableAt(prog: Program, t: number): { a: number; c: number } {
  const u = Math.min(1, Math.max(0, (t - prog.start.finish) / PHASES.finish));
  return { a: -0.44 * Math.sin(Math.PI * u), c: 2 * Math.PI * u * u * (3 - 2 * u) };
}
