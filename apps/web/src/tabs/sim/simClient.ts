/**
 * Browser client for the MuJoCo 4.1 simulation Web Worker, plus:
 * - `createBrowserSimRunner()` implementing `@graphicad/ai-core`'s `SimRunner`
 *   so the in-app AI Assistant executes real MuJoCo physics directly in-browser
 *   (and immediately terminates the short-lived worker in `finally`!).
 * - `buildMjzZip()` packing `scene.xml`, `robot.xml`, and `meshes/*.stl` via `fflate`.
 * - `openInMuJoCoLive()` calling `POST /api/sim/live-bundle` with graceful `.mjz` fallback.
 */
import { zipSync, strToU8 } from "fflate";
import type { SimCompileOutput, SimProgram } from "@graphicad/ai-core/src/sim";
import { generateRlBundle } from "@graphicad/ai-core/src/rlExport";
import type { SimRunner, SimRunOutput } from "@graphicad/ai-core/src/simTools";
import { api } from "../../api/http";
import { download, safeFileName } from "../exports";
import type { SimPush, SimSpin } from "./handForces";
import type {
  SimLiveContact,
  SimLiveFrame,
  SimModelMeta,
  SimPerturbTarget,
  SimWorkerRequest,
  SimWorkerResponse,
} from "./simWorker";

export type { SimLiveContact, SimLiveFrame, SimModelMeta, SimPerturbTarget };

interface Pending<T> {
  resolve: (value: T) => void;
  reject: (err: Error) => void;
}

export class SimWorkerClient {
  private worker: Worker | null = null;
  private readonly workerFactory?: () => Worker;
  private nextId = 1;
  private pendingLoad = new Map<number, Pending<{ meta: SimModelMeta; frame: SimLiveFrame }>>();
  private pendingBatch = new Map<number, Pending<SimRunOutput>>();
  private frameListeners = new Set<(frame: SimLiveFrame) => void>();
  private errorListeners = new Set<(error: string) => void>();
  private disposed = false;

  constructor(workerFactory?: () => Worker) {
    this.workerFactory = workerFactory;
    this.spawnWorker();
  }

  private spawnWorker(): void {
    if (this.disposed) return;
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.worker = this.workerFactory
      ? this.workerFactory()
      : new Worker(new URL("./simWorker.ts", import.meta.url), { type: "module" });
    this.worker.onmessage = (ev: MessageEvent<SimWorkerResponse>) => this.handleMessage(ev.data);
    this.worker.onerror = (ev) => {
      const err = new Error(ev.message || "Simulation worker failed");
      this.rejectAll(err);
      for (const cb of this.errorListeners) cb(err.message);
    };
  }

  private handleMessage(msg: SimWorkerResponse): void {
    if (this.disposed) return;
    switch (msg.type) {
      case "loaded": {
        const p = this.pendingLoad.get(msg.id);
        if (p) {
          this.pendingLoad.delete(msg.id);
          p.resolve({ meta: msg.meta, frame: msg.frame });
        }
        for (const cb of this.frameListeners) cb(msg.frame);
        return;
      }
      case "frame":
        for (const cb of this.frameListeners) cb(msg.frame);
        return;
      case "batchResult": {
        const p = this.pendingBatch.get(msg.id);
        if (p) {
          this.pendingBatch.delete(msg.id);
          p.resolve(msg.result);
        }
        return;
      }
      case "error": {
        const err = new Error(msg.error);
        const isOom = /allocate memory|webassembly memory|cannot enlarge memory|out of memory/i.test(msg.error);
        if (isOom) {
          // WASM linear memory never shrinks inside a worker: respawn cleanly so retries start with a fresh heap.
          this.spawnWorker();
        }
        if (msg.id != null) {
          const pl = this.pendingLoad.get(msg.id);
          if (pl) {
            this.pendingLoad.delete(msg.id);
            pl.reject(err);
            return;
          }
          const pb = this.pendingBatch.get(msg.id);
          if (pb) {
            this.pendingBatch.delete(msg.id);
            pb.reject(err);
            return;
          }
        }
        for (const cb of this.errorListeners) cb(msg.error);
        return;
      }
    }
  }

  private rejectAll(err: Error): void {
    for (const p of this.pendingLoad.values()) p.reject(err);
    this.pendingLoad.clear();
    for (const p of this.pendingBatch.values()) p.reject(err);
    this.pendingBatch.clear();
  }

  private post(msg: SimWorkerRequest): void {
    if (this.disposed || !this.worker) return;
    this.worker.postMessage(msg);
  }

  load(compiled: SimCompileOutput, programs: SimProgram[]): Promise<{ meta: SimModelMeta; frame: SimLiveFrame }> {
    if (this.disposed || !this.worker) return Promise.reject(new Error("Simulation worker is disposed."));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pendingLoad.set(id, { resolve, reject });
      this.post({
        type: "load",
        id,
        runnableXml: compiled.runnableXml,
        meshFiles: compiled.workerMeshFiles ?? compiled.meshFiles,
        programs,
        jointMap: compiled.jointMap,
        propMap: compiled.propMap,
        bodyMap: compiled.bodyMap,
      });
    });
  }

  play(): void {
    this.post({ type: "play" });
  }

  pause(): void {
    this.post({ type: "pause" });
  }

  step(count = 1): void {
    this.post({ type: "step", count });
  }

  reset(): void {
    this.post({ type: "reset" });
  }

  setSpeed(rate: number): void {
    this.post({ type: "setSpeed", rate });
  }

  setPrograms(programs: SimProgram[]): void {
    this.post({ type: "setPrograms", programs });
  }

  setCtrl(index: number, value: number): void {
    this.post({ type: "setCtrl", index, value });
  }

  setAllCtrl(values: number[]): void {
    this.post({ type: "setAllCtrl", values });
  }

  clearManualCtrl(): void {
    this.post({ type: "clearManualCtrl" });
  }

  seek(historyIndex: number): void {
    this.post({ type: "seek", historyIndex });
  }

  setPerturb(perturb: SimPerturbTarget | null): void {
    this.post({ type: "setPerturb", perturb });
  }

  setPush(push: SimPush | null): void {
    this.post({ type: "setPush", push });
  }

  setSpin(spin: SimSpin | null): void {
    this.post({ type: "setSpin", spin });
  }

  runBatch(opts: { duration: number; captureTimes?: number[]; programs?: SimProgram[] }): Promise<SimRunOutput> {
    if (this.disposed || !this.worker) return Promise.reject(new Error("Simulation worker is disposed."));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pendingBatch.set(id, { resolve, reject });
      this.post({
        type: "runBatch",
        id,
        duration: opts.duration,
        captureTimes: opts.captureTimes,
        programs: opts.programs,
      });
    });
  }

  onFrame(cb: (frame: SimLiveFrame) => void): () => void {
    this.frameListeners.add(cb);
    return () => {
      this.frameListeners.delete(cb);
    };
  }

  onError(cb: (error: string) => void): () => void {
    this.errorListeners.add(cb);
    return () => {
      this.errorListeners.delete(cb);
    };
  }

  /** Terminate the Web Worker immediately so OS RAM is 100% reclaimed. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.rejectAll(new Error("Simulation worker disposed."));
    this.frameListeners.clear();
    this.errorListeners.clear();
    this.worker?.terminate();
    this.worker = null;
  }
}

// ------------------------------------------------------------------ AI SimRunner

/**
 * Browser `SimRunner` for `@graphicad/ai-core`'s `run_physics_sim` tool.
 * Spawns a short-lived dedicated MuJoCo worker, runs the batch simulation,
 * and terminates the worker immediately in `finally` to reclaim all WASM memory.
 */
export function createBrowserSimRunner(): SimRunner {
  return {
    async run(input) {
      const client = new SimWorkerClient();
      try {
        await client.load(input, input.programs);
        return await client.runBatch({
          duration: input.duration,
          captureTimes: input.capture_times,
          programs: input.programs,
        });
      } finally {
        client.dispose();
      }
    },
  };
}

// ------------------------------------------------------------------ .mjz archive & MuJoCo Live handoff

/** Encode arbitrary binary bytes as base64 safely (chunked to avoid call-stack overflow). */
export function uint8ToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(""));
}

/** Pack `scene.xml`, `robot.xml`, and `meshes/*.stl` into a downloadable `.mjz` zip archive. */
export function buildMjzZip(compiled: Pick<SimCompileOutput, "sceneXml" | "robotXml" | "meshFiles">): Uint8Array {
  const entries: Record<string, Uint8Array> = {
    "scene.xml": strToU8(compiled.sceneXml),
    "robot.xml": strToU8(compiled.robotXml),
  };
  for (const [filename, data] of Object.entries(compiled.meshFiles)) {
    entries[`meshes/${filename}`] = data;
  }
  return zipSync(entries, { level: 6 });
}

export function downloadMjz(compiled: Pick<SimCompileOutput, "sceneXml" | "robotXml" | "meshFiles">, name: string): void {
  const zip = buildMjzZip(compiled);
  const copy = new Uint8Array(zip.byteLength);
  copy.set(zip);
  download(new Blob([copy], { type: "application/zip" }), `${safeFileName(name || "simulation")}.mjz`);
}

/** Pack an RL experiment bundle (Gymnasium env.py, SB3 PPO, JAX MJX, MJCF & meshes) into a downloadable `.zip`. */
export function downloadRlBundle(compiled: SimCompileOutput, name: string): void {
  const bundle = generateRlBundle(compiled, { robotName: name || "robot" });
  const entries: Record<string, Uint8Array> = {};
  for (const [k, text] of Object.entries(bundle.textFiles)) {
    entries[k] = strToU8(text);
  }
  for (const [filename, data] of Object.entries(bundle.binaryFiles)) {
    entries[`meshes/${filename}`] = data;
  }
  const zip = zipSync(entries, { level: 6 });
  const copy = new Uint8Array(zip.byteLength);
  copy.set(zip);
  download(new Blob([copy], { type: "application/zip" }), `${safeFileName(name || "robot")}_rl_bundle.zip`);
}

interface LiveBundleResponse {
  bundle_id?: string;
  model_url?: string;
  live_url: string;
  expires_at?: number;
}

/**
 * Upload an ephemeral bundle to `POST /api/sim/live-bundle` (STLs encoded as `base64:...`)
 * and open `https://live.mujoco.org/?model=...` in a new tab.
 * Falls back gracefully to downloading a `.mjz` zip archive when offline or on local mode.
 */
export async function openInMuJoCoLive(
  compiled: Pick<SimCompileOutput, "sceneXml" | "robotXml" | "meshFiles">,
  name = "simulation",
): Promise<{ mode: "live"; url: string } | { mode: "download" }> {
  const files: Record<string, string> = {
    "scene.xml": compiled.sceneXml,
    "robot.xml": compiled.robotXml,
  };
  for (const [filename, data] of Object.entries(compiled.meshFiles)) {
    files[`meshes/${filename}`] = `base64:${uint8ToBase64(data)}`;
  }

  try {
    const res = await api<LiveBundleResponse>("POST", "/sim/live-bundle", {
      name,
      entry: "scene.xml",
      files,
    });
    if (res?.live_url) {
      if (typeof window !== "undefined") {
        window.open(res.live_url, "_blank", "noopener,noreferrer");
      }
      return { mode: "live", url: res.live_url };
    }
  } catch {
    // Server unavailable or local mode -> fall back cleanly to local .mjz download.
  }

  downloadMjz(compiled, name);
  return { mode: "download" };
}
