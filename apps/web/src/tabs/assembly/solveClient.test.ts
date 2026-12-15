import { afterEach, describe, expect, it, vi } from "vitest";
import { local } from "../../kernel/local";
import { setSolveWorkerFactory, solveAssemblyAsync, type SolveWorkerLike } from "./solveClient";
import type { SolveWorkerRequest, SolveWorkerResponse } from "./solve.worker";

class FakeWorker implements SolveWorkerLike {
  posted: SolveWorkerRequest[] = [];
  onmessage: ((e: MessageEvent<SolveWorkerResponse>) => void) | null = null;
  onerror: ((e: ErrorEvent) => void) | null = null;
  terminated = false;

  postMessage(msg: SolveWorkerRequest) {
    this.posted.push(msg);
  }
  replyOk(id: number, result: unknown) {
    this.onmessage?.({ data: { id, ok: true, result } } as MessageEvent<SolveWorkerResponse>);
  }
  replyFatal(id: number, error: string) {
    this.onmessage?.({ data: { id, ok: false, error, fatal: true } } as MessageEvent<SolveWorkerResponse>);
  }
  terminate() {
    this.terminated = true;
  }
}

describe("solveClient", () => {
  afterEach(() => {
    setSolveWorkerFactory(null);
  });

  it("coalesces superseded solves while one is in flight (latest wins)", async () => {
    const fw = new FakeWorker();
    setSolveWorkerFactory(() => fw);

    const p1 = solveAssemblyAsync({ step: 1 });
    const p2 = solveAssemblyAsync({ step: 2 });
    const p3 = solveAssemblyAsync({ step: 3 });

    // Only #1 is posted immediately; #2 is superseded by #3 before dispatch.
    expect(fw.posted).toHaveLength(1);
    expect(JSON.parse(fw.posted[0].json)).toEqual({ step: 1 });

    await expect(p2).rejects.toMatchObject({ name: "AbortError" });

    fw.replyOk(fw.posted[0].id, { status: "solved", dof: 0 });
    await expect(p1).resolves.toEqual({ status: "solved", dof: 0 });

    // #3 dispatches right after #1 finishes.
    expect(fw.posted).toHaveLength(2);
    expect(JSON.parse(fw.posted[1].json)).toEqual({ step: 3 });

    fw.replyOk(fw.posted[1].id, { status: "solved", dof: 2 });
    await expect(p3).resolves.toEqual({ status: "solved", dof: 2 });
  });

  it("cancels queued solves via AbortSignal without posting to worker", async () => {
    const fw = new FakeWorker();
    setSolveWorkerFactory(() => fw);

    const p1 = solveAssemblyAsync({ step: 1 });
    const ac = new AbortController();
    const p2 = solveAssemblyAsync({ step: 2 }, ac.signal);
    ac.abort();

    await expect(p2).rejects.toMatchObject({ name: "AbortError" });
    fw.replyOk(fw.posted[0].id, { status: "ok" });
    await expect(p1).resolves.toEqual({ status: "ok" });
    expect(fw.posted).toHaveLength(1);
  });

  it("clears inFlight if postMessage throws so subsequent solves are not wedged", async () => {
    const fw = new FakeWorker();
    let failFirst = true;
    const origPost = fw.postMessage.bind(fw);
    fw.postMessage = (msg) => {
      if (failFirst) {
        failFirst = false;
        throw new Error("structured clone failed");
      }
      origPost(msg);
    };
    setSolveWorkerFactory(() => fw);

    await expect(solveAssemblyAsync({ step: 1 })).rejects.toThrow("structured clone failed");
    const p2 = solveAssemblyAsync({ step: 2 });
    expect(fw.posted).toHaveLength(1);
    fw.replyOk(fw.posted[0].id, { status: "solved", dof: 0 });
    await expect(p2).resolves.toEqual({ status: "solved", dof: 0 });
  });

  it("terminates worker and falls back to local.assemblySolve on fatal WASM init failure", async () => {
    const fw = new FakeWorker();
    setSolveWorkerFactory(() => fw);
    const spy = vi.spyOn(local, "assemblySolve").mockImplementation((asm) => ({ status: "local", asm }) as never);
    try {
      const p1 = solveAssemblyAsync({ step: 1 });
      const p2 = solveAssemblyAsync({ step: 2 });
      expect(fw.posted).toHaveLength(1);
      fw.replyFatal(fw.posted[0].id, "wasm init failed");
      await expect(p1).resolves.toEqual({ status: "local", asm: { step: 1 } });
      await expect(p2).resolves.toEqual({ status: "local", asm: { step: 2 } });
      expect(fw.terminated).toBe(true);
      // Subsequent calls go straight to local fallback without recreating the worker.
      await expect(solveAssemblyAsync({ step: 3 })).resolves.toEqual({ status: "local", asm: { step: 3 } });
      expect(spy).toHaveBeenCalledTimes(3);
    } finally {
      spy.mockRestore();
    }
  });
});
