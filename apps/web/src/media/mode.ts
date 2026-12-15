/**
 * R7-G: what the canvas dialog and the canvas layer share while a canvas is
 * edited: picking the two calibration points, and the traced outlines shown
 * for review before they become a sketch.
 */
type XY = [number, number];

export interface MediaMode {
  /** The canvas being calibrated: the points picked so far (source pixels). */
  calibrate?: { feature: string; points: XY[] };
  /** Trace asked for (the canvas.trace command); the layer reads the image and fills `trace`. */
  traceRequest?: { feature: string; invert?: boolean };
  /** Outlines suggested by Trace, in plane coordinates, drawn until inserted or dismissed. */
  trace?: { feature: string; loops: XY[][]; invert: boolean; circles: number; entities: Record<string, unknown>[] };
}

let mode: MediaMode = {};
const subs = new Set<(m: MediaMode) => void>();

export const mediaMode = () => mode;

export function setMediaMode(next: MediaMode | ((m: MediaMode) => MediaMode)): void {
  mode = typeof next === "function" ? next(mode) : next;
  for (const s of subs) s(mode);
}

export function onMediaMode(cb: (m: MediaMode) => void): () => void {
  subs.add(cb);
  return () => subs.delete(cb);
}
