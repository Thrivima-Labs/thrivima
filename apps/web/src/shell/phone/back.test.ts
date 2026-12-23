import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** A browser's history, as far as back.ts sees it: entries with a state, and a popstate a moment after a step back. */
function browser() {
  let entries: unknown[] = [null];
  let i = 0;
  const heard = new Set<() => void>();
  const pop = () => heard.forEach((f) => f());
  const history = {
    get state() {
      return entries[i];
    },
    pushState: (s: unknown) => {
      entries = [...entries.slice(0, ++i), s];
    },
    go: (n: number) => void setTimeout(() => ((i = Math.max(0, i + n)), pop()), 5),
  };
  vi.stubGlobal("history", history);
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("addEventListener", (t: string, f: () => void) => t === "popstate" && heard.add(f));
  return {
    back: () => (history.go(-1), vi.advanceTimersByTime(100)),
    /** Another page, as a link opens it: a popstate too, with no state. */
    follow: () => (history.pushState(null), pop(), vi.advanceTimersByTime(100)),
    depth: () => i,
  };
}

let b: ReturnType<typeof browser>;
let openForBack: (o: { close: () => void }) => () => void;
beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  b = browser();
  ({ openForBack } = await import("./back"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Something that opens, and closes when it is told to. */
const sheet = () => {
  const s = { open: true, close: () => {} };
  const off = openForBack({ close: () => s.close() });
  s.close = () => {
    if (!s.open) return;
    s.open = false;
    off();
  };
  return s;
};
const later = () => vi.advanceTimersByTime(100);

describe("the phone's Back", () => {
  it("closes what is open and stays on the page", () => {
    const s = sheet();
    later();
    expect(b.depth()).toBe(1);
    b.back();
    expect(s.open).toBe(false);
    expect(b.depth()).toBe(0);
  });

  it("closes the question first, then what it was asked over", () => {
    const settings = sheet();
    later();
    const question = sheet();
    later();
    b.back();
    expect([settings.open, question.open]).toEqual([true, false]);
    b.back();
    expect(settings.open).toBe(false);
    expect(b.depth()).toBe(0);
  });

  it("leaves no step behind when it is closed another way", () => {
    const s = sheet();
    later();
    s.close();
    later();
    expect(b.depth()).toBe(0);
  });

  it("a sheet that takes over uses the same step", () => {
    const menu = sheet();
    later();
    const help = sheet();
    menu.close();
    later();
    expect([b.depth(), help.open]).toEqual([1, true]);
    b.back();
    expect(help.open).toBe(false);
    expect(b.depth()).toBe(0);
  });

  it("passes over the step of a sheet the person went on from", () => {
    sheet();
    later();
    b.follow();
    expect(b.depth()).toBe(2);
    b.back();
    expect(b.depth()).toBe(0);
  });

  it("does not hold the person when something will not close", () => {
    openForBack({ close: () => {} });
    later();
    b.back();
    later();
    expect(b.depth()).toBe(0);
  });
});
