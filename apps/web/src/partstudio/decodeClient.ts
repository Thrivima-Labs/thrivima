/**
 * Where regenerate responses are decoded: one module worker, created on the
 * first response (it is a few KiB and never on first load), or the main
 * thread where there is no Worker (vitest, old embedders) or the worker
 * failed to start. Either way the result is the same (regenDecode.ts).
 *
 * The response goes over as a Blob, which is posted by reference, so the main
 * thread neither reads nor copies the bytes, and still has them if the worker
 * dies and the decode falls back to this thread.
 */
import {
  decodeBatchLineText,
  decodeRegenText,
  type BatchDecodeMeta,
  type DecodedRegen,
  type DecodeReply,
  type DecodeRequest,
} from "./regenDecode";

export interface Decoded {
  result: DecodedRegen;
  /** Handing over, decoding and receiving the result back. */
  ms: number;
  where: "worker" | "main";
}

export interface DecodedBatchLine extends Decoded {
  batch: BatchDecodeMeta;
}

/** The parts of Worker this module uses, so tests can stand in for one. */
export interface DecodeWorker {
  postMessage(msg: DecodeRequest, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<DecodeReply>) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
  terminate(): void;
}

const defaultFactory = (): DecodeWorker | null =>
  typeof Worker === "undefined" ? null : (new Worker(new URL("./regenDecode.worker.ts", import.meta.url), { type: "module" }) as unknown as DecodeWorker);

const defaultPoolSize = (): number => {
  const cores = typeof navigator !== "undefined" ? (navigator.hardwareConcurrency || 2) : 2;
  return Math.min(4, Math.max(1, cores));
};

type OkReply = Extract<DecodeReply, { ok: true }>;
interface PendingJob {
  fallback: () => Promise<OkReply>;
  resolve: (r: OkReply) => void;
  reject: (e: Error) => void;
  where: (w: "worker" | "main") => void;
}
interface WorkerSlot {
  worker: DecodeWorker;
  pending: Map<number, PendingJob>;
}

let factory: () => DecodeWorker | null = defaultFactory;
let poolSize = defaultPoolSize();
/** Empty: none made yet; false: workers disabled/failed (fall back to the main thread for good). */
let pool: WorkerSlot[] | false = [];
let nextId = 1;

/** Tests: use this worker factory (null: no worker), and forget any current workers. */
export function setDecodeWorkerFactory(f: (() => DecodeWorker | null) | null): void {
  if (pool !== false) {
    for (const s of pool) s.worker.terminate();
  }
  pool = [];
  factory = f ?? defaultFactory;
  // Custom test factories frequently count spawns or inject a single mock worker; use 1 slot for them.
  poolSize = f ? 1 : defaultPoolSize();
}

const abortError = () => new DOMException("The regeneration was superseded", "AbortError");

function spawnSlot(): WorkerSlot | null {
  let w: DecodeWorker | null = null;
  try {
    w = factory();
  } catch {
    w = null;
  }
  if (!w) return null;
  const slot: WorkerSlot = { worker: w, pending: new Map() };
  w.onmessage = (e) => {
    const p = slot.pending.get(e.data.id);
    if (!p) return; // superseded: dropped
    slot.pending.delete(e.data.id);
    if (e.data.ok) p.resolve(e.data);
    else p.reject(new Error(e.data.error));
  };
  w.onerror = () => {
    w?.terminate();
    if (pool !== false) {
      const idx = pool.indexOf(slot);
      if (idx >= 0) pool.splice(idx, 1);
      if (pool.length === 0) pool = false;
    }
    const jobs = [...slot.pending.values()];
    slot.pending.clear();
    for (const p of jobs) {
      p.where("main");
      p.fallback().then(p.resolve, (e: Error) => p.reject(e));
    }
  };
  return slot;
}

function acquireSlot(): WorkerSlot | null {
  if (pool === false) return null;
  if (pool.length < poolSize) {
    // Grow lazily on concurrent load instead of spawning 4 workers for a single-part edit.
    const shouldGrow = pool.length === 0 || pool.every((s) => s.pending.size > 0);
    if (shouldGrow) {
      const created = spawnSlot();
      if (!created) {
        if (pool.length === 0) {
          pool = false;
          return null;
        }
      } else {
        pool.push(created);
        return created;
      }
    }
  }
  let best = pool[0];
  for (let i = 1; i < pool.length; i++) {
    if (pool[i].pending.size < best.pending.size) best = pool[i];
  }
  return best ?? null;
}

async function runDecode(
  makeReq: (id: number) => DecodeRequest,
  fallback: (id: number) => Promise<OkReply>,
  signal?: AbortSignal,
): Promise<{ reply: OkReply; ms: number; where: "worker" | "main" }> {
  if (signal?.aborted) throw abortError();
  const t0 = performance.now();
  const slot = acquireSlot();
  if (!slot) {
    const reply = await fallback(0);
    if (signal?.aborted) throw abortError();
    return { reply, ms: performance.now() - t0, where: "main" };
  }
  const id = nextId++;
  let where: "worker" | "main" = "worker";
  const reply = await new Promise<OkReply>((resolve, reject) => {
    const onAbort = () => {
      slot.pending.delete(id);
      reject(abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    slot.pending.set(id, {
      fallback: () => fallback(id),
      resolve: (r) => {
        signal?.removeEventListener("abort", onAbort);
        resolve(r);
      },
      reject: (e) => {
        signal?.removeEventListener("abort", onAbort);
        reject(e);
      },
      where: (x) => (where = x),
    });
    const req = makeReq(id);
    // Hundreds of megabytes for a big import: moved to the worker rather than copied.
    slot.worker.postMessage(req, "body" in req && req.body instanceof ArrayBuffer ? [req.body] : []);
  });
  if (signal?.aborted) throw abortError();
  return { reply, ms: performance.now() - t0, where };
}

/**
 * Decodes a regenerate response body. An aborted signal rejects with an
 * AbortError at once, and the worker's late answer is dropped.
 */
export async function decodeResponse(body: Blob | ArrayBuffer, signal?: AbortSignal): Promise<Decoded> {
  const { reply, ms, where } = await runDecode(
    (id) => ({ id, body }),
    // Without a worker the bytes are still here; a worker that died holding them has taken them along.
    async (id) => ({ id, ok: true, result: decodeRegenText(body instanceof ArrayBuffer ? new TextDecoder().decode(body) : await body.text()) }),
    signal,
  );
  return { result: reply.result, ms, where };
}

/** Decodes one raw NDJSON line from `/regenerate-batch` in the decode worker. */
export async function decodeBatchLine(line: string, signal?: AbortSignal): Promise<DecodedBatchLine> {
  const { reply, ms, where } = await runDecode(
    (id) => ({ id, line }),
    async (id) => {
      const { result, batch } = decodeBatchLineText(line);
      return { id, ok: true, result, batch };
    },
    signal,
  );
  return {
    result: reply.result,
    batch: reply.batch ?? { index: -1, ok: false, message: "missing batch metadata" },
    ms,
    where,
  };
}
