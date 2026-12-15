/// <reference lib="webworker" />
/**
 * CAM worker: gc-wasm-cam (toolpaths, simulation, posts) off the UI thread.
 * Requests are handled in order; the simulation keeps its state here between
 * seeks so scrubbing only moves the stock forward or back from a checkpoint.
 */
import init, * as cam from "@graphicad/wasm/pkg/gc_wasm_cam.js";
import wasmUrl from "@graphicad/wasm/pkg/gc_wasm_cam_bg.wasm?url";
import type { CamWorkerRequest, CamWorkerResponse } from "./camProtocol";

declare const self: DedicatedWorkerGlobalScope;

const ready = init({ module_or_path: wasmUrl });
let queue: Promise<unknown> = ready;

const parse = (s: string): unknown => {
  const v = JSON.parse(s) as unknown;
  if (v && typeof v === "object" && "error" in v && typeof (v as { error: unknown }).error === "string" && Object.keys(v).length === 1) throw new Error((v as { error: string }).error);
  return v;
};

function handle(req: CamWorkerRequest): { result: unknown; transfer?: Transferable[] } {
  const t0 = performance.now();
  switch (req.type) {
    case "library":
      return { result: parse(cam.cam_library()) };
    case "feeds":
      return { result: parse(cam.cam_feeds(JSON.stringify(req.input))) };
    case "analyze":
      return { result: parse(cam.cam_analyze(req.positions, req.indices)) };
    case "generate": {
      const out = parse(cam.cam_generate(JSON.stringify(req.job), req.positions, req.indices)) as Record<string, unknown>;
      // gc-cam cannot read a clock in wasm; the worker times the call.
      out.ms = performance.now() - t0;
      return { result: out };
    }
    case "post":
      return { result: parse(cam.cam_post(JSON.stringify(req.post), JSON.stringify(req.program))) };
    case "parse_gcode":
      return { result: parse(cam.cam_parse_gcode(req.text)) };
    case "sim_new":
      return { result: parse(cam.sim_new(JSON.stringify(req.request), req.positions, req.indices)) };
    case "sim_seek": {
      const frame = parse(cam.sim_seek(req.index)) as Record<string, unknown>;
      const heights = cam.sim_heights();
      const ops = cam.sim_ops();
      frame.time = cam.sim_time(req.index, req.rapidRate);
      frame.ms = performance.now() - t0;
      return { result: { frame, heights, ops }, transfer: [heights.buffer, ops.buffer] };
    }
    case "sim_deviation":
      return { result: parse(cam.sim_deviation(req.tolerance)) };
  }
}

self.onmessage = (e: MessageEvent<CamWorkerRequest>) => {
  const req = e.data;
  queue = queue
    .then(() => {
      const { result, transfer } = handle(req);
      self.postMessage({ id: req.id, ok: true, result } satisfies CamWorkerResponse, transfer ?? []);
    })
    .catch((err: unknown) => self.postMessage({ id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) } satisfies CamWorkerResponse));
};
