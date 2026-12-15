import { describe, expect, it } from "vitest";
import type { Document } from "../doc/types";
import { advance, type LessonUi, nameMatches, NO_UI, placeCallout } from "./coach";

const doc = { id: "d", name: "", tabs: {} } as unknown as Document;
const step = (ok: boolean | (() => boolean)) => ({ done: typeof ok === "function" ? ok : () => ok });

describe("advance", () => {
  it("ticks steps in order and stops at the first that isn't done", () => {
    expect(advance([step(true), step(false), step(true)], 0, doc, NO_UI)).toBe(1);
  });
  it("never goes back: ticked steps stay ticked", () => {
    expect(advance([step(false), step(false), step(true)], 2, doc, NO_UI)).toBe(3);
  });
  it("counts a step that throws as not done", () => {
    const boom = step(() => {
      throw new Error("no");
    });
    expect(advance([step(true), boom], 0, doc, NO_UI)).toBe(1);
  });
  it("passes the UI to the step", () => {
    const ui: LessonUi = { commandEnabled: (id) => id === "scad.resetCustomizer", visible: () => false };
    expect(advance([{ done: (_d: Document, u: LessonUi) => u.commandEnabled("scad.resetCustomizer") }], 0, doc, ui)).toBe(1);
  });
  it("clamps a stored position outside the lesson", () => {
    expect(advance([step(false)], 9, doc, NO_UI)).toBe(1);
    expect(advance([step(false)], -3, doc, NO_UI)).toBe(0);
  });
});

describe("nameMatches", () => {
  it("matches strings exactly, ignoring surrounding and repeated spaces", () => {
    expect(nameMatches("  Extrude ", "Extrude")).toBe(true);
    expect(nameMatches("Extrude options", "Extrude")).toBe(false);
  });
  it("matches regular expressions anywhere", () => {
    expect(nameMatches("Customizer 8", /^Customizer/)).toBe(true);
  });
  it("matches anything without a name", () => {
    expect(nameMatches("whatever", undefined)).toBe(true);
  });
});

describe("placeCallout", () => {
  const view = { w: 1000, h: 800 };
  const size = { w: 200, h: 80 };
  it("goes on the preferred side when it fits, centred on the control", () => {
    const at = placeCallout({ x: 400, y: 100, w: 100, h: 30 }, size, view, "bottom");
    expect(at.side).toBe("bottom");
    expect(at.x).toBe(350);
    expect(at.y).toBe(142);
  });
  it("flips to the other side when there is no room", () => {
    const at = placeCallout({ x: 400, y: 740, w: 100, h: 30 }, size, view, "bottom");
    expect(at.side).toBe("top");
    expect(at.y).toBe(740 - 12 - 80);
  });
  it("stays inside the view", () => {
    const at = placeCallout({ x: 980, y: 100, w: 20, h: 20 }, size, view, "bottom");
    expect(at.x + size.w).toBeLessThanOrEqual(view.w - 8);
  });
  it("uses the roomiest side when neither preferred side fits", () => {
    const at = placeCallout({ x: 0, y: 300, w: 60, h: 200 }, { w: 200, h: 400 }, { w: 1000, h: 800 }, "left");
    expect(at.side).toBe("right");
  });
});
