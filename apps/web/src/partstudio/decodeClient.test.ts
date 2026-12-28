import { afterEach, describe, expect, it } from "vitest";
import { decodeResponse, setDecodeWorkerFactory, type DecodeWorker } from "./decodeClient";
import { decodeRegenText, handleDecodeRequest, type DecodeReply, type DecodeRequest } from "./regenDecode";
import { response, serverBody } from "./regenFixtures";

/** A worker stand-in that runs the real handler and posts back the way a Worker does (cloned, buffers moved). */
function fakeWorker(opts: { hold?: boolean; crash?: boolean } = {}) {
  const held: (() => void)[] = [];
  const w: DecodeWorker & { held: typeof held; posted: number; moved: number } = {
    held,
    posted: 0,
    onmessage: null,
    onerror: null,
    terminate() {},
    moved: 0,
    postMessage(msg: DecodeRequest, transfer?: Transferable[]) {
      w.posted++;
      w.moved += transfer?.length ?? 0;
      if (opts.crash) {
        queueMicrotask(() => w.onerror?.({ message: "boom" } as ErrorEvent));
        return;
      }
      void handleDecodeRequest(msg).then(({ reply, transfer }) => {
        const deliver = () => w.onmessage?.({ data: structuredClone(reply, { transfer }) } as MessageEvent<DecodeReply>);
        if (opts.hold) held.push(deliver);
        else deliver();
      });
    },
  };
  return w;
}

const text = JSON.stringify(response([serverBody("a", 1, "00000000000000aa"), serverBody("b", 2)]));

afterEach(() => setDecodeWorkerFactory(null));

describe("decodeResponse", () => {
  it("decodes on the main thread where there is no Worker (node)", async () => {
    setDecodeWorkerFactory(() => null);
    const d = await decodeResponse(new Blob([text]));
    expect(d.where).toBe("main");
    expect(d.result).toEqual(decodeRegenText(text));
  });

  it("takes the response as bytes and moves them to the worker", async () => {
    const w = fakeWorker();
    setDecodeWorkerFactory(() => w);
    const d = await decodeResponse(new TextEncoder().encode(text).buffer as ArrayBuffer);
    expect(d.where).toBe("worker");
    expect(w.moved).toBe(1);
    expect(d.result).toEqual(decodeRegenText(text));
    setDecodeWorkerFactory(() => null);
    expect((await decodeResponse(new TextEncoder().encode(text).buffer as ArrayBuffer)).result).toEqual(decodeRegenText(text));
  });

  it("decodes in the worker, with the same result as the main thread", async () => {
    const w = fakeWorker();
    setDecodeWorkerFactory(() => w);
    const d = await decodeResponse(new Blob([text]));
    expect(d.where).toBe("worker");
    expect(w.posted).toBe(1);
    expect(d.result).toEqual(decodeRegenText(text));
  });

  it("drops a superseded answer: the abort rejects at once and the late reply is ignored", async () => {
    const w = fakeWorker({ hold: true });
    setDecodeWorkerFactory(() => w);
    const ac = new AbortController();
    const p = decodeResponse(new Blob([text]), ac.signal);
    await new Promise((r) => setTimeout(r, 10));
    ac.abort();
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
    // The worker answers after all; nothing is waiting for it and nothing throws.
    for (const deliver of w.held) deliver();
  });

  it("falls back to the main thread when the worker dies, for the job it held and after", async () => {
    const w = fakeWorker({ crash: true });
    let made = 0;
    setDecodeWorkerFactory(() => (made++, w));
    const d = await decodeResponse(new Blob([text]));
    expect(d.where).toBe("main");
    expect(d.result).toEqual(decodeRegenText(text));
    const again = await decodeResponse(new Blob([text]));
    expect(again.where).toBe("main");
    expect(made).toBe(1);
  });

  it("rejects a body that is not JSON", async () => {
    setDecodeWorkerFactory(() => fakeWorker());
    await expect(decodeResponse(new Blob(["<html>"]))).rejects.toThrow();
  });
});
