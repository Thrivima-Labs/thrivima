/**
 * R8-A: gc-core's thread and hole tables (crates/gc-core/src/standards) in
 * the browser. They live in the drawing WASM module, which loads lazily, so
 * the first load does not grow: the Hole dialog and the preview labels ask
 * for them and re-render when they arrive. Local mode has them too.
 */
import { useEffect, useState } from "react";
import type { StandardsKernel } from "@graphicad/ai-core";
import { loadDrawingKernel } from "../../drawing/kernel";

export type { StandardsKernel };

/** The same wrapper as ai-core's `standardsKernel` (kept here so first load does not pull ai-core in). */
function wrap(m: Awaited<ReturnType<typeof loadDrawingKernel>>): StandardsKernel {
  return {
    lookupThread: (d, s) => JSON.parse(m.standards_lookup_thread(d, s)),
    listSizes: (f) => JSON.parse(m.standards_list_sizes(JSON.stringify(f ?? {}))),
    resolveHole: (r, depth, through) => JSON.parse(m.standards_resolve_hole(JSON.stringify(r), depth ?? -1, through)),
    catalog: () => JSON.parse(m.standards_catalog()),
  };
}

let kernel: StandardsKernel | null = null;
let loading: Promise<StandardsKernel> | null = null;
const waiting = new Set<() => void>();

export function loadStandards(): Promise<StandardsKernel> {
  loading ??= loadDrawingKernel().then((m) => {
    kernel = wrap(m);
    for (const w of waiting) w();
    waiting.clear();
    return kernel;
  });
  return loading;
}

/** The tables if loaded (and start loading them if not). */
export function standardsNow(): StandardsKernel | null {
  if (!kernel) void loadStandards().catch(() => undefined);
  return kernel;
}

/** The tables, re-rendering once they are loaded; null until then. */
export function useStandards(): StandardsKernel | null {
  const [k, setK] = useState<StandardsKernel | null>(kernel);
  useEffect(() => {
    if (kernel) {
      setK(kernel);
      return;
    }
    const done = () => setK(kernel);
    waiting.add(done);
    void loadStandards().catch(() => undefined);
    return () => void waiting.delete(done);
  }, []);
  return k;
}
