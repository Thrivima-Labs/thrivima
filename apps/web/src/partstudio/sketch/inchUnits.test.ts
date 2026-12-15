import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../ui/components/AnchoredIsland", () => ({
  AnchoredIsland: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
}));

import { tidyNumberText } from "../../ui/components/number";
import { pointCoordTexts } from "./coordInput";
import { formatHudValue, Hud } from "./Hud";
import { REF_ORIGIN } from "./refs";
import type { Sketch } from "./sketchModel";
import { defaultInsertDrafts, parseInsertAngle, parseInsertLength } from "./tools/InsertPanel";
import { bareToMm, fromMm, setSketchUnits, sketchCoordText, sketchUnits } from "./tools/prefs";

describe("sketcher inch document units (3.2)", () => {
  afterEach(() => {
    setSketchUnits("mm");
  });

  it("formats Edit Point coordinates in inches and round-trips without 25.4x blow-up", () => {
    setSketchUnits("in");
    const sketch: Sketch = {
      points: [
        { id: REF_ORIGIN, x: 0, y: 0 },
        { id: "p1", x: 25.4, y: -12.7 },
      ],
      entities: [],
      constraints: [],
    };
    const texts = pointCoordTexts(sketch, "p1", sketchCoordText);
    expect(texts).toEqual({ x: "1", y: "-0.5" });
    expect(bareToMm(Number(texts.x))).toBeCloseTo(25.4, 9);
    expect(bareToMm(Number(texts.y))).toBeCloseTo(-12.7, 9);
    expect(fromMm(25.4)).toBeCloseTo(1, 9);
  });

  it("renders Hud inputs with active inch unit and strips ' in' from placeholder", () => {
    setSketchUnits("in");
    expect(sketchUnits()).toBe("in");
    expect(formatHudValue({ unit: "mm", value: 25.4 })).toBe("1.000 in");

    const boundary = {
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }),
    } as unknown as Element;

    const html = renderToStaticMarkup(
      createElement(Hud, {
        at: { x: 100, y: 100 },
        boundary,
        fields: [
          { key: "length", label: "Length", short: "L", unit: "mm", value: 25.4 },
          { key: "angle", label: "Angle", short: "∠", unit: "°", value: 45 },
        ],
        texts: { length: "", angle: "" },
        focus: 0,
        onText: () => {},
        onFocusField: () => {},
        onCommit: () => {},
        onCancel: () => {},
      }),
    );

    expect(html).toContain('placeholder="1.000"');
    expect(html).not.toContain('placeholder="1.000 in"');
    expect(html).toContain(">in<");
    expect(html).not.toContain(">mm<");
    expect(html).toContain('placeholder="45.00"');
    expect(html).toContain(">°<");

    // Committing a bare number on blur/Tab appends " in" (never " mm"), preventing 25.4x shrink.
    expect(tidyNumberText("2", sketchUnits())).toBe("2 in");
  });

  it("parses InsertPanel length inputs in active document units or explicit units", () => {
    expect(parseInsertLength("1", "in")).toBeCloseTo(25.4, 9);
    expect(parseInsertLength("0.5 in", "in")).toBeCloseTo(12.7, 9);
    expect(parseInsertLength("10 mm", "in")).toBeCloseTo(10, 9);
    expect(parseInsertLength("2 in", "mm")).toBeCloseTo(50.8, 9);
    expect(parseInsertLength("10", "mm")).toBeCloseTo(10, 9);
    expect(parseInsertLength("", "in")).toBeNull();
    expect(parseInsertAngle("45°")).toBe(45);
    expect(parseInsertAngle("30 deg")).toBe(30);

    // Delegates to SketchSession.parseValue when supplied.
    const parsed = parseInsertLength("#w", "in", () => ({ value: 76.2 }));
    expect(parsed).toBe(76.2);

    expect(defaultInsertDrafts("in").airfoil.chord).toBe("4");
    expect(defaultInsertDrafts("mm").airfoil.chord).toBe("100");
  });
});
