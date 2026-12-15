import { afterEach, describe, expect, it, vi } from "vitest";
import { createPreviewLoop } from "./previewLoop";

afterEach(() => {
  vi.useRealTimers();
});

describe("createPreviewLoop", () => {
  it("collapses a burst before the first rebuild into the newest job", async () => {
    vi.useFakeTimers();
    const ran: string[] = [];
    const loop = createPreviewLoop<string>({
      delayMs: 16,
      run: async (job) => {
        ran.push(job);
      },
    });
    loop.set("2 mm");
    loop.set("3 mm");
    loop.set("4 mm");
    await vi.advanceTimersByTimeAsync(16);
    expect(ran).toEqual(["4 mm"]);
  });

  it("draws the rebuild in flight, then runs whatever the value is now", async () => {
    vi.useFakeTimers();
    const ran: string[] = [];
    let finish = () => {};
    const loop = createPreviewLoop<string>({
      delayMs: 16,
      run: (job) => {
        ran.push(job);
        return new Promise<void>((resolve) => {
          finish = resolve;
        });
      },
    });
    loop.set("2 mm");
    await vi.advanceTimersByTimeAsync(16);
    expect(ran).toEqual(["2 mm"]);
    loop.set("3 mm");
    loop.set("8 mm");
    expect(ran).toEqual(["2 mm"]);
    const finishFirst = finish;
    finishFirst();
    await vi.advanceTimersByTimeAsync(0);
    expect(ran).toEqual(["2 mm", "8 mm"]);
  });

  it("does not start a rebuild that was cancelled before it was sent", async () => {
    vi.useFakeTimers();
    const ran: string[] = [];
    const loop = createPreviewLoop<string>({
      delayMs: 16,
      run: async (job) => {
        ran.push(job);
      },
    });
    loop.set("2 mm");
    loop.set(null);
    await vi.advanceTimersByTimeAsync(20);
    expect(ran).toEqual([]);
  });

  it("abandons the running rebuild and does not continue with a queued one", async () => {
    vi.useFakeTimers();
    const ran: string[] = [];
    const loop = createPreviewLoop<string>({
      delayMs: 16,
      run: (job, signal) => {
        ran.push(job);
        return new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve());
        });
      },
    });
    loop.set("2 mm");
    await vi.advanceTimersByTimeAsync(16);
    loop.set("9 mm");
    loop.set(null);
    await vi.advanceTimersByTimeAsync(20);
    expect(ran).toEqual(["2 mm"]);
  });

  it("stays busy across a chained rebuild and goes idle when the last one lands", async () => {
    vi.useFakeTimers();
    const events: string[] = [];
    let finish = () => {};
    const loop = createPreviewLoop<string>({
      delayMs: 16,
      onStart: () => events.push("start"),
      onIdle: () => events.push("idle"),
      run: () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    });
    loop.set("2 mm");
    await vi.advanceTimersByTimeAsync(16);
    loop.set("3 mm");
    const finishFirst = finish;
    finishFirst();
    await vi.advanceTimersByTimeAsync(0);
    expect(events).toEqual(["start", "start"]);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(events).toEqual(["start", "start", "idle"]);
  });
});
