import { describe, expect, it } from "vitest";
import { cardInsets, coverInsets, coverLift, createRunFit, mergeInsets, sameCamera } from "./phoneFraming";

// A 390 px phone: the canvas runs from under the 52 px header to the chat bar.
const canvas = { left: 0, top: 52, right: 390, bottom: 608 };

describe("cardInsets", () => {
  it("reads a phone's bottom-docked dialog as a bottom inset", () => {
    expect(cardInsets(canvas, { left: 0, top: 358, right: 390, bottom: 608 }, true)).toEqual({ top: 0, right: 0, bottom: 262, left: 0 });
    // The card keeps a 2 px margin above the canvas's edge.
    expect(cardInsets(canvas, { left: 0, top: 208, right: 390, bottom: 606 }, true)).toEqual({ top: 0, right: 0, bottom: 412, left: 0 });
  });

  it("keeps the desktop rule: a card covers the side its centre is on", () => {
    const wide = { left: 0, top: 0, right: 1200, bottom: 800 };
    expect(cardInsets(wide, { left: 12, top: 12, right: 332, bottom: 500 }, false)).toEqual({ top: 0, right: 0, bottom: 0, left: 344 });
    expect(cardInsets(wide, { left: 868, top: 12, right: 1188, bottom: 500 }, false)).toEqual({ top: 0, right: 344, bottom: 0, left: 0 });
  });

  it("reads a tablet's full-width bottom dialog (up to 1023 px) as a bottom inset too", () => {
    const tablet = { left: 0, top: 96, right: 768, bottom: 1000 };
    expect(cardInsets(tablet, { left: 0, top: 640, right: 768, bottom: 1000 }, true)).toEqual({ top: 0, right: 0, bottom: 372, left: 0 });
  });

  it("without docking, a full-width card is still a side card (desktop unchanged)", () => {
    expect(cardInsets(canvas, { left: 0, top: 358, right: 390, bottom: 608 }, false).right).toBe(402);
  });

  it("treats a narrow card on a phone as a side card", () => {
    expect(cardInsets(canvas, { left: 200, top: 100, right: 380, bottom: 300 }, true)).toEqual({ top: 0, right: 202, bottom: 0, left: 0 });
  });
});

describe("coverInsets", () => {
  it("is nothing without a cover, or with one off the canvas", () => {
    expect(coverInsets(canvas, null)).toBeNull();
    expect(coverInsets(canvas, { left: 0, top: 610, right: 390, bottom: 664 })).toBeNull();
  });

  it("turns a portrait status line or half sheet into a bottom inset", () => {
    expect(coverInsets(canvas, { left: 0, top: 560, right: 390, bottom: 608 })).toEqual({ top: 0, right: 0, bottom: 56, left: 0 });
    expect(coverInsets(canvas, { left: 0, top: 330, right: 390, bottom: 664 })).toEqual({ top: 0, right: 0, bottom: 286, left: 0 });
  });

  it("turns the landscape sheet at the right into a right inset", () => {
    const land = { left: 0, top: 44, right: 750, bottom: 342 };
    expect(coverInsets(land, { left: 375, top: 44, right: 750, bottom: 342 })).toEqual({ top: 0, right: 383, bottom: 0, left: 0 });
  });

  it("ignores a chat that leaves no room to frame in", () => {
    expect(coverInsets(canvas, { left: 0, top: 60, right: 390, bottom: 664 })).toBeNull();
  });
});

describe("mergeInsets", () => {
  it("takes the larger of each side", () => {
    expect(mergeInsets(undefined, null)).toBeUndefined();
    const one = { top: 0, right: 0, bottom: 40, left: 0 };
    expect(mergeInsets(one, null)).toBe(one);
    expect(mergeInsets(one, { top: 0, right: 12, bottom: 30, left: 0 })).toEqual({ top: 0, right: 12, bottom: 40, left: 0 });
  });
});

describe("coverLift", () => {
  it("lifts a bottom-left item over a cover under it", () => {
    expect(coverLift(canvas, { left: 0, top: 560, right: 390, bottom: 608 }, 0, 80)).toBe(48);
  });

  it("does not lift for a cover beside it, or one that fills the canvas", () => {
    expect(coverLift(canvas, { left: 200, top: 560, right: 390, bottom: 608 }, 0, 80)).toBe(0);
    expect(coverLift(canvas, { left: 0, top: 60, right: 390, bottom: 608 }, 0, 80)).toBe(0);
    expect(coverLift(canvas, null, 0, 80)).toBe(0);
  });
});

describe("createRunFit", () => {
  const cam = [0, 0, 0, 100, 0.8, 1.1];
  const moved = [0, 0, 0, 80, 0.8, 1.1];
  // Untouched since before Send (at t = 10), and touched by hand after it.
  const view = (camera: readonly number[], navigatedAt = 5) => ({ camera, navigatedAt });

  it("fits at the first body of a run in an empty Component, once", () => {
    const f = createRunFit();
    f.begin(view(cam), 10);
    expect(f.preview(0, 0, view(cam))).toBe(false);
    expect(f.preview(1, 0, view(cam))).toBe(true);
    expect(f.preview(2, 0, view(cam))).toBe(false);
  });

  it("does not fit a preview when the Component already had bodies", () => {
    const f = createRunFit();
    f.begin(view(cam), 10);
    expect(f.preview(2, 1, view(cam))).toBe(false);
  });

  it("fits at the end of a run that kept a change, if the camera stayed", () => {
    const f = createRunFit();
    f.begin(view(cam), 10);
    f.preview(1, 1, view(cam));
    expect(f.end(true, view(cam))).toBe(true);
  });

  it("takes the camera at Send: a move while the model thinks is the person's", () => {
    const f = createRunFit();
    f.begin(view(cam), 10);
    // The first preview comes after a pinch: that camera is not the run's.
    expect(f.preview(1, 0, view(moved))).toBe(false);
    expect(f.end(true, view(moved))).toBe(false);
    // A view command (no gesture) before the first preview counts the same.
    f.begin(view(cam), 10);
    f.preview(1, 1, view(moved));
    expect(f.end(true, view(moved))).toBe(false);
  });

  it("never fits after the person moved the camera by hand, even back to where it was", () => {
    const f = createRunFit();
    f.begin(view(cam), 10);
    expect(f.preview(1, 0, view(cam, 12))).toBe(false);
    expect(f.end(true, view(cam, 12))).toBe(false);
  });

  it("does not fit a run that ended with nothing kept, or never began", () => {
    const f = createRunFit();
    f.begin(view(cam), 10);
    f.preview(1, 1, view(cam));
    expect(f.end(false, view(cam))).toBe(false);
    expect(f.end(true, view(cam))).toBe(false);
  });

  it("counts the camera its own fit left as unmoved", () => {
    const f = createRunFit();
    f.begin(view(cam), 10);
    expect(f.preview(1, 0, view(cam))).toBe(true);
    f.fitted(null);
    expect(f.end(true, view(moved))).toBe(true);
    f.begin(view(cam), 10);
    f.fitted(moved);
    expect(f.end(true, view(moved))).toBe(true);
    f.begin(view(cam), 10);
    f.fitted(moved);
    expect(f.end(true, view(cam))).toBe(false);
  });

  it("does not take a gesture made while its fit animates as the fit's own camera", () => {
    const f = createRunFit();
    f.begin(view(cam), 10);
    expect(f.preview(1, 0, view(cam))).toBe(true);
    f.fitted(null);
    // The person pinched (t = 20) before the fit's end camera was read; that camera is theirs.
    f.fitted(moved);
    expect(f.end(true, view(moved, 20))).toBe(false);
  });

  it("starts at the first preview when the run skipped begin", () => {
    const f = createRunFit();
    expect(f.preview(1, 0, view(cam, 3))).toBe(true);
    expect(f.end(true, view(cam, 3))).toBe(true);
    f.preview(1, 1, view(cam, 3));
    expect(f.end(true, view(cam, 4))).toBe(false);
  });

  it("compares cameras with a tolerance for rounding", () => {
    expect(sameCamera(cam, cam.map((v) => v + 1e-9))).toBe(true);
    expect(sameCamera(cam, moved)).toBe(false);
  });
});
