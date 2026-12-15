/**
 * Unfinished sketch work kept in this browser (arm report F1). A sketch
 * session is local until Finish commits it as one batch (plan 2.6), so a
 * closed tab used to lose it. Every edit now writes the session's state here;
 * Finish and Discard remove it, and reopening the sketch resumes it. This is
 * the recovery model of Fusion 360 and SolidWorks (autosave of the open
 * edit), keeping GraphiCAD's one-history-entry-per-sketch contract.
 *
 * Storage is per document, branch and tab; reads and writes never throw
 * (private windows and blocked storage simply keep nothing).
 */
import { asSketch, type Sketch } from "./sketchModel";

export interface SketchDraft {
  v: 1;
  /** The sketch feature's id. */
  feature: string;
  /** Its name when the draft was written ("Sketch 1"), for the prompt. */
  name: string;
  /** The stored geometry the edits started from (`baseKey`), to tell when the document moved on. */
  base: string;
  /** The sketch was new and empty when it opened, so leaving it empty removes it. */
  wasNew: boolean;
  sketch: Sketch;
  construction: string[];
  savedAt: number;
}

const PREFIX = "graphicad.sketchDraft.";

const storage = (): Storage | null => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};

/** The document, branch and tab a draft belongs to. */
export function draftScope(docId: string, tabId: string, hash: string = typeof location === "undefined" ? "" : location.hash): string {
  // "#/d/<doc>/<branch>/…": a draft on one branch is not offered on another.
  const branch = /^#\/d\/[^/]+\/([^/?]+)/.exec(hash)?.[1] ?? "";
  return `${docId}:${decodeURIComponent(branch)}:${tabId}`;
}

const keyFor = (scope: string, feature: string) => `${PREFIX}${scope}:${feature}`;

/** A stable text for a stored sketch and its construction list. */
export function baseKey(geometry: unknown, construction: readonly string[]): string {
  const s = asSketch(geometry);
  return JSON.stringify([s.points, s.entities, s.constraints, [...construction].sort()]);
}

export function saveDraft(scope: string, d: Omit<SketchDraft, "v" | "savedAt">, now = Date.now()): void {
  try {
    storage()?.setItem(keyFor(scope, d.feature), JSON.stringify({ ...d, v: 1, savedAt: now } satisfies SketchDraft));
  } catch {
    // Full or blocked storage: the sketch still works, it just can't be recovered.
  }
}

function parse(text: string | null): SketchDraft | null {
  if (!text) return null;
  try {
    const d = JSON.parse(text) as Partial<SketchDraft>;
    if (d.v !== 1 || typeof d.feature !== "string" || !d.sketch) return null;
    return {
      v: 1,
      feature: d.feature,
      name: typeof d.name === "string" ? d.name : "Sketch",
      base: typeof d.base === "string" ? d.base : "",
      wasNew: !!d.wasNew,
      sketch: asSketch(d.sketch),
      construction: Array.isArray(d.construction) ? d.construction.filter((x): x is string => typeof x === "string") : [],
      savedAt: typeof d.savedAt === "number" ? d.savedAt : 0,
    };
  } catch {
    return null;
  }
}

export function loadDraft(scope: string, feature: string): SketchDraft | null {
  try {
    return parse(storage()?.getItem(keyFor(scope, feature)) ?? null);
  } catch {
    return null;
  }
}

export function clearDraft(scope: string, feature: string): void {
  try {
    storage()?.removeItem(keyFor(scope, feature));
  } catch {
    // Nothing to clear when storage is blocked.
  }
}

/** Every draft kept for this scope, newest first. */
export function listDrafts(scope: string): SketchDraft[] {
  const st = storage();
  if (!st) return [];
  const out: SketchDraft[] = [];
  try {
    const prefix = `${PREFIX}${scope}:`;
    for (let i = 0; i < st.length; i++) {
      const k = st.key(i);
      if (!k?.startsWith(prefix)) continue;
      const d = parse(st.getItem(k));
      if (d) out.push(d);
    }
  } catch {
    return out;
  }
  return out.sort((a, b) => b.savedAt - a.savedAt);
}
