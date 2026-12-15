/**
 * Assembly clash and contact checks, off the main thread.
 *
 * The parry-based gc-wasm-interference module runs in its own module worker,
 * created on the first call: nothing here is in the first-load bundle (import
 * this file dynamically from UI code). Each geometry key is uploaded once per
 * page; later calls send only ids and transforms. A key must therefore name
 * one exact mesh: include the part version (or a content hash) in it.
 */

export interface InterferenceMesh {
  id: string;
  /** Cache key of the mesh; instances of the same part share it. */
  geometry: string;
  /** Part-space mm, xyz. */
  positions: Float32Array;
  /** null: `positions` is a triangle soup (0, 1, 2, …). */
  indices: Uint32Array | null;
  /** Row-major 4×4, part → assembly. */
  transform: number[];
}
export interface Clash {
  a: string;
  b: string;
  /** mm³ (0 when only a thin crossing was found). */
  volume_estimate: number;
  /** mm. */
  penetration_depth: number;
  point: [number, number, number];
}
export interface Contact {
  a: string;
  b: string;
  /** Closest surface distance, mm; 0 when the surfaces cross or one solid holds the other. */
  distance: number;
  /** The solids interpenetrate deeper than 0.02 mm (the clash test on a coarse grid). */
  overlap: boolean;
  /** Estimated penetration depth when `overlap`, mm; else 0. */
  depth: number;
}
export interface InterferenceOptions {
  /** Report clashes (default true). */
  clashes?: boolean;
  /** Report pairs within this distance (mm); omitted = no contact pass. */
  contacts?: number;
  /** Only these pairs (a selection). */
  pairs?: [string, string][];
  /** Overlaps up to this deep (mm) are touching, not clashes. Default 0.02. */
  tolerance?: number;
  /** Grid samples per axis for the overlap volume. Default 16. */
  resolution?: number;
}
export interface InterferenceResult {
  clashes: Clash[];
  contacts: Contact[];
  /** Wall time of this call (worker start and geometry upload included), ms. */
  ms: number;
}

export type InterferenceWorkerRequest =
  | { id: number; type: "add"; key: string; positions: Float32Array; indices: Uint32Array }
  | { id: number; type: "clear" }
  | { id: number; type: "check"; request: string }
  | { id: number; type: "cam"; assembly: string; request: string };
export type InterferenceWorkerResponse = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string };

interface CheckOutput {
  clashes: Clash[];
  contacts: Contact[];
  missing?: string[];
  ms: number;
}

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
/** Geometry keys already posted to the worker (posting order guarantees they arrive before any later check). */
const sent = new Set<string>();

function getWorker(): Worker {
  if (worker) return worker;
  const w = new Worker(new URL("./interference.worker.ts", import.meta.url), { type: "module" });
  w.onmessage = (e: MessageEvent<InterferenceWorkerResponse>) => {
    const r = e.data;
    const p = pending.get(r.id);
    if (!p) return;
    pending.delete(r.id);
    if (r.ok) p.resolve(r.result);
    else p.reject(new Error(r.error));
  };
  w.onerror = (e) => {
    // A failed load (wasm fetch, init) rejects everything in flight; the next call starts over.
    const err = new Error(e.message || "interference worker failed");
    for (const p of pending.values()) p.reject(err);
    pending.clear();
    sent.clear();
    worker?.terminate();
    worker = null;
  };
  worker = w;
  return w;
}

function send(msg: InterferenceWorkerRequest, transfer: Transferable[] = []): Promise<unknown> {
  const w = getWorker();
  return new Promise((resolve, reject) => {
    pending.set(msg.id, { resolve, reject });
    w.postMessage(msg, transfer);
  });
}

/**
 * The geometry uploads a call needs: one per key not yet sent, as copies (the
 * caller's buffers are never transferred away), with null indices as an empty
 * array (the wasm side reads that as a triangle soup).
 */
export function planUploads(meshes: readonly InterferenceMesh[], alreadySent: ReadonlySet<string>): { key: string; positions: Float32Array; indices: Uint32Array }[] {
  const out: { key: string; positions: Float32Array; indices: Uint32Array }[] = [];
  const seen = new Set<string>();
  for (const m of meshes) {
    if (alreadySent.has(m.geometry) || seen.has(m.geometry)) continue;
    seen.add(m.geometry);
    out.push({ key: m.geometry, positions: new Float32Array(m.positions), indices: m.indices ? new Uint32Array(m.indices) : new Uint32Array(0) });
  }
  return out;
}

/** The `check` request JSON (exported for tests). */
export function checkRequest(meshes: readonly InterferenceMesh[], opts: InterferenceOptions = {}): string {
  const options: { tolerance?: number; resolution?: number } = {};
  if (opts.tolerance !== undefined) options.tolerance = opts.tolerance;
  if (opts.resolution !== undefined) options.resolution = opts.resolution;
  return JSON.stringify({
    instances: meshes.map((m) => {
      if (m.transform.length !== 16) throw new Error(`instance ${m.id}: transform must have 16 numbers`);
      return { id: m.id, geometry: m.geometry, transform: m.transform };
    }),
    clashes: opts.clashes ?? true,
    ...(opts.contacts !== undefined ? { contacts: opts.contacts } : {}),
    options,
    ...(opts.pairs ? { pairs: opts.pairs } : {}),
  });
}

/** Clashes (and, with `contacts`, touching pairs) among `meshes`. Loads the worker and wasm on first use. */
export async function checkInterference(meshes: InterferenceMesh[], opts: InterferenceOptions = {}): Promise<InterferenceResult> {
  const t0 = performance.now();
  const request = checkRequest(meshes, opts);
  const adds: Promise<unknown>[] = [];
  for (const u of planUploads(meshes, sent)) {
    sent.add(u.key);
    adds.push(send({ id: nextId++, type: "add", key: u.key, positions: u.positions, indices: u.indices }, [u.positions.buffer, u.indices.buffer]));
  }
  const [out] = (await Promise.all([send({ id: nextId++, type: "check", request }), ...adds])) as [CheckOutput, ...unknown[]];
  return { clashes: out.clashes, contacts: out.contacts, ms: performance.now() - t0 };
}

/**
 * Cam kinematics (gc-assembly cam.rs, wasm `assembly_cam`) in the same worker: `{ op: "setup" | "inspect" |
 * "explain", … }` on an assembly's solver input. Refusals come back as `{ error }` with the reason and the angle.
 */
export function camKinematics(asm: unknown, request: unknown): Promise<unknown> {
  return send({ id: nextId++, type: "cam", assembly: JSON.stringify(asm), request: JSON.stringify(request) });
}

/** Forget every cached mesh (e.g. after parts were rebuilt under the same keys). */
export async function clearInterferenceGeometry(): Promise<void> {
  sent.clear();
  if (worker) await send({ id: nextId++, type: "clear" });
}
