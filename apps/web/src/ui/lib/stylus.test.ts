import { describe, expect, it } from "vitest";
import { coalescedEvents, isPen, isTouch, isTouchOrPen, PALM_REJECT_MS, PalmGuard } from "./stylus";

describe("stylus helpers & PalmGuard", () => {
  it("classifies pen, touch and mouse pointers", () => {
    expect(isPen({ pointerType: "pen" })).toBe(true);
    expect(isPen({ pointerType: "touch" })).toBe(false);
    expect(isTouch({ pointerType: "touch" })).toBe(true);
    expect(isTouchOrPen({ pointerType: "pen" })).toBe(true);
    expect(isTouchOrPen({ pointerType: "touch" })).toBe(true);
    expect(isTouchOrPen({ pointerType: "mouse" })).toBe(false);
  });

  it("rejects all touch contacts while Apple Pencil is pressed", () => {
    const g = new PalmGuard(600);
    g.notePen({ pointerId: 10, pointerType: "pen" }, "down", 1000);
    expect(g.penDown).toBe(true);
    expect(g.isPalmTouch({ pointerType: "touch" }, 1, 1050)).toBe(true);
    expect(g.isPalmTouch({ pointerType: "touch" }, 2, 1050)).toBe(true);
    expect(g.isPalmTouch({ pointerType: "pen" }, 1, 1050)).toBe(false);
    expect(g.isPalmTouch({ pointerType: "mouse" }, 1, 1050)).toBe(false);
  });

  it("rejects stray single-finger palm touches right after pen hover or lift, but allows 2-finger pinch/pan", () => {
    const g = new PalmGuard(PALM_REJECT_MS);
    g.notePen({ pointerId: 10, pointerType: "pen" }, "move", 2000);
    expect(g.penDown).toBe(false);
    expect(g.penRecent(2200)).toBe(true);
    expect(g.isPalmTouch({ pointerType: "touch" }, 1, 2200)).toBe(true);
    expect(g.isPalmTouch({ pointerType: "touch" }, 2, 2200)).toBe(false);
    // Once the rejection window expires, single-finger touch works again.
    expect(g.isPalmTouch({ pointerType: "touch" }, 1, 2000 + PALM_REJECT_MS + 10)).toBe(false);
  });

  it("clears penDown on pointerup / cancel and keeps the grace window", () => {
    const g = new PalmGuard(500);
    g.notePen({ pointerId: 5, pointerType: "pen" }, "down", 100);
    g.notePen({ pointerId: 5, pointerType: "pen" }, "up", 300);
    expect(g.penDown).toBe(false);
    expect(g.isPalmTouch({ pointerType: "touch" }, 1, 500)).toBe(true);
    expect(g.isPalmTouch({ pointerType: "touch" }, 1, 900)).toBe(false);
  });

  it("returns coalesced events when available and falls back to [event]", () => {
    const e1 = { clientX: 1, clientY: 2 } as PointerEvent;
    const e2 = { clientX: 3, clientY: 4 } as PointerEvent;
    const withCoalesced = { getCoalescedEvents: () => [e1, e2] } as unknown as PointerEvent;
    expect(coalescedEvents(withCoalesced)).toEqual([e1, e2]);
    const plain = { clientX: 5, clientY: 6 } as PointerEvent;
    expect(coalescedEvents(plain)).toEqual([plain]);
  });
});
