import { beforeEach, describe, expect, it } from "vitest";
import { nearestEdge } from "./LayoutBars";
import { applyLayoutToDocument, applyTemplate, changeLayout, changeMyTools, DEFAULT_LAYOUT, getLayout, parseLayout, setLayout, TEMPLATES } from "./screenLayout";

describe("screen layout", () => {
  beforeEach(() => setLayout(DEFAULT_LAYOUT));

  it("has five templates, and Bottom toolbar is the default", () => {
    expect(TEMPLATES.map((t) => t.id)).toEqual(["bottom", "standard", "focus", "side", "lefthanded"]);
    expect(DEFAULT_LAYOUT).toMatchObject({ template: "bottom", toolbar: "bottom", mirrored: false, iconsOnly: false, compact: false });
  });

  it("reads anything stored safely", () => {
    expect(parseLayout(null)).toEqual(DEFAULT_LAYOUT);
    expect(parseLayout({ toolbar: "diagonal", template: "nope", mirrored: "yes" })).toEqual(DEFAULT_LAYOUT);
    const l = parseLayout({ template: "side", toolbar: "left", myTools: { show: true, ids: ["feature.fillet", 3, "feature.fillet", ""], at: { x: 7, y: -1 } } });
    expect(l.myTools).toEqual({ show: true, ids: ["feature.fillet"], at: { x: 1, y: 0 }, vertical: false });
    expect(parseLayout({ myTools: { ids: Array.from({ length: 40 }, (_, i) => `t${i}`) } }).myTools.ids).toHaveLength(24);
  });

  it("a template sets its settings; one change makes the layout custom, and matching a template names it again", () => {
    applyTemplate("side");
    expect(getLayout()).toMatchObject({ template: "side", toolbar: "left", iconsOnly: true });
    changeLayout({ toolbar: "bottom" });
    expect(getLayout().template).toBe("custom");
    changeLayout({ toolbar: "left" });
    expect(getLayout().template).toBe("side");
    changeLayout({ toolbar: "top", iconsOnly: false });
    expect(getLayout().template).toBe("standard");
  });

  it("templates leave My tools alone", () => {
    changeMyTools({ show: true, ids: ["feature.hole"] });
    applyTemplate("lefthanded");
    expect(getLayout().myTools).toMatchObject({ show: true, ids: ["feature.hole"] });
    expect(getLayout()).toMatchObject({ mirrored: true, toolbar: "right" });
  });

  it("marks the page root for the stylesheet", () => {
    const root = { dataset: {} as Record<string, string | undefined> } as unknown as HTMLElement;
    applyLayoutToDocument({ ...DEFAULT_LAYOUT, toolbar: "bottom", compact: true, mirrored: true }, root);
    expect(root.dataset).toMatchObject({ layoutToolbar: "bottom", layoutDensity: "compact", layoutMirrored: "" });
    applyLayoutToDocument(DEFAULT_LAYOUT, root);
    expect(root.dataset.layoutMirrored).toBeUndefined();
    expect(root.dataset.layoutDensity).toBe("comfortable");
  });

  it("a dragged toolbar lands on the nearest edge of the studio", () => {
    const r = { left: 0, top: 0, right: 1000, bottom: 600 };
    expect(nearestEdge(r, 500, 10)).toBe("top");
    expect(nearestEdge(r, 500, 590)).toBe("bottom");
    expect(nearestEdge(r, 20, 300)).toBe("left");
    expect(nearestEdge(r, 990, 300)).toBe("right");
  });
});
