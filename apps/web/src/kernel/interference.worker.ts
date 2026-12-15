/// <reference lib="webworker" />
/**
 * Assembly clash/contact worker. Hosts gc-wasm-interference, which caches
 * each mesh's BVH by geometry key, so repeated checks send only transforms.
 */
import init, { assembly_cam, check, geometry_add, geometry_clear } from "@graphicad/wasm/pkg/gc_wasm_interference.js";
import wasmUrl from "@graphicad/wasm/pkg/gc_wasm_interference_bg.wasm?url";
import type { InterferenceWorkerRequest, InterferenceWorkerResponse } from "./interference";

declare const self: DedicatedWorkerGlobalScope;

const ready = init({ module_or_path: wasmUrl });
// Messages are handled strictly in order: a check must see every geometry posted before it.
let queue: Promise<unknown> = ready;

function handle(req: InterferenceWorkerRequest): InterferenceWorkerResponse {
  switch (req.type) {
    case "add":
      return { id: req.id, ok: true, result: geometry_add(req.key, req.positions, req.indices) };
    case "clear":
      geometry_clear();
      return { id: req.id, ok: true, result: null };
    case "cam":
      // Cam setup, readouts and explanations (gc-assembly cam.rs); a refusal is a result the tools report, not a failure.
      return { id: req.id, ok: true, result: JSON.parse(assembly_cam(req.assembly, req.request)) as unknown };
    case "check": {
      const out = JSON.parse(check(req.request)) as unknown;
      if (out && typeof out === "object" && "error" in out && typeof out.error === "string") return { id: req.id, ok: false, error: out.error };
      return { id: req.id, ok: true, result: out };
    }
  }
}

self.onmessage = (e: MessageEvent<InterferenceWorkerRequest>) => {
  const req = e.data;
  queue = queue
    .then(() => self.postMessage(handle(req)))
    .catch((err: unknown) => self.postMessage({ id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) } satisfies InterferenceWorkerResponse));
};
