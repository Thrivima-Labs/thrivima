import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DocSession } from "../doc/session";

let simple = true;
vi.mock("../ui/layout/simpleView", () => ({ isSimpleView: () => simple }));
vi.mock("../ui", () => ({ toast: vi.fn() }));
const runs = await import("../ai/agent/runs");
const owner = await import("../ai/agent/requestOwner");
const { dropSessions, endGuestWork, heldSession, HOLD_MS, leaveSession, takeSession } = await import("./heldSessions");

function session() {
  const subs = new Set<() => void>();
  let saving = false;
  const s = { close: vi.fn(), saving: () => saving, subscribe: (f: () => void) => (subs.add(f), () => void subs.delete(f)) };
  return { s: s as unknown as DocSession, close: s.close, subs, save: (now: boolean) => ((saving = now), [...subs].forEach((f) => f())) };
}
const start = (docId = "d1", branch: string | null = "main") => runs.startRun(`doc:${docId}~c@${branch}`, { docId, branch })!;
const end = (ac: AbortController, docId = "d1", branch: string | null = "main") => runs.endRun(`doc:${docId}~c@${branch}`, ac);

beforeEach(() => {
  simple = true;
  vi.useFakeTimers();
});
afterEach(() => {
  dropSessions();
  vi.useRealTimers();
});

describe("leaving a design", () => {
  it("closes its session at once with nothing running, and always outside the simple view", () => {
    const a = session();
    leaveSession(a.s, "d1", "main");
    expect(a.close).toHaveBeenCalledTimes(1);
    const ac = start();
    simple = false;
    const b = session();
    leaveSession(b.s, "d1", "main");
    expect(b.close).toHaveBeenCalledTimes(1);
    runs.documentLeft("d1", "main");
    expect(ac.signal.aborted).toBe(true);
    end(ac);
  });

  it("keeps it for a request until that has ended and its edit is saved", () => {
    const ac = start(), a = session(), changed = vi.fn();
    runs.documentLeft("d1", "main");
    expect(ac.signal.aborted).toBe(false);
    leaveSession(a.s, "d1", "main", changed);
    expect(heldSession("d1", "main")).toBe(a.s);
    expect(heldSession("d1", "other")).toBeNull();
    a.save(true);
    end(ac);
    expect(a.close).not.toHaveBeenCalled();
    a.save(false);
    expect(changed).toHaveBeenCalledTimes(2);
    expect(a.close).toHaveBeenCalledTimes(1);
    expect(heldSession("d1", "main")).toBeNull();
    expect(a.subs.size).toBe(0);
  });

  it("hands the same one to a page that opens the design again", () => {
    const ac = start(), a = session();
    leaveSession(a.s, "d1", "main");
    expect(takeSession("d1", "main")).toBe(a.s);
    end(ac);
    // The page has it now, and closes it.
    expect(a.close).not.toHaveBeenCalled();
    leaveSession(a.s, "d1", "main");
    expect(a.close).toHaveBeenCalledTimes(1);
  });

  it("lets go after a quarter of an hour, and at once when the person signs out", () => {
    const ac = start(), a = session();
    leaveSession(a.s, "d1", "main");
    vi.advanceTimersByTime(HOLD_MS + 1);
    expect(ac.signal.aborted).toBe(true);
    expect(a.close).toHaveBeenCalledTimes(1);
    end(ac);
    const again = start(), b = session();
    leaveSession(b.s, "d1", "main");
    runs.stopAllRuns();
    dropSessions();
    expect([again.signal.aborted, b.close.mock.calls.length, heldSession("d1", "main")]).toEqual([true, 1, null]);
    end(again);
  });

  it("ends what still works on a guest's design when the guest signs in, and leaves an account's own alone", () => {
    owner.noteOwner("guest");
    const guests = start("local-1", null), a = session(), own = start("d2"), b = session();
    leaveSession(a.s, "local-1", null);
    leaveSession(b.s, "d2", "main");
    endGuestWork();
    expect([runs.wasCut(guests), runs.wasCut(own)]).toEqual([true, false]);
    expect([guests.signal.aborted, a.close.mock.calls.length, heldSession("local-1", null)]).toEqual([true, 1, null]);
    expect([own.signal.aborted, b.close.mock.calls.length, heldSession("d2", "main")]).toEqual([false, 0, b.s]);
    // Its coins are the guest's: not asked for before it is known who is here now.
    expect(owner.ownerNow()).toBeNull();
    end(guests, "local-1", null);
    end(own, "d2");
  });
});
