import { afterEach, describe, expect, it, vi } from "vitest";
import { setActiveLocal } from "../local/activeSession";
import { closeTour, isRunning, runStep, startTour, STEPS, tourState } from "./tour";

describe("guest tour cancellation", () => {
  afterEach(() => {
    closeTour();
    setActiveLocal(null);
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("closeTour cancels a running talk step, clears talkTimer, avoids post-close mutations, and allows immediate restart", async () => {
    vi.useFakeTimers();
    const apply = vi.fn(() => true);
    const fakeSession = {
      doc: () => ({ tabs: { ps1: { kind: { type: "part_studio", variables: { width: "170 mm" } } } } }),
      apply,
      subscribe: () => () => {},
    };
    const talkIdx = STEPS.findIndex((s) => s.id === "talk");
    const finishIdx = STEPS.findIndex((s) => s.id === "finish");
    expect(talkIdx).toBeGreaterThan(0);
    expect(finishIdx).toBeGreaterThan(talkIdx);

    // Start in autoplay mode, then jump into the talk step (which waits 10 min and arms a 15 s talkTimer).
    startTour("autoplay");
    closeTour();
    // Seed an active local doc matching state.docId so doTalkForMe() would call apply() if talkTimer ever fired.
    const docId = tourState().docId ?? "doc-tour-test";
    setActiveLocal({ docId, session: fakeSession as never });
    // Put tour in autoplay on talk step.
    const stepPromise = runStep(talkIdx);
    expect(isRunning()).toBe(true);
    expect(tourState().states[talkIdx]).toBe("running");

    // Closing mid-step must immediately release `running`, cancel the 15s talkTimer, and clear "running" state.
    closeTour();
    expect(isRunning()).toBe(false);
    expect(tourState().phase).toBe("off");
    expect(tourState().states[talkIdx]).toBe("todo");

    await stepPromise;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(apply).not.toHaveBeenCalled();
    expect(tourState().states[talkIdx]).toBe("todo");
    expect(tourState().message).toBeNull();

    // Restarting immediately after closeTour must not deadlock behind the old step.
    await runStep(finishIdx);
    expect(tourState().states[finishIdx]).toBe("done");
    expect(isRunning()).toBe(false);
  });
});
