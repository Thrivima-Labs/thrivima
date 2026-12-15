/**
 * Sketch settings (S3b): grid, snaps, automatic constraints, display and
 * precision, remembered per viewer. One live store, so the settings panel,
 * the session, the annotations' number format and the C4 commands agents
 * call all read and change the same values. It persists through the same
 * per-viewer storage as `usePersistentState` (ui/lib/persist), which keeps a
 * value per component; a store is needed here because several readers must
 * see a change at once.
 */
import { useCallback, useSyncExternalStore } from "react";
import { formatLength, type LengthUnit } from "../../../ui/format";
import { readPersisted, writePersisted } from "../../../ui/lib/persist";
import type { Click } from "../draw";
import type { Inference, SnapKind } from "../inference";

export interface SketchPrefs {
  /** Draw the sketch-plane grid. */
  grid: boolean;
  /** Snap a click that snapped to nothing else onto the grid. */
  gridSnap: boolean;
  /** Grid spacing, mm, drawn and snapped to; 0 follows the zoom. */
  gridStep: number;
  snapEnd: boolean;
  snapMid: boolean;
  snapCenter: boolean;
  snapQuad: boolean;
  snapIntersection: boolean;
  snapOnCurve: boolean;
  snapOrigin: boolean;
  snapAxes: boolean;
  /** Horizontal, vertical and aligned inference from other points (the dashed guides). */
  snapGuides: boolean;
  /** Snap radius, CSS px. */
  snapRadius: number;
  /** A line drawn nearly level or upright gets a horizontal or vertical constraint. */
  autoHV: boolean;
  /** A click on a point or curve joins it (coincident or on-curve). */
  autoCoincident: boolean;
  /** Arcs and lines leaving a curve's end tangentially get a tangent constraint. */
  autoTangent: boolean;
  /** A line drawn along another line, or square to it, gets a parallel or perpendicular constraint. */
  autoParallel: boolean;
  /** A line as long as another, or a circle the size of another, gets an equal constraint. */
  autoEqual: boolean;
  /** Trim to blend: a fillet or tangent line between circles trims each circle back once two blends touch it. */
  trimToBlend: boolean;
  /** Finish runs Auto-constrain first (autoFinish.ts): coincident ends, level/upright lines, tangent joints. */
  autoConstrainOnFinish: boolean;
  /** A new sketch on a face starts with the face's edges projected as construction. */
  autoProject: boolean;
  showGlyphs: boolean;
  showDims: boolean;
  /**
   * Show the X and Y dimensions that hold typed points all the time. Off: they
   * show while their point (or a curve on it) is hovered or selected, so a
   * typed outline stays fully defined without labels over its small features.
   */
  showCoordDims: boolean;
  showConstruction: boolean;
  /** Colour geometry by how defined it is (under, fully, over). */
  dofColours: boolean;
  /** Curve widths as a multiple of the default. */
  lineWeight: number;
  /** Decimal places of lengths in dimensions and readouts. */
  lengthDigits: number;
  /** Decimal places of angles. */
  angleDigits: number;
}

export const DEFAULT_PREFS: Readonly<SketchPrefs> = {
  grid: true,
  gridSnap: false,
  gridStep: 0,
  snapEnd: true,
  snapMid: true,
  snapCenter: true,
  snapQuad: true,
  snapIntersection: true,
  snapOnCurve: true,
  snapOrigin: true,
  snapAxes: true,
  snapGuides: true,
  snapRadius: 8,
  autoHV: true,
  autoCoincident: true,
  autoTangent: true,
  autoParallel: true,
  autoEqual: true,
  trimToBlend: true,
  autoConstrainOnFinish: false,
  autoProject: false,
  showGlyphs: true,
  showDims: true,
  showCoordDims: false,
  showConstruction: true,
  dofColours: true,
  lineWeight: 1,
  lengthDigits: 2,
  angleDigits: 2,
};

export type PrefKey = keyof SketchPrefs;
export type BoolPrefKey = { [K in PrefKey]: SketchPrefs[K] extends boolean ? K : never }[PrefKey];
export type NumPrefKey = { [K in PrefKey]: SketchPrefs[K] extends number ? K : never }[PrefKey];

/** Each number's allowed range and step. */
export const NUM_RANGE: Record<NumPrefKey, { min: number; max: number; step: number }> = {
  gridStep: { min: 0, max: 1000, step: 0.5 },
  snapRadius: { min: 4, max: 24, step: 1 },
  lineWeight: { min: 0.5, max: 3, step: 0.25 },
  lengthDigits: { min: 0, max: 4, step: 1 },
  angleDigits: { min: 0, max: 3, step: 1 },
};

const KEY = "sketch.prefs";

/** Stored settings, each checked against its default's type and range; anything else falls back. */
export function sanitize(v: unknown): SketchPrefs {
  const o = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const out: SketchPrefs = { ...DEFAULT_PREFS };
  for (const k of Object.keys(DEFAULT_PREFS) as PrefKey[]) {
    const d = DEFAULT_PREFS[k];
    const x = o[k];
    if (typeof d === "boolean" && typeof x === "boolean") (out as unknown as Record<string, unknown>)[k] = x;
    if (typeof d === "number" && typeof x === "number" && Number.isFinite(x)) {
      const r = NUM_RANGE[k as NumPrefKey];
      (out as unknown as Record<string, unknown>)[k] = Math.min(r.max, Math.max(r.min, x));
    }
  }
  return out;
}

let current: SketchPrefs = sanitize(readPersisted<unknown>(KEY, null));
/** Construction mode: new geometry is construction. For this page only, like a tool. */
let constructionMode = false;
const listeners = new Set<() => void>();
const notify = () => {
  for (const l of [...listeners]) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

export const sketchPrefs = (): Readonly<SketchPrefs> => current;

export function setSketchPrefs(patch: Partial<SketchPrefs>): void {
  const next = sanitize({ ...current, ...patch });
  if ((Object.keys(next) as PrefKey[]).every((k) => next[k] === current[k])) return;
  current = next;
  writePersisted(KEY, current);
  notify();
}

export function resetSketchPrefs(): void {
  current = { ...DEFAULT_PREFS };
  writePersisted(KEY, undefined);
  notify();
}

export const getConstructionMode = () => constructionMode;
export function setConstructionMode(on: boolean): void {
  if (constructionMode === on) return;
  constructionMode = on;
  notify();
}

/** The settings, re-rendering on change. */
export function useSketchPrefs(): Readonly<SketchPrefs> {
  return useSyncExternalStore(subscribe, sketchPrefs, sketchPrefs);
}

/** One setting as `[value, set]`, shaped like useState (the session's "Constraint symbols" toggle). */
export function useSketchPref<K extends PrefKey>(key: K): [SketchPrefs[K], (v: SketchPrefs[K] | ((old: SketchPrefs[K]) => SketchPrefs[K])) => void] {
  const prefs = useSketchPrefs();
  const set = useCallback((v: SketchPrefs[K] | ((old: SketchPrefs[K]) => SketchPrefs[K])) => {
    const value = typeof v === "function" ? (v as (old: SketchPrefs[K]) => SketchPrefs[K])(current[key]) : v;
    setSketchPrefs({ [key]: value } as Partial<SketchPrefs>);
  }, [key]);
  return [prefs[key], set];
}

export function useConstructionMode(): boolean {
  return useSyncExternalStore(subscribe, getConstructionMode, getConstructionMode);
}

/** What the session's commit passes to finishEdit (meta.ts). */
export const editOptions = () => ({ constructionMode });

// ---------------------------------------------------------------- snapping

/** The setting that switches a kind of snap on or off. */
const SNAP_PREF: Partial<Record<SnapKind | "intersection", BoolPrefKey>> = {
  end: "snapEnd",
  mid: "snapMid",
  center: "snapCenter",
  quad: "snapQuad",
  origin: "snapOrigin",
  axis: "snapAxes",
  horizontal: "snapGuides",
  vertical: "snapGuides",
  align: "snapGuides",
  intersection: "snapIntersection",
  on: "snapOnCurve",
};

export const snapAllowed = (kind: string, p: SketchPrefs = current): boolean => {
  const k = SNAP_PREF[kind as SnapKind];
  return k ? p[k] : true;
};

/** The grid snap step: the setting, else the drawn grid's spacing. */
export const gridStep = (drawn: number | null | undefined, p: SketchPrefs = current) => (p.gridStep > 0 ? p.gridStep : drawn && drawn > 0 ? drawn : 1);

const roundTo = (v: number, step: number) => Math.round(v / step) * step;

/**
 * Inference as the settings allow it: a kind of snap turned off is dropped
 * (with its guides), and with grid snap on a pointer that snapped to nothing
 * else lands on the grid. Shift (snapping off) leaves the pointer alone.
 */
export function filterInference(inf: Inference | null, pt: [number, number], shift: boolean, drawnGrid: number | null | undefined, p: SketchPrefs = current): Inference | null {
  if (shift) return inf;
  let out = inf;
  if (out?.snap && !snapAllowed(out.snap.kind, p)) out = { at: pt, snap: null, guides: [] };
  if (out && !p.snapGuides && out.snap && ["horizontal", "vertical", "align"].includes(out.snap.kind)) out = { at: pt, snap: null, guides: [] };
  if (p.gridSnap && (!out || !out.snap)) {
    const step = gridStep(drawnGrid, p);
    return { at: [roundTo(pt[0], step), roundTo(pt[1], step)], snap: null, guides: out?.guides ?? [] };
  }
  return out;
}

/**
 * A click as the settings allow it: without automatic coincidence it makes
 * a new point (no join to the point or curve under it); with grid snap, a
 * click that snapped to nothing lands on the grid.
 */
export function filterClick(c: Click, shift: boolean, drawnGrid: number | null | undefined, p: SketchPrefs = current): Click {
  let out = c;
  if (!p.autoCoincident && (out.id || out.on || out.snap?.on || out.snap?.midOf)) {
    const keepOrigin = out.snap?.kind === "origin" && p.snapOrigin;
    out = { id: null, x: out.x, y: out.y, snap: keepOrigin ? out.snap : undefined };
  }
  if (!p.snapOnCurve && out.on && !out.snap) out = { ...out, on: undefined };
  if (!shift && p.gridSnap && !out.id && !out.snap && !out.on) {
    const step = gridStep(drawnGrid, p);
    out = { ...out, x: roundTo(out.x, step), y: roundTo(out.y, step) };
  }
  return out;
}

// ---------------------------------------------------------------- display

/** The solver's verdict as drawn: with DOF colours off, everything draws in one colour (conflicts still red). */
export function sceneAnalysis<A extends { status: string; constrained_points: string[] }>(a: A, p: SketchPrefs = current): A {
  if (p.dofColours || a.status === "conflicting") return a;
  return { ...a, status: "under_constrained", constrained_points: [] };
}

/** Lengths as the settings format them: "80.00" (no unit). */
export const lengthDigits = () => current.lengthDigits;
export const angleDigits = () => current.angleDigits;

/**
 * The document's length unit, which the sketch being edited reads lengths
 * in (C3 `units`). Set by the session as it renders; one sketch is edited at
 * a time. Geometry stays in millimetres: only text and typed values change.
 */
let docUnits: LengthUnit = "mm";
export const sketchUnits = (): LengthUnit => docUnits;
export function setSketchUnits(u: LengthUnit | undefined) {
  docUnits = u === "in" ? "in" : "mm";
}
/** A length in the document's unit at the set precision: "12.50 mm", "0.492 in" (inches get one place more). */
export const formatSketchLength = (mm: number): string => formatLength(mm, docUnits, current.lengthDigits + (docUnits === "in" ? 1 : 0));
/** The same without the unit, for a field that shows it. */
export const sketchLengthText = (mm: number): string => formatSketchLength(mm).replace(/ (mm|in)$/, "");
/** A typed number without a unit, as millimetres: it means the document's unit. */
export const bareToMm = (v: number): number => (docUnits === "in" ? v * 25.4 : v);
/** A length in millimetres converted to the active document's unit. */
export const fromMm = (mm: number): number => (docUnits === "in" ? mm / 25.4 : mm);
/** A coordinate in millimetres formatted in the active document's unit with up to 6 decimals (Edit Point, patterns). */
export const sketchCoordText = (mm: number): string => String(Math.round(fromMm(mm) * 1e6) / 1e6);
