import { describe, expect, it } from "vitest";
import { askTarget, dragSnap, drawerSwipeDismiss, reachAbove, unionRect } from "./chatModel";

describe("phone chat bar helpers", () => {
  it("covers the union of what the chat draws over the canvas, ignoring empty boxes", () => {
    expect(unionRect([])).toBeNull();
    expect(unionRect([{ left: 0, top: 10, right: 0, bottom: 20 }])).toBeNull();
    expect(unionRect([{ left: 8, top: 500, right: 382, bottom: 540 }, { left: 0, top: 530, right: 390, bottom: 560 }, { left: 5, top: 5, right: 5, bottom: 5 }])).toEqual({ left: 0, top: 500, right: 390, bottom: 560 });
  });

  it("measures how far what grows up from the bar reaches above it, for the cards that stand on it", () => {
    expect(reachAbove([], 700)).toBe(0);
    // A hidden overlay measures as an empty box at the top of the page: it reaches nothing.
    expect(reachAbove([{ left: 0, top: 0, right: 0, bottom: 0 }], 700)).toBe(0);
    expect(reachAbove([{ left: 8, top: 652.4, right: 382, bottom: 694 }, { left: 8, top: 610, right: 382, bottom: 646 }], 700)).toBe(90);
    expect(reachAbove([{ left: 8, top: 710, right: 382, bottom: 750 }], 700)).toBe(0);
  });

  it("a drag ends at half, full, or back in the bar", () => {
    expect(dragSnap(330, 0, 600)).toBe("half");
    expect(dragSnap(560, 0, 600)).toBe("full");
    expect(dragSnap(320, -1, 600)).toBe("full");
    // Peek and dismiss have no place in a chat: both collapse it.
    expect(dragSnap(130, 0, 600)).toBe("bar");
    expect(dragSnap(20, 0, 600)).toBe("bar");
  });

  it("slides the Assistant closed on natural downward drags or thumb flicks from half or full", () => {
    // Starting from half (440 px on 710 px room): pulling down ~100 px collapses cleanly.
    expect(dragSnap(340, 0.05, 710, { height: 440, snap: "half" })).toBe("bar");
    // A gentle downward flick from half collapses immediately even after short travel.
    expect(dragSnap(410, 0.45, 710, { height: 440, snap: "half" })).toBe("bar");
    // A small accidental bump (< 64 px, low velocity) snaps back to half.
    expect(dragSnap(415, 0.05, 710, { height: 440, snap: "half" })).toBe("half");
    // Pulling up from half expands to full.
    expect(dragSnap(540, 0, 710, { height: 440, snap: "half" })).toBe("full");
    // Moderate downward flick from full steps to half; decisive fast flick collapses straight to bar.
    expect(dragSnap(650, 0.55, 710, { height: 710, snap: "full" })).toBe("half");
    expect(dragSnap(650, 1.3, 710, { height: 710, snap: "full" })).toBe("bar");
    // Floating right-side drawer (landscape phone / tablet) dismisses on swipe right.
    expect(drawerSwipeDismiss(120, 0.1, 380)).toBe(true);
    expect(drawerSwipeDismiss(40, 0.5, 380)).toBe(true);
    expect(drawerSwipeDismiss(30, 0.05, 380)).toBe(false);
    expect(drawerSwipeDismiss(-50, -0.8, 380)).toBe(false);
  });

  it("sends a Drawing to the Component it is made from, else the last one open, else the first", () => {
    const tabs = [
      { id: "ps1", kind: "part_studio" },
      { id: "ps2", kind: "part_studio" },
      { id: "asm", kind: "assembly" },
      { id: "dwg", kind: "drawing" },
      { id: "bom", kind: "bom" },
    ];
    const uses: Record<string, string[]> = { dwg: ["asm", "ps2"], asm: ["ps1"], bom: ["asm"] };
    const of = (id: string) => uses[id] ?? [];
    expect(askTarget("dwg", tabs, of, "ps1")).toBe("ps2");
    // A BOM names its assembly, which names its parts' Component.
    expect(askTarget("bom", tabs, of, "ps2")).toBe("ps1");
    expect(askTarget("dwg", tabs, () => [], "ps2")).toBe("ps2");
    expect(askTarget("dwg", tabs, () => [], "gone")).toBe("ps1");
    expect(askTarget("dwg", tabs.filter((t) => t.kind !== "part_studio"), () => [], null)).toBeNull();
  });
});
