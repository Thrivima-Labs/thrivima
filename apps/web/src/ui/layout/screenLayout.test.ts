import { beforeEach, describe, expect, it } from "vitest";
import { nearestEdge } from "./LayoutBars";
import {
  ALL_RIBBON_SECTIONS,
  applyLayoutToDocument,
  applyTemplate,
  changeActiveSection,
  changeLabelStyle,
  changeLayout,
  changeMyTools,
  changeRibbonPreset,
  changeToolbarStyle,
  DEFAULT_LAYOUT,
  getLayout,
  parseLayout,
  setLayout,
  TEMPLATES,
  toggleRibbonSection,
} from "./screenLayout";

describe("screen layout", () => {
  beforeEach(() => setLayout(DEFAULT_LAYOUT));

  it("preserves all five classic templates plus five CAD workspace templates, and Bottom toolbar is the default", () => {
    const classic = TEMPLATES.filter((t) => t.category === "classic").map((t) => t.id);
    const workspaces = TEMPLATES.filter((t) => t.category === "workspace").map((t) => t.id);
    expect(classic).toEqual(["bottom", "standard", "focus", "side", "lefthanded"]);
    expect(workspaces).toEqual(["atelier", "solidcraft", "fusion", "surface", "maker"]);
    expect(TEMPLATES).toHaveLength(10);
    expect(DEFAULT_LAYOUT).toMatchObject({
      template: "bottom",
      toolbar: "bottom",
      mirrored: false,
      iconsOnly: false,
      compact: false,
      toolbarStyle: "bar",
      labelStyle: "beside",
      ribbonPreset: "atelier",
      activeSection: "model",
      visibleSections: [...ALL_RIBBON_SECTIONS],
    });
  });

  it("reads anything stored safely and stays backwards-compatible with legacy payloads", () => {
    expect(parseLayout(null)).toEqual(DEFAULT_LAYOUT);
    expect(parseLayout({ toolbar: "diagonal", template: "nope", mirrored: "yes", toolbarStyle: "bogus", labelStyle: "bogus" })).toEqual(DEFAULT_LAYOUT);
    const l = parseLayout({ template: "side", toolbar: "left", iconsOnly: true, myTools: { show: true, ids: ["feature.fillet", 3, "feature.fillet", ""], at: { x: 7, y: -1 } } });
    expect(l.myTools).toEqual({ show: true, ids: ["feature.fillet"], at: { x: 1, y: 0 }, vertical: false });
    expect(l.labelStyle).toBe("none");
    expect(l.visibleSections).toEqual([...ALL_RIBBON_SECTIONS]);
    expect(parseLayout({ myTools: { ids: Array.from({ length: 40 }, (_, i) => `t${i}`) } }).myTools.ids).toHaveLength(24);
    // Empty or invalid visibleSections falls back to all sections; hidden activeSection snaps to first visible.
    expect(parseLayout({ visibleSections: [] }).visibleSections).toEqual([...ALL_RIBBON_SECTIONS]);
    const subset = parseLayout({ visibleSections: ["surface", "inspect"], activeSection: "model" });
    expect(subset.visibleSections).toEqual(["surface", "inspect"]);
    expect(subset.activeSection).toBe("surface");
  });

  it("a template sets its settings; one change makes the layout custom, and matching a template names it again", () => {
    applyTemplate("side");
    expect(getLayout()).toMatchObject({ template: "side", toolbar: "left", iconsOnly: true, labelStyle: "none", toolbarStyle: "bar" });
    changeLayout({ toolbar: "bottom" });
    expect(getLayout().template).toBe("custom");
    changeLayout({ toolbar: "left" });
    expect(getLayout().template).toBe("side");
    changeLayout({ toolbar: "top", iconsOnly: false });
    expect(getLayout().template).toBe("standard");
    expect(getLayout().labelStyle).toBe("beside");
  });

  it("CAD workspace templates apply ribbon style, label placement, preset, and initial section", () => {
    applyTemplate("atelier");
    expect(getLayout()).toMatchObject({ template: "atelier", toolbarStyle: "ribbon", labelStyle: "beside", ribbonPreset: "atelier", activeSection: "model" });

    applyTemplate("solidcraft");
    expect(getLayout()).toMatchObject({ template: "solidcraft", toolbarStyle: "ribbon", labelStyle: "under", ribbonPreset: "solidcraft", activeSection: "model" });

    applyTemplate("surface");
    expect(getLayout()).toMatchObject({ template: "surface", toolbarStyle: "ribbon", labelStyle: "under", ribbonPreset: "surface", activeSection: "surface" });

    applyTemplate("maker");
    expect(getLayout()).toMatchObject({ template: "maker", toolbarStyle: "ribbon", labelStyle: "under", ribbonPreset: "maker", activeSection: "print3d" });

    // Switching sections during normal CAD work preserves the active workspace template name.
    changeActiveSection("model");
    expect(getLayout()).toMatchObject({ template: "maker", activeSection: "model" });

    // Changing label style turns it custom, and restoring matches the workspace template again.
    changeLabelStyle("beside");
    expect(getLayout().template).toBe("custom");
    changeLabelStyle("under");
    expect(getLayout().template).toBe("maker");
  });

  it("ribbon helpers toggle sections safely and keep at least one visible", () => {
    applyTemplate("atelier");
    changeActiveSection("surface");
    toggleRibbonSection("surface");
    expect(getLayout().visibleSections).not.toContain("surface");
    expect(getLayout().activeSection).toBe("model");

    // Re-enabling restores canonical order.
    toggleRibbonSection("surface");
    expect(getLayout().visibleSections).toEqual([...ALL_RIBBON_SECTIONS]);

    // Cannot hide the last remaining section.
    setLayout((l) => ({ ...l, visibleSections: ["print3d"], activeSection: "print3d" }));
    toggleRibbonSection("print3d");
    expect(getLayout().visibleSections).toEqual(["print3d"]);
  });

  it("toolbar style, label style, and preset helpers update layout cleanly", () => {
    applyTemplate("side");
    changeToolbarStyle("ribbon");
    // Switching a vertical side toolbar to Ribbon places it cleanly along the top.
    expect(getLayout()).toMatchObject({ toolbarStyle: "ribbon", toolbar: "top" });

    changeLabelStyle("under");
    expect(getLayout()).toMatchObject({ labelStyle: "under", iconsOnly: false });

    changeRibbonPreset("solidcraft");
    expect(getLayout().template).toBe("solidcraft");

    applyTemplate("focus");
    expect(getLayout()).toMatchObject({ template: "focus", toolbarStyle: "pill", iconsOnly: true, labelStyle: "none", compact: true });
  });

  it("templates leave My tools alone", () => {
    changeMyTools({ show: true, ids: ["feature.hole"] });
    applyTemplate("lefthanded");
    expect(getLayout().myTools).toMatchObject({ show: true, ids: ["feature.hole"] });
    expect(getLayout()).toMatchObject({ mirrored: true, toolbar: "right" });
  });

  it("marks the page root for the stylesheet including layout style and labels", () => {
    const root = { dataset: {} as Record<string, string | undefined> } as unknown as HTMLElement;
    applyLayoutToDocument({ ...DEFAULT_LAYOUT, toolbar: "bottom", compact: true, mirrored: true, toolbarStyle: "ribbon", labelStyle: "under" }, root);
    expect(root.dataset).toMatchObject({
      layoutToolbar: "bottom",
      layoutDensity: "compact",
      layoutMirrored: "",
      layoutStyle: "ribbon",
      layoutLabels: "under",
    });
    applyLayoutToDocument(DEFAULT_LAYOUT, root);
    expect(root.dataset.layoutMirrored).toBeUndefined();
    expect(root.dataset.layoutDensity).toBe("comfortable");
    expect(root.dataset.layoutStyle).toBe("bar");
    expect(root.dataset.layoutLabels).toBe("beside");
  });

  it("a dragged toolbar lands on the nearest edge of the studio", () => {
    const r = { left: 0, top: 0, right: 1000, bottom: 600 };
    expect(nearestEdge(r, 500, 10)).toBe("top");
    expect(nearestEdge(r, 500, 590)).toBe("bottom");
    expect(nearestEdge(r, 20, 300)).toBe("left");
    expect(nearestEdge(r, 990, 300)).toBe("right");
  });
});
