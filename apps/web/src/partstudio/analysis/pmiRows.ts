/**
 * R7-F: the server's evaluation of a Component's PMI (measured values,
 * printed text, placement, status), shared by the annotation layer and the
 * PMI panel so the model and the list never disagree. One request per
 * change of the items or the model.
 */
import { useEffect, useState } from "react";
import type { PmiItem, PmiRow } from "@graphicad/ai-core/src/pmi";
import type { AnalysisContext } from "./useAnalysisPanels";

const cache = new Map<string, Promise<PmiRow[]>>();

export function pmiItems(c: AnalysisContext): Record<string, PmiItem> {
  const k = c.doc.tabs[c.tabId]?.kind as { collections?: Record<string, Record<string, unknown>> } | undefined;
  return (k?.collections?.pmi ?? {}) as Record<string, PmiItem>;
}

export function modelKey(c: AnalysisContext): string {
  return (c.result?.bodies ?? []).map((b) => `${b.id}:${b.positions.length}:${b.mass?.volume ?? 0}`).join(",");
}

export function usePmiRows(c: AnalysisContext): { rows: PmiRow[] | null; error: string | null } {
  const items = pmiItems(c);
  const key = `${c.tabId}|${modelKey(c)}|${JSON.stringify(items)}`;
  const [state, setState] = useState<{ key: string; rows: PmiRow[] | null; error: string | null }>({ key: "", rows: null, error: null });
  useEffect(() => {
    if (!c.regen.pmi || !Object.keys(items).length) {
      setState({ key, rows: [], error: null });
      return;
    }
    let p = cache.get(key);
    if (!p) {
      p = c.regen.pmi({ tab: c.tabId, action: "evaluate" }).then((o) => (o.items as PmiRow[]) ?? []);
      cache.set(key, p);
      if (cache.size > 8) cache.delete(cache.keys().next().value!);
      p.catch(() => cache.delete(key));
    }
    let live = true;
    p.then((rows) => live && setState({ key, rows, error: null }), (e) => live && setState({ key, rows: null, error: e instanceof Error ? e.message : String(e) }));
    return () => {
      live = false;
    };
  }, [key]);
  return state.key === key ? state : { rows: null, error: null };
}
