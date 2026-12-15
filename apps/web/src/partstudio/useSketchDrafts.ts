/**
 * The Component's side of sketch drafts (arm report F1, sketch/sketchDraft.ts):
 * it keeps the open sketch's unfinished work in this browser as it changes,
 * marks it as unsaved for the header and the tab-close prompt, offers it back
 * when the document opens again, and forgets it once Finish or Discard
 * settles it.
 */
import { useCallback, useEffect, useMemo, useRef } from "react";
import type { Feature } from "../doc/types";
import { clearUnsaved, markUnsaved } from "../shell/unsavedWork";
import { relativeTime, toast } from "../ui";
import { isRef } from "./sketch/refs";
import { baseKey, clearDraft, draftScope, listDrafts, loadDraft, saveDraft, type SketchDraft } from "./sketch/sketchDraft";
import { asSketch, type Sketch } from "./sketch/sketchModel";

const SAVE_DELAY_MS = 250;
/** A draft kept this recently was the sketch open when the page went: it reopens by itself. */
const REOPEN_WITHIN_MS = 30 * 60 * 1000;

const geometryOf = (f: Feature) => (f.params.geometry?.t === "json" ? f.params.geometry.v : null);
const constructionOf = (f: Feature): string[] => {
  const c = f.params.construction;
  return c?.t === "json" && Array.isArray(c.v) ? (c.v as unknown[]).filter((x): x is string => typeof x === "string") : [];
};

/** The text a draft compares with the document, for a sketch feature as it is stored now. */
export const storedBase = (f: Feature) => baseKey(geometryOf(f), constructionOf(f));

/** The drawn entities a sketch holds, by id: what Finish must find stored before the draft can go. */
const entityKey = (geometry: unknown): string =>
  asSketch(geometry)
    .entities.map((e) => e.id)
    .filter((id) => !isRef(id))
    .sort()
    .join(",");

export interface SketchDrafts {
  /** The draft kept for this sketch, if any. */
  draftFor(featureId: string): SketchDraft | null;
  /** The session's onEdit for `feature` (C3): keeps the work while it differs from the document. */
  onEdit(feature: Feature, wasNew: boolean): (state: { sketch: Sketch; construction: string[]; changed: boolean }) => void;
  /** Finish or Discard settled the sketch: nothing left to keep. */
  done(featureId: string): void;
  /**
   * Finish sent `sketch` to the document: its draft stays until the document holds it (a server
   * that turned the edit down, or lost it in a restart, must not take the work with it).
   */
  finished(feature: Feature, sketch: Sketch, construction: string[]): void;
}

export function useSketchDrafts(o: {
  docId: string;
  tabId: string;
  features: readonly Feature[];
  /** The sketch open now, which the reopen prompt leaves alone. */
  sketchingId: string | null;
  readOnly: boolean;
  /** Opens a sketch to resume its draft; `older`: the user chose a draft older than the stored sketch. */
  resume(feature: Feature, older?: boolean): void;
  /** Edits made here still wait for the server (DocSession.saving). */
  saving: boolean;
}): SketchDrafts {
  const scope = useMemo(() => draftScope(o.docId, o.tabId), [o.docId, o.tabId]);
  const pending = useRef(new Map<string, { timer: number; write: () => void }>());

  const flush = useCallback(() => {
    for (const p of pending.current.values()) {
      window.clearTimeout(p.timer);
      p.write();
    }
    pending.current.clear();
  }, []);

  // Closing the tab must not lose the last 250 ms of work.
  useEffect(() => {
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [flush]);

  const done = useCallback(
    (featureId: string) => {
      const p = pending.current.get(featureId);
      if (p) window.clearTimeout(p.timer);
      pending.current.delete(featureId);
      clearDraft(scope, featureId);
      clearUnsaved(`sketch:${featureId}`);
    },
    [scope],
  );

  const onEdit = useCallback(
    (feature: Feature, wasNew: boolean) => {
      const base = storedBase(feature);
      return (state: { sketch: Sketch; construction: string[]; changed: boolean }) => {
        const key = `sketch:${feature.id}`;
        const prev = pending.current.get(feature.id);
        if (prev) window.clearTimeout(prev.timer);
        if (!state.changed) {
          pending.current.delete(feature.id);
          clearDraft(scope, feature.id);
          clearUnsaved(key);
          return;
        }
        markUnsaved(key, feature.name);
        const write = () => saveDraft(scope, { feature: feature.id, name: feature.name, base, wasNew, sketch: state.sketch, construction: state.construction });
        const timer = window.setTimeout(() => {
          pending.current.delete(feature.id);
          write();
        }, SAVE_DELAY_MS);
        pending.current.set(feature.id, { timer, write });
      };
    },
    [scope],
  );

  // A pending write lands first, so a session opened again right away gets the last edit too.
  const draftFor = useCallback(
    (featureId: string) => {
      const p = pending.current.get(featureId);
      if (p) {
        window.clearTimeout(p.timer);
        pending.current.delete(featureId);
        p.write();
      }
      return loadDraft(scope, featureId);
    },
    [scope],
  );

  /** Finished sketches whose draft waits for the document to hold them: feature id → entity key. */
  const awaiting = useRef(new Map<string, { key: string; name: string }>());
  const finished = useCallback(
    (feature: Feature, sketch: Sketch, construction: string[]) => {
      const p = pending.current.get(feature.id);
      if (p) window.clearTimeout(p.timer);
      pending.current.delete(feature.id);
      saveDraft(scope, { feature: feature.id, name: feature.name, base: storedBase(feature), wasNew: false, sketch, construction });
      awaiting.current.set(feature.id, { key: entityKey(sketch), name: feature.name });
    },
    [scope],
  );
  // Once nothing waits for the server: a finished sketch the document holds lets its draft go; one it
  // doesn't hold (the edit was turned down, or the server came back without it) keeps it, and says so.
  useEffect(() => {
    if (o.saving || !awaiting.current.size) return;
    for (const [id, a] of [...awaiting.current]) {
      awaiting.current.delete(id);
      const f = o.features.find((x) => x.id === id);
      if (f && entityKey(geometryOf(f)) === a.key) {
        done(id);
        continue;
      }
      toast({
        title: `${a.name} was not saved`,
        description: f ? "The document did not take the finished sketch. It is kept in this browser: open the sketch to finish it again." : "It is no longer in the document. Its last state is kept in this browser.",
        tone: "danger",
        duration: 30000,
        ...(f ? { action: { label: "Resume editing", run: () => live.current.resume(f) } } : {}),
      });
    }
  }, [o.saving, o.features, done]);

  // Once per document tab: offer back what a closed tab left unfinished.
  const offered = useRef<string | null>(null);
  const live = useRef(o);
  live.current = o;
  const ready = o.features.length > 0;
  useEffect(() => {
    if (!ready || offered.current === scope) return;
    offered.current = scope;
    let reopened = false;
    for (const d of listDrafts(scope)) {
      const f = live.current.features.find((x) => x.id === d.feature && x.kind === "sketch");
      if (!f) {
        clearDraft(scope, d.feature);
        continue;
      }
      if (live.current.readOnly || live.current.sketchingId === f.id) continue;
      // Started from a sketch the document has changed since (another tab, a collaborator, a later Finish):
      // older work. It never opens by itself over the newer sketch; it is offered as what it is.
      if (d.base !== storedBase(f)) {
        toast({
          title: `An older draft of ${f.name} is kept`,
          description: `Kept in this browser ${relativeTime(d.savedAt)}, before ${f.name} changed in the document. Opening it replaces the newer sketch when you finish.`,
          tone: "warning",
          duration: 20000,
          action: { label: "Open the older draft", run: () => live.current.resume(live.current.features.find((x) => x.id === d.feature) ?? f, true) },
        });
        continue;
      }
      // The newest, left moments ago (a reload, the page coming back after the server restarted): the
      // sketch opens again as it was, rather than as a toast that is easy to miss beside an empty sketch.
      if (!reopened && !live.current.sketchingId && Date.now() - d.savedAt < REOPEN_WITHIN_MS) {
        reopened = true;
        live.current.resume(f);
        continue;
      }
      toast({
        title: `${f.name} has unfinished edits`,
        description: `They were kept in this browser ${relativeTime(d.savedAt)} when the sketch was left open.`,
        tone: "warning",
        duration: 20000,
        action: { label: "Resume editing", run: () => live.current.resume(live.current.features.find((x) => x.id === d.feature) ?? f) },
      });
    }
  }, [ready, scope]);

  return { draftFor, onEdit, done, finished };
}
