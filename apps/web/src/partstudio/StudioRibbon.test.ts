import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { featureKindIcon } from "../ui/icons/cad/core";
import {
  ALL_RIBBON_SECTIONS,
  applyTemplate,
  changeActiveSection,
  DEFAULT_LAYOUT,
  getLayout,
  setLayout,
} from "../ui/layout/screenLayout";
import { getRibbonSection, getRibbonSections, WORKSPACE_RIBBONS } from "../ui/layout/workspaceRibbon";
import type { CommandIndex, StudioCommand } from "./commands";
import { resolveRibbonSection, StudioRibbon, type CustomRibbonTool } from "./StudioRibbon";

function mockCommand(id: string, label: string, run: (args?: unknown) => void = vi.fn()): StudioCommand {
  const kind = id.startsWith("feature.") ? id.slice(8) : "script";
  return {
    id,
    label,
    group: "feature",
    icon: featureKindIcon(kind),
    description: `${label} tool`,
    run,
  };
}

function mockCommands(entries: Array<[string, string, ((args?: unknown) => void)?]>): CommandIndex {
  return new Map(entries.map(([id, label, spy]) => [id, mockCommand(id, label, spy ?? vi.fn())]));
}

describe("StudioRibbon", () => {
  beforeEach(() => setLayout(DEFAULT_LAYOUT));

  it("renders all 8 workspace sections and switches active section cleanly", () => {
    applyTemplate("atelier");
    const cmds = mockCommands([
      ["feature.sketch", "Sketch"],
      ["feature.extrude", "Extrude"],
      ["feature.surface_extrude", "Surface Extrude"],
    ]);

    const htmlModel = renderToStaticMarkup(createElement(StudioRibbon, { cmds, local: false, readOnly: false }));
    expect(htmlModel).toContain('role="tablist"');
    expect(htmlModel).toContain('role="toolbar"');
    for (const secId of ALL_RIBBON_SECTIONS) {
      expect(htmlModel).toContain(`data-section="${secId}"`);
    }
    expect(htmlModel).toContain('data-section="model"');
    expect(htmlModel).toContain("Extrude");

    changeActiveSection("surface");
    expect(getLayout().activeSection).toBe("surface");
    const htmlSurface = renderToStaticMarkup(createElement(StudioRibbon, { cmds, local: false, readOnly: false }));
    expect(htmlSurface).toContain('aria-selected="true"');
    expect(htmlSurface).toContain('data-section="surface"');
    expect(htmlSurface).toContain("Surface Extrude");
  });

  it("applies preset-specific vocabulary differences across solidcraft, fusion, and atelier while keeping the same commands", () => {
    const cmds = mockCommands([
      ["feature.extrude", "Extrude"],
      ["feature.boolean", "Boolean"],
      ["feature.plane", "Plane"],
      ["feature.surface_loft", "Loft"],
    ]);

    const atelierModel = getRibbonSection("atelier", "model");
    const solidcraftModel = getRibbonSection("solidcraft", "model");
    const fusionModel = getRibbonSection("fusion", "model");

    expect(atelierModel.label).toBe("Model");
    expect(solidcraftModel.label).toBe("3D Model");
    expect(fusionModel.label).toBe("Solid");

    const atelierResolved = resolveRibbonSection(atelierModel, { cmds, local: false }).flatMap((g) => g.tools);
    const solidcraftResolved = resolveRibbonSection(solidcraftModel, { cmds, local: false }).flatMap((g) => g.tools);
    const fusionResolved = resolveRibbonSection(fusionModel, { cmds, local: false }).flatMap((g) => g.tools);

    expect(atelierResolved.find((t) => t.id === "feature.boolean")?.label).toBe("Boolean");
    expect(solidcraftResolved.find((t) => t.id === "feature.boolean")?.label).toBe("Combine");
    expect(solidcraftResolved.find((t) => t.id === "feature.plane")?.label).toBe("Work Plane");
    expect(fusionResolved.find((t) => t.id === "feature.plane")?.label).toBe("Construct Plane");

    // SolidCraft loft surface alias vs Atelier
    const solidcraftSurf = resolveRibbonSection(getRibbonSection("solidcraft", "surface"), { cmds, local: false }).flatMap((g) => g.tools);
    expect(solidcraftSurf.find((t) => t.id === "feature.surface_loft")?.label).toBe("Loft Surface");

    // Preset section order reflects each CAD workflow
    expect(getRibbonSections("surface").map((s) => s.id)[0]).toBe("surface");
    expect(getRibbonSections("maker").map((s) => s.id)[0]).toBe("print3d");
    expect(Object.keys(WORKSPACE_RIBBONS)).toEqual(["atelier", "solidcraft", "fusion", "surface", "maker"]);
  });

  it("renders all 8 3D-print tools in the print3d section", () => {
    const printKinds = [
      ["feature.snap_fit", "Snap Fit"],
      ["feature.lip_groove", "Lip & Groove"],
      ["feature.print_hinge", "Print Hinge"],
      ["feature.screw_boss", "Screw Boss"],
      ["feature.split_with_pins", "Split w/ Pins"],
      ["feature.vent_grill", "Vent Grill"],
      ["feature.lightening_window", "Lightening Window"],
      ["feature.belt_pulley", "Belt Pulley"],
    ] as Array<[string, string]>;
    const cmds = mockCommands(printKinds);

    applyTemplate("maker");
    expect(getLayout().activeSection).toBe("print3d");

    const html = renderToStaticMarkup(createElement(StudioRibbon, { cmds, local: false, readOnly: false }));
    for (const [id, label] of printKinds) {
      expect(html).toContain(`data-tool="${id}"`);
      expect(html).toContain(label.replace("&", "&amp;"));
    }
  });

  it("renders pinned user custom tools in the custom section and invokes their callbacks", () => {
    const cmds = mockCommands([
      ["feature.scad", "OpenSCAD"],
      ["feature.script", "Script"],
    ]);
    const runGear = vi.fn();
    const runBracket = vi.fn();
    const customTools: CustomRibbonTool[] = [
      { id: "gear-gen", name: "Spur Gear", icon: "⚙", description: "Involute spur gear generator", onRun: runGear },
      { id: "l-bracket", name: "L-Bracket", description: "Gusseted mounting bracket", onRun: runBracket },
    ];

    applyTemplate("atelier");
    changeActiveSection("custom");

    const html = renderToStaticMarkup(
      createElement(StudioRibbon, {
        cmds,
        local: false,
        readOnly: false,
        customTools,
        onOpenCustomTools: vi.fn(),
      }),
    );
    expect(html).toContain('data-custom-tool="gear-gen"');
    expect(html).toContain("Spur Gear");
    expect(html).toContain('data-custom-tool="l-bracket"');
    expect(html).toContain("L-Bracket");
    expect(html).toContain('data-custom-tool="manage"');
    expect(html).toContain("2");

    customTools[0].onRun();
    expect(runGear).toHaveBeenCalledTimes(1);
  });

  it("invokes the exact underlying CommandIndex command when a ribbon tool runs", () => {
    const runExtrude = vi.fn();
    const runSnapFit = vi.fn();
    const runMeasure = vi.fn();
    const cmds = mockCommands([
      ["feature.extrude", "Extrude", runExtrude],
      ["feature.snap_fit", "Snap Fit", runSnapFit],
      ["measure.selection", "Measure", runMeasure],
    ]);

    const modelTools = resolveRibbonSection(getRibbonSection("solidcraft", "model"), { cmds, local: false }).flatMap((g) => g.tools);
    modelTools.find((t) => t.id === "feature.extrude")?.onRun();
    expect(runExtrude).toHaveBeenCalledTimes(1);

    const printTools = resolveRibbonSection(getRibbonSection("maker", "print3d"), { cmds, local: false }).flatMap((g) => g.tools);
    printTools.find((t) => t.id === "feature.snap_fit")?.onRun();
    expect(runSnapFit).toHaveBeenCalledTimes(1);

    const inspectTools = resolveRibbonSection(getRibbonSection("fusion", "inspect"), { cmds, local: false }).flatMap((g) => g.tools);
    inspectTools.find((t) => t.id === "measure.selection")?.onRun();
    expect(runMeasure).toHaveBeenCalledTimes(1);
  });

  it("respects label styles (beside, under, none) and visibleSections filtering", () => {
    const cmds = mockCommands([
      ["feature.sketch", "Sketch"],
      ["feature.extrude", "Extrude"],
    ]);

    const htmlUnder = renderToStaticMarkup(
      createElement(StudioRibbon, {
        cmds,
        local: false,
        readOnly: false,
        preset: "solidcraft",
        activeSection: "model",
        labelStyle: "under",
        visibleSections: ["model", "print3d"],
      }),
    );
    expect(htmlUnder).toContain('data-label-style="under"');
    expect(htmlUnder).toContain('data-section="model"');
    expect(htmlUnder).toContain('data-section="print3d"');
    expect(htmlUnder).not.toContain('data-section="frame"');
    expect(htmlUnder).toContain("sr-tool-label");

    const htmlIconsOnly = renderToStaticMarkup(
      createElement(StudioRibbon, {
        cmds,
        local: false,
        readOnly: false,
        preset: "atelier",
        activeSection: "model",
        labelStyle: "none",
      }),
    );
    expect(htmlIconsOnly).toContain('data-label-style="none"');
    expect(htmlIconsOnly).not.toContain("sr-tool-label");
  });
});
