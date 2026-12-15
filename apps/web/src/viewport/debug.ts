/**
 * What a view lets the dev probes (dev/probe.ts) see of its internals, by
 * handle. A few closures per mounted view; nothing here runs unless a probe
 * asks.
 */
import type { ViewportHandle } from "./types";

export interface ViewDebugState {
  aoOn: boolean;
  /** The AO fade step drawn last, or -1. */
  aoLevel: number;
  pixelRatio: number;
  /** The 60 fps guard is holding the pixel ratio down. */
  degraded: boolean;
  /** The view cube region under the pointer. */
  cubeHover: [number, number, number] | null;
  /** The orbit pivot while an orbit is under way. */
  pivot: [number, number, number] | null;
  contextLost: boolean;
  /** Distinct mesh geometries the bodies draw (shared ones count once). */
  meshGeometries: number;
  bodies: number;
  /** The section view as drawn: its planes, how many cut faces are filled and halves ghosted, and whether the context has a stencil buffer. */
  section: { planes: { normal: number[]; constant: number }[]; caps: number; ghosts: number; stencil: boolean } | null;
}

export interface ViewDebug {
  /** Draws a frame exactly as the loop does (AO included), for pixel reads in the same task. */
  redraw(): void;
  state(): ViewDebugState;
  /** The surface point zoom and orbit centre on under CSS px (x, y) of the canvas, or null over empty space. */
  surface(x: number, y: number): [number, number, number] | null;
  /** What a click (or, with `hover`, a hover) at CSS px (x, y) of the canvas picks, and how long that took, ms. */
  pick(x: number, y: number, hover: boolean): { ref: string | null; depth: number | null; ms: number };
}

const views = new WeakMap<ViewportHandle, ViewDebug>();

export const setViewDebug = (h: ViewportHandle, d: ViewDebug | null) => (d ? views.set(h, d) : views.delete(h));
export const viewDebug = (h: ViewportHandle): ViewDebug | null => views.get(h) ?? null;
