/**
 * Toolpath moves as line segments for the viewport: arcs and helices become
 * short chords, drilling cycles their feeds and retracts. Pure, so vitest
 * covers it; the three.js layer only uploads the arrays.
 */
import type { CamMove } from "@graphicad/ai-core";

export type SegKind = "rapid" | "lead" | "cut" | "plunge" | "link";

export function segKind(m: CamMove["kind"]): SegKind {
  switch (m) {
    case "rapid": return "rapid";
    case "lead_in":
    case "lead_out": return "lead";
    case "plunge":
    case "drill": return "plunge";
    case "link": return "link";
    default: return "cut";
  }
}

type V3 = [number, number, number];

function arcPoints(from: V3, to: V3, c: [number, number], cw: boolean, tol: number): V3[] {
  const r0 = Math.hypot(from[0] - c[0], from[1] - c[1]);
  const r1 = Math.hypot(to[0] - c[0], to[1] - c[1]);
  const a0 = Math.atan2(from[1] - c[1], from[0] - c[0]);
  const a1 = Math.atan2(to[1] - c[1], to[0] - c[0]);
  const full = Math.hypot(to[0] - from[0], to[1] - from[1]) < 1e-9;
  let s = a1 - a0;
  const T = Math.PI * 2;
  if (cw) {
    while (s >= -1e-12) s -= T;
    while (s < -T) s += T;
    if (full || Math.abs(s) < 1e-9) s = -T;
  } else {
    while (s <= 1e-12) s += T;
    while (s > T) s -= T;
    if (full || Math.abs(s) < 1e-9) s = T;
  }
  const r = Math.max(r0, r1, 1e-6);
  const step = 2 * Math.acos(Math.max(-1, Math.min(1, 1 - Math.min(tol, r) / r)));
  const n = Math.min(4096, Math.max(1, Math.ceil(Math.abs(s) / Math.max(step, 1e-3))));
  const out: V3[] = [];
  for (let k = 1; k <= n; k++) {
    const t = k / n;
    const a = a0 + s * t;
    const rr = r0 + (r1 - r0) * t;
    out.push([c[0] + rr * Math.cos(a), c[1] + rr * Math.sin(a), from[2] + (to[2] - from[2]) * t]);
  }
  return out;
}

function cyclePoints(from: V3, m: CamMove): { p: V3; rapid: boolean }[] {
  const c = m.cycle!;
  const [x, y, zb] = m.to;
  const out: { p: V3; rapid: boolean }[] = [{ p: [x, y, Math.max(from[2], c.retract)], rapid: true }, { p: [x, y, c.retract], rapid: true }];
  if (c.kind === "peck" || c.kind === "chip_break") {
    const q = c.peck && c.peck > 0 ? c.peck : c.retract - zb;
    let z = c.retract;
    while (z > zb + 1e-9) {
      const zn = Math.max(z - q, zb);
      out.push({ p: [x, y, zn], rapid: false });
      if (zn > zb + 1e-9) {
        if (c.kind === "peck") {
          out.push({ p: [x, y, c.retract], rapid: true });
          out.push({ p: [x, y, zn + Math.min(0.5, q * 0.25)], rapid: true });
        } else out.push({ p: [x, y, zn + Math.min(0.2, q * 0.2)], rapid: true });
      }
      z = zn;
    }
  } else out.push({ p: [x, y, zb], rapid: false });
  out.push({ p: [x, y, c.clearance], rapid: true });
  return out;
}

export interface Segments {
  /** xyz pairs per segment (WCS mm). */
  positions: Float32Array;
  kinds: SegKind[];
  /** Index of the move each segment belongs to. */
  moves: Uint32Array;
}

/** Line segments of a move list, arcs within `tol` mm. */
export function toolpathSegments(moves: CamMove[], tol = 0.01): Segments {
  const pos: number[] = [];
  const kinds: SegKind[] = [];
  const idx: number[] = [];
  let cur: V3 | null = null;
  const push = (a: V3, b: V3, k: SegKind, i: number) => {
    pos.push(a[0], a[1], a[2], b[0], b[1], b[2]);
    kinds.push(k);
    idx.push(i);
  };
  moves.forEach((m, i) => {
    if (!cur) {
      cur = m.to;
      return;
    }
    if (m.cycle) {
      let a: V3 = cur;
      for (const q of cyclePoints(a, m)) {
        push(a, q.p, q.rapid ? "rapid" : "plunge", i);
        a = q.p;
      }
      cur = [m.to[0], m.to[1], m.cycle.clearance];
      return;
    }
    const k = segKind(m.kind);
    if (m.arc) {
      let a: V3 = cur;
      for (const p of arcPoints(a, m.to, m.arc.center, m.arc.cw, tol)) {
        push(a, p, k, i);
        a = p;
      }
    } else push(cur, m.to, k, i);
    cur = m.to;
  });
  return { positions: new Float32Array(pos), kinds, moves: new Uint32Array(idx) };
}
