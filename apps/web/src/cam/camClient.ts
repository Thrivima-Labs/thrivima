/**
 * The Manufacture tab's kernel: gc-wasm-cam in a module worker created on
 * first use (nothing here is in the first-load bundle). Implements ai-core's
 * CamKernel, so the assistant's CAM tools and the UI share one worker.
 */
import type { CamDeviation, CamKernel, CamOutput, CamSimEvent, CamTool, CamToolpath } from "@graphicad/ai-core";
import type { CamWorkerRequest, CamWorkerResponse } from "./camProtocol";

type Body<T> = T extends unknown ? Omit<T, "id"> : never;

export interface SimInfo { nx: number; ny: number; x0: number; y0: number; cell: number; total: number; bottom: number; top: number }
export interface SimFrame {
  frame: { done: number; total: number; events: CamSimEvent[]; removed: number; pos: [number, number, number] | null; toolpath: number | null; time: number; ms: number };
  heights: Float32Array;
  ops: Uint16Array;
}

let worker: Worker | null = null;
let next = 1;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

function call<T>(req: Body<CamWorkerRequest>, transfer: Transferable[] = []): Promise<T> {
  if (!worker) {
    worker = new Worker(new URL("./camWorker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<CamWorkerResponse>) => {
      const p = pending.get(e.data.id);
      pending.delete(e.data.id);
      if (!p) return;
      if (e.data.ok) p.resolve(e.data.result);
      else p.reject(new Error(e.data.error));
    };
    worker.onerror = (e) => {
      for (const p of pending.values()) p.reject(new Error(e.message || "The CAM worker stopped"));
      pending.clear();
      worker = null;
    };
  }
  const id = next++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    worker!.postMessage({ ...req, id } as CamWorkerRequest, transfer);
  });
}

// Meshes are copied before posting: the caller keeps its arrays for drawing.
const mesh = (positions: Float32Array, indices: Uint32Array) => ({ positions: positions.slice(), indices: indices.slice() });

export const camKernel: CamKernel & {
  analyze(positions: Float32Array, indices: Uint32Array): Promise<CamOutput>;
  simNew(req: { stock: unknown; toolpaths: CamToolpath[]; tools: Record<string, CamTool>; cell?: number }, positions: Float32Array, indices: Uint32Array): Promise<SimInfo>;
  simSeek(index: number, rapidRate: number): Promise<SimFrame>;
  simDeviation(tolerance: number): Promise<CamDeviation>;
  parseGcode(text: string): Promise<{ segments: { tool: number; rpm: number; moves: CamToolpath["moves"] }[]; warnings: string[] }>;
} = {
  library: () => call({ type: "library" }),
  feeds: (input) => call({ type: "feeds", input }),
  analyze: (positions, indices) => call({ type: "analyze", ...mesh(positions, indices) }),
  generate: (job, positions, indices) => call({ type: "generate", job, ...mesh(positions, indices) }),
  post: (post, program) => call({ type: "post", post, program }),
  parseGcode: (text) => call({ type: "parse_gcode", text }),
  simNew: (request, positions, indices) => call({ type: "sim_new", request, ...mesh(positions, indices) }),
  simSeek: (index, rapidRate) => call({ type: "sim_seek", index, rapidRate }),
  simDeviation: (tolerance) => call({ type: "sim_deviation", tolerance }),
  async simulate(req, positions, indices, tolerance) {
    const info = await camKernel.simNew(req, positions, indices);
    const f = await camKernel.simSeek(info.total, 5000);
    const deviation = positions.length ? await camKernel.simDeviation(tolerance) : null;
    return { events: f.frame.events, deviation, total: info.total };
  },
};
