import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Ticket } from "./making";

const askEarly = vi.hoisted(() => vi.fn());
vi.mock("../../ai/agent/early", () => ({ askEarly }));

const ask = (docId: string, words = "a hook") => ({ docId, words, branch: null, started: 1 });
/** A request on its way; `over`: it waited too long and gave its coins back. */
const onItsWay = (o: { over?: boolean } = {}) => {
  const early = { requestId: "r1", model: vi.fn(), take: vi.fn(() => !o.over), stop: vi.fn() };
  askEarly.mockImplementationOnce(async (t: Ticket) => void (t.early = early));
  return early;
};
let m: typeof import("./making");
beforeEach(async () => {
  vi.resetModules();
  m = await import("./making");
});
afterEach(() => m.endMaking());

describe("the card of a design on its way", () => {
  it("goes after a minute with nothing coming, and stays for as long as there is no internet", () => {
    vi.useFakeTimers();
    const net = { onLine: false };
    vi.stubGlobal("navigator", net);
    try {
      m.beginMaking("a hook", "Hook");
      vi.advanceTimersByTime(5 * 60_000);
      expect(m.makingNow()?.words).toBe("a hook");
      m.noteMaking(null, { offline: true });
      expect(m.makingNow()?.live.offline).toBe(true);
      net.onLine = true;
      vi.advanceTimersByTime(5000);
      expect(m.makingNow()).toBeNull();
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});

describe("the request sent from the home", () => {
  it("is its chat's from there on, for the same words only", async () => {
    const early = onItsWay();
    await m.sendEarly(ask("d1"));
    expect(m.takeEarly("d2", "a hook")).toBeNull();
    expect(m.takeEarly("d1", "a hook")).toMatchObject({ early, started: 1 });
    expect([early.take.mock.calls.length, early.stop.mock.calls.length]).toEqual([1, 0]);
    const other = onItsWay();
    await m.sendEarly(ask("d3"));
    expect(m.takeEarly("d3", "a cup")?.early).toBeNull();
    expect(other.stop).toHaveBeenCalledOnce();
  });

  it("is not handed over once it has given its coins back: its id is spent", async () => {
    onItsWay({ over: true });
    await m.sendEarly(ask("d1"));
    // The time of the tap still counts for what the card says.
    expect(m.takeEarly("d1", "a hook")).toMatchObject({ early: null, started: 1 });
  });

  it("is stopped when another takes its place", async () => {
    const first = onItsWay();
    await m.sendEarly(ask("d1"));
    onItsWay();
    await m.sendEarly(ask("d2"));
    expect(first.stop).toHaveBeenCalledOnce();
  });
});

describe("a design stopped on the home's card", () => {
  it("does not answer in the chat that was opening, and does once it is put back and opened again", async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal("requestAnimationFrame", () => 0);
      m.beginMaking("a hook", "Hook");
      m.makingIn("d1", async () => undefined);
      const opening = performance.now();
      vi.advanceTimersByTime(500);
      m.stopMaking();
      expect([m.makingStopped("d1"), m.makingStopped("d1", opening), m.makingStopped("d2"), m.makingStopped(undefined)]).toEqual([true, true, false, false]);
      vi.advanceTimersByTime(500);
      expect(m.makingStopped("d1", performance.now())).toBe(false);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});
