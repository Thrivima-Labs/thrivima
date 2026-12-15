/// <reference lib="webworker" />
/**
 * Dedicated Web Worker for assembly mate solving (`gc.assembly_solve`), so
 * large assemblies never block the browser's UI / render thread.
 */
import init, * as gc from "@graphicad/wasm";
import gcWasmUrl from "@graphicad/wasm/pkg/gc_wasm_bg.wasm?url";

export interface SolveWorkerRequest {
  id: number;
  json: string;
}

export type SolveWorkerResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: string; fatal?: boolean };

declare const self: DedicatedWorkerGlobalScope;

const ready = init({ module_or_path: gcWasmUrl });
let queue: Promise<unknown> = Promise.resolve();

function handle(req: SolveWorkerRequest): SolveWorkerResponse {
  const v = JSON.parse(gc.assembly_solve(req.json));
  if (v && typeof v === "object" && "error" in v && Object.keys(v).length <= 2 && typeof v.error === "string" && !("doc" in v)) {
    return { id: req.id, ok: false, error: v.error };
  }
  return { id: req.id, ok: true, result: v };
}

self.onmessage = (e: MessageEvent<SolveWorkerRequest>) => {
  const req = e.data;
  queue = queue.then(async () => {
    try {
      await ready;
    } catch (err: unknown) {
      self.postMessage({ id: req.id, ok: false, error: err instanceof Error ? err.message : String(err), fatal: true } satisfies SolveWorkerResponse);
      return;
    }
    try {
      self.postMessage(handle(req));
    } catch (err: unknown) {
      self.postMessage({ id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) } satisfies SolveWorkerResponse);
    }
  });
};
