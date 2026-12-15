/**
 * Worker client with latest-wins scheduling: while a rebuild runs, only the
 * newest pending request is kept, so fast typing never queues stale work.
 */
import type { MeshDiff, MeshIn } from "@graphicad/geometry";
import type { EvaluateResult, WorkerRequest, WorkerResponse } from "./protocol";

type Pending = { req: WorkerRequest; resolve: (r: EvaluateResult) => void; reject: (e: Error) => void };

export class KernelClient {
  private worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  private nextId = 1;
  private busy = false;
  private evalId: number | null = null;
  private queued: Pending | null = null;
  private inflight = new Map<number, Pending | { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  readonly ready: Promise<void>;

  constructor() {
    let markReady!: () => void;
    let failReady!: (e: Error) => void;
    let readySettled = false;
    this.ready = new Promise((r, j) => {
      markReady = () => {
        if (readySettled) return;
        readySettled = true;
        r();
      };
      failReady = (e: Error) => {
        if (readySettled) return;
        readySettled = true;
        j(e);
      };
    });
    this.ready.catch(() => undefined);
    this.worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const msg = e.data;
      if (msg.type === "ready") return markReady();
      const p = this.inflight.get(msg.id);
      this.inflight.delete(msg.id);
      if (msg.type === "result") (p as Pending | undefined)?.resolve(msg.result);
      else if (msg.type === "export" || msg.type === "ok") p?.resolve(msg as never);
      else if (msg.type === "mesh_diff") p?.resolve(msg.diff as never);
      else if (msg.type === "error") p?.reject(new Error(msg.message));
      if (msg.id === this.evalId) {
        this.evalId = null;
        this.busy = false;
        this.pump();
      }
    };
    this.worker.onerror = (ev: ErrorEvent) => {
      const err = new Error(ev.message || "OpenSCAD worker crashed");
      failReady(err);
      this.evalId = null;
      this.busy = false;
      if (this.queued) {
        const q = this.queued;
        this.queued = null;
        q.reject(err);
      }
      for (const p of this.inflight.values()) p.reject(err);
      this.inflight.clear();
    };
  }

  /** Rebuild; resolves with the result, or rejects with "superseded" if a newer call replaced it. */
  evaluate(src: string, overrides: Record<string, unknown>): Promise<EvaluateResult> {
    return new Promise((resolve, reject) => {
      if (this.queued) this.queued.reject(new Error("superseded"));
      this.queued = { req: { id: this.nextId++, type: "evaluate", src, overrides }, resolve, reject };
      this.pump();
    });
  }

  private pump() {
    if (this.busy || !this.queued) return;
    const p = this.queued;
    this.queued = null;
    this.busy = true;
    this.evalId = p.req.id;
    this.inflight.set(p.req.id, p);
    try {
      this.worker.postMessage(p.req);
    } catch (e) {
      this.inflight.delete(p.req.id);
      this.evalId = null;
      this.busy = false;
      p.reject(e instanceof Error ? e : new Error(String(e)));
      this.pump();
    }
  }

  dispose() {
    this.worker.terminate();
    this.evalId = null;
    this.busy = false;
    if (this.queued) {
      const q = this.queued;
      this.queued = null;
      q.reject(new Error("disposed"));
    }
    for (const p of this.inflight.values()) p.reject(new Error("disposed"));
    this.inflight.clear();
  }

  /** Upload a file for import()/surface(). */
  addFile(name: string, bytes: Uint8Array): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.inflight.set(id, { resolve, reject });
      this.worker.postMessage({ id, type: "file", name, bytes } satisfies WorkerRequest, [bytes.buffer]);
    });
  }

  /** Added/removed material between two sets of closed meshes (Manifold, in the worker). */
  meshDiff(before: MeshIn[], after: MeshIn[]): Promise<MeshDiff> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.inflight.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker.postMessage({ id, type: "mesh_diff", before, after } satisfies WorkerRequest);
    });
  }

  export(format: "stl" | "3mf"): Promise<{ bytes: Uint8Array; mime: string }> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.inflight.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker.postMessage({ id, type: "export", format } satisfies WorkerRequest);
    });
  }
}
