import { describe, expect, it } from "vitest";
import {
  HeadsUpDimController,
  allocateAutoDimName,
  hitTestConstraintGlyph,
  parseHeadsUpInput,
  type ConstraintGlyph,
} from "./uxPolish";

describe("sketching UX polish", () => {
  it("allocates sequential d1, d2, ... auto-linked dimension names", () => {
    expect(allocateAutoDimName([])).toBe("d1");
    expect(allocateAutoDimName(["d1", "d2", "width"])).toBe("d3");
    expect(allocateAutoDimName(["d1", "d4"])).toBe("d5");
    expect(allocateAutoDimName(["d1", "d4"], { reuseGaps: true })).toBe("d2");
    expect(allocateAutoDimName(["p1", "p2"], { prefix: "p" })).toBe("p3");
  });

  it("parses numeric, unit-converted, arithmetic, and variable HUD inputs", () => {
    expect(parseHeadsUpInput("42.5", "width")).toEqual({ value: 42.5 });
    expect(parseHeadsUpInput("2 in", "width")).toEqual({ value: 50.8, expr: "2 in" });
    expect(parseHeadsUpInput("100 / 4 + 5", "length")).toEqual({ value: 30, expr: "100 / 4 + 5" });
    expect(parseHeadsUpInput("45 deg", "angle")).toEqual({ value: 45, expr: "45 deg" });
    expect(
      parseHeadsUpInput("w / 2", "width", (text) => (text === "w / 2" ? 60 : null)),
    ).toEqual({ value: 60, expr: "w / 2" });
  });

  it("manages heads-up dimension HUD typing, Tab cycling, live preview locking, Enter commit, and Esc cancel", () => {
    const hud = new HeadsUpDimController({
      existingNames: () => ["d1", "d2"],
    });
    hud.open(
      [
        { id: "w", kind: "width", label: "Width", initialValue: 40, min: 1 },
        { id: "h", kind: "height", label: "Height", initialValue: 20, min: 1 },
      ],
      { x: 300, y: 200 },
    );

    // Type "50" into width field
    hud.handleKey("5");
    hud.handleKey("0");
    expect(hud.state.fields[0].text).toBe("50");

    // Tab locks width -> allocates d3 -> cycles to height
    const cycled = hud.handleKey("Tab");
    expect(cycled.action).toBe("cycle");
    expect(hud.state.activeIndex).toBe(1);
    expect(hud.state.fields[0].locked).toBe(true);
    expect(hud.state.fields[0].value).toBe(50);
    expect(hud.state.fields[0].autoName).toBe("d3");

    // Live preview updates unlocked height, leaves locked width untouched
    hud.updateLivePreview({ w: 999, h: 35 });
    expect(hud.state.fields[0].value).toBe(50);
    expect(hud.state.fields[1].value).toBe(35);

    // Type "1 in" into height and press Enter to commit
    for (const ch of "1 in") hud.handleKey(ch);
    const committed = hud.handleKey("Enter");
    expect(committed.action).toBe("commit");
    if (committed.action === "commit") {
      expect(committed.fields[0]).toMatchObject({ id: "w", value: 50, autoName: "d3" });
      expect(committed.fields[1]).toMatchObject({ id: "h", value: 25.4, expr: "1 in", autoName: "d4" });
    }
    expect(hud.state.active).toBe(false);

    // Escape cancels cleanly
    hud.open([{ id: "r", kind: "radius", label: "Radius", initialValue: 10 }]);
    const cancelled = hud.handleKey("Escape");
    expect(cancelled.action).toBe("cancel");
    expect(hud.state.active).toBe(false);
  });

  it("hit-tests closest clickable constraint glyph and returns appropriate contextual actions", () => {
    const glyphs: ConstraintGlyph[] = [
      { id: "c1", type: "horizontal", x: 100, y: 100, entityIds: ["l1"] },
      { id: "c2", type: "distance", x: 106, y: 100, entityIds: ["p1", "p2"], isReference: false },
    ];

    expect(hitTestConstraintGlyph({ x: 200, y: 200 }, glyphs, 12)).toBeNull();

    const hitDim = hitTestConstraintGlyph({ x: 105, y: 100 }, glyphs, 12);
    expect(hitDim?.glyph.id).toBe("c2");
    expect(hitDim?.distancePx).toBe(1);
    expect(hitDim?.actions.find((a) => a.id === "toggle_reference")?.enabled).toBe(true);
    expect(hitDim?.actions.find((a) => a.id === "delete")?.destructive).toBe(true);

    const hitGeom = hitTestConstraintGlyph({ x: 98, y: 100 }, glyphs, 12);
    expect(hitGeom?.glyph.id).toBe("c1");
    expect(hitGeom?.actions.find((a) => a.id === "toggle_reference")?.enabled).toBe(false);
  });
});
