/**
 * R7-B: the flat pattern as an SVG drawing for the Flat pattern panel, from
 * the rebuild's sheet data (the same flat the server's DXF is written from).
 * Y points up in the flat, so the drawing flips it.
 */
import type { SheetBend, SheetFlat, SheetView } from "@graphicad/ai-core";
import type { RegenBody } from "../regen";

export interface FlatBendMark {
  id: string;
  up: boolean;
  line: [[number, number], [number, number]];
  extent: [[number, number], [number, number]][];
  label: { x: number; y: number; angle: number; text: string };
  bend: SheetBend;
}

export interface FlatDrawing {
  viewBox: string;
  /** Outer boundary and holes, for `fill-rule: evenodd`. */
  outline: string;
  bends: FlatBendMark[];
  /** Stroke widths and text size in drawing units, so the panel looks the same at any part size. */
  stroke: number;
  text: number;
}

const fmt = (v: number) => String(Math.round(v * 1000) / 1000);

/** "UP 90° R2": direction in words, so it never relies on colour. */
export const bendNote = (b: SheetBend) => `${b.direction === "up" ? "UP" : "DOWN"} ${fmt(b.angle)}° R${fmt(b.radius)}`;

export function flatDrawing(flat: SheetFlat): FlatDrawing {
  const span = Math.max(flat.size[0], flat.size[1], 1);
  const pad = span * 0.06;
  const fy = (y: number) => flat.max[1] + flat.min[1] - y;
  const p = (q: [number, number]): [number, number] => [q[0], fy(q[1])];
  const outline = flat.loops
    .map((l) => l.points.map((q, i) => `${i ? "L" : "M"}${fmt(q[0])} ${fmt(fy(q[1]))}`).join(" ") + " Z")
    .join(" ");
  const bends = flat.bends.map((b): FlatBendMark => {
    const [a, c] = [p(b.line[0]), p(b.line[1])];
    let angle = (Math.atan2(c[1] - a[1], c[0] - a[0]) * 180) / Math.PI;
    if (angle > 90) angle -= 180;
    if (angle < -90) angle += 180;
    return {
      id: b.id,
      up: b.direction === "up",
      line: [a, c],
      extent: [[p(b.start[0]), p(b.start[1])], [p(b.end[0]), p(b.end[1])]],
      label: { x: (a[0] + c[0]) / 2, y: (a[1] + c[1]) / 2, angle, text: `${b.id} ${bendNote(b)}` },
      bend: b,
    };
  });
  return {
    viewBox: [flat.min[0] - pad, flat.min[1] - pad, flat.size[0] + 2 * pad, flat.size[1] + 2 * pad].map(fmt).join(" "),
    outline,
    bends,
    stroke: span / 400,
    text: Math.max(span / 45, 0.5),
  };
}

/** The sheet-metal parts of a rebuild. */
export const sheetBodies = (bodies: readonly RegenBody[]): (RegenBody & { sheet: SheetView })[] =>
  bodies.filter((b): b is RegenBody & { sheet: SheetView } => !!b.sheet);
