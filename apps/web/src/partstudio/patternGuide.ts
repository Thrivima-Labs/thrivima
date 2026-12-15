/**
 * A pattern's directions drawn on the model while its dialog is open: an
 * arrow per direction from the first thing repeated to the last instance,
 * labelled "4 × 20 mm", and the circular step at the repeated thing. The
 * directions come from the rebuild (gc-features resolves edges, faces and
 * the Opposite switches), so the arrow always points where the copies go,
 * even when they miss the part and the pattern fails.
 */
import { formatLength, type LengthUnit } from "../ui";
import type { PatternData } from "./fieldLayout";
import type { ValueLabel } from "./previewLabels";

type V3 = [number, number, number];
const along = (a: V3, d: V3, s: number): V3 => [a[0] + d[0] * s, a[1] + d[1] * s, a[2] + d[2] * s];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const minus = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/** Trims trailing zeros: 60 → "60", 22.5 → "22.5", 1/3 → "0.333". */
function num(v: number): string {
  return String(Number(v.toFixed(3)));
}

export function patternLabels(data: PatternData | undefined, units: LengthUnit): ValueLabel[] {
  const g = data?.guide;
  const at = g?.anchor;
  if (!g || !at) return [];
  if (g.kind === "linear") {
    return g.dirs.flatMap((d, i): ValueLabel[] => {
      if (d.count < 2) return [];
      const span = d.step * (d.count - 1);
      const text = g.extent ? `${d.count} over ${formatLength(Math.abs(span), units)}` : `${d.count} × ${formatLength(Math.abs(d.step), units)}`;
      return [{ id: `pattern-dir${i + 1}`, from: at, at: along(at, d.dir, span), text }];
    });
  }
  if (g.kind === "circular") {
    if (g.count < 2) return [];
    const text = `${g.count} × ${num(Math.abs(g.step))}°`;
    // From the axis out to the repeated thing: the radius the copies turn on.
    const foot = along(g.origin, g.axis, dot(minus(at, g.origin), g.axis));
    const r = Math.hypot(...minus(at, foot));
    return [r > 1e-6 ? { id: "pattern-axis", from: foot, at, text } : { id: "pattern-axis", at, text }];
  }
  if (g.kind === "curve") {
    const last = g.points[g.points.length - 1];
    if (g.count < 2 || !last) return [];
    return [{ id: "pattern-curve", from: g.points[0], at: last, text: `${g.count} along ${formatLength(g.length, units)}` }];
  }
  return [];
}
