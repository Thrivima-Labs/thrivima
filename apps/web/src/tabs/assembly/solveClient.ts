/**
 * Off-main-thread assembly mate solver client with latest-wins coalescing so
 * rapid edits or progressive assembly loading never queue stale solves or
 * trigger browser slow-script warnings.
 */
import { local } from "../../kernel/local";
import type { SolveWorkerRequest, SolveWorkerResponse } from "./solve.worker";

export interface SolveWorkerLike {
  postMessage(msg: SolveWorkerRequest): void;
  onmessage: ((e: MessageEvent<SolveWorkerResponse>) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
  terminate(): void;
}

interface PendingSolve {
  id: number;
  assembly: unknown;
  json?: string;
  signal?: AbortSignal;
  onAbort?: () => void;
  resolve: (result: unknown) => void;
  reject: (err: unknown) => void;
}

const abortError = () => new DOMException("The assembly solve was superseded", "AbortError");

const defaultFactory = (): SolveWorkerLike | null =>
  typeof Worker === "undefined"
    ? null
    : (new Worker(new URL("./solve.worker.ts", import.meta.url), { type: "module" }) as unknown as SolveWorkerLike);

let factory: () => SolveWorkerLike | null = defaultFactory;
let worker: SolveWorkerLike | null = null;
let workerDisabled = false;
let nextId = 1;
let inFlight: PendingSolve | null = null;
let queued: PendingSolve | null = null;

export function setSolveWorkerFactory(f: (() => SolveWorkerLike | null) | null): void {
  if (worker) worker.terminate();
  worker = null;
  workerDisabled = false;
  inFlight = null;
  queued = null;
  factory = f ?? defaultFactory;
}

function cleanupJob(job: PendingSolve) {
  if (job.signal && job.onAbort) job.signal.removeEventListener("abort", job.onAbort);
}

function ensureWorker(): SolveWorkerLike | null {
  if (workerDisabled) return null;
  if (worker) return worker;
  try {
    worker = factory();
  } catch {
    worker = null;
  }
  if (!worker) {
    workerDisabled = true;
    return null;
  }
  const fallbackToLocal = (failed: PendingSolve | null, waiting: PendingSolve | null) => {
    if (worker) worker.terminate();
    worker = null;
    workerDisabled = true;
    for (const job of [failed, waiting]) {
      if (!job) continue;
      cleanupJob(job);
      if (job.signal?.aborted) {
        job.reject(abortError());
        continue;
      }
      try {
        job.resolve(local.assemblySolve(job.assembly));
      } catch (err) {
        job.reject(err);
      }
    }
  };
  worker.onmessage = (e) => {
    const job = inFlight;
    inFlight = null;
    if (!e.data.ok && e.data.fatal) {
      const waiting = queued;
      queued = null;
      fallbackToLocal(job && job.id === e.data.id ? job : null, waiting);
      return;
    }
    if (job && job.id === e.data.id) {
      cleanupJob(job);
      if (job.signal?.aborted) job.reject(abortError());
      else if (e.data.ok) job.resolve(e.data.result);
      else job.reject(new Error(e.data.error));
    }
    pump();
  };
  worker.onerror = () => {
    const failed = inFlight;
    const waiting = queued;
    inFlight = null;
    queued = null;
    fallbackToLocal(failed, waiting);
  };
  return worker;
}

function pump() {
  if (inFlight || !queued) return;
  const next = queued;
  queued = null;
  if (next.signal?.aborted) {
    cleanupJob(next);
    next.reject(abortError());
    return;
  }
  const w = ensureWorker();
  if (!w) {
    cleanupJob(next);
    try {
      next.resolve(local.assemblySolve(next.assembly));
    } catch (err) {
      next.reject(err);
    }
    return;
  }
  try {
    next.json ??= JSON.stringify(next.assembly);
    inFlight = next;
    w.postMessage({ id: next.id, json: next.json });
  } catch (err) {
    if (inFlight === next) inFlight = null;
    cleanupJob(next);
    next.reject(err);
    pump();
  }
}

/** Runs `assembly_solve` in a dedicated worker (or falls back to `local.assemblySolve` when Workers are unavailable). */
export function solveAssemblyAsync<T>(assembly: unknown, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) return Promise.reject(abortError());
  const w = ensureWorker();
  if (!w) {
    return Promise.resolve().then(() => {
      if (signal?.aborted) throw abortError();
      return local.assemblySolve<T>(assembly);
    });
  }
  return new Promise<T>((resolve, reject) => {
    const job: PendingSolve = {
      id: nextId++,
      assembly,
      signal,
      resolve: resolve as (v: unknown) => void,
      reject,
    };
    if (signal) {
      job.onAbort = () => {
        if (queued?.id === job.id) {
          queued = null;
          cleanupJob(job);
          job.reject(abortError());
        }
      };
      signal.addEventListener("abort", job.onAbort, { once: true });
    }
    if (queued) {
      const dropped = queued;
      queued = null;
      cleanupJob(dropped);
      dropped.reject(abortError());
    }
    queued = job;
    pump();
  });
}
