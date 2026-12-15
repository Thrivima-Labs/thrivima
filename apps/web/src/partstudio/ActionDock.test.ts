import { describe, expect, it } from "vitest";
import { classifySelection, dockCommandIds } from "./ActionDock";

describe("ActionDock selection classification", () => {
  it("classifies empty selection", () => {
    const ctx = classifySelection(new Set());
    expect(ctx).toEqual({ kind: "empty", count: 0, label: "Ready" });
    expect(dockCommandIds(ctx)).toContain("feature.sketch");
    expect(dockCommandIds(ctx)).toContain("feature.extrude");
  });

  it("classifies single and multiple faces", () => {
    expect(classifySelection(new Set(["face:f1"]))).toEqual({ kind: "face", count: 1, label: "Face" });
    expect(classifySelection(new Set(["face:f1", "face:f2"]))).toEqual({ kind: "face", count: 2, label: "2 faces" });
    const cmds = dockCommandIds(classifySelection(new Set(["face:f1"])));
    expect(cmds).toContain("feature.sketch");
    expect(cmds).toContain("feature.extrude");
    expect(cmds).toContain("feature.shell");
  });

  it("classifies edges and offers fillet/chamfer", () => {
    const ctx = classifySelection(new Set(["edge:e1", "edge:e2"]));
    expect(ctx).toEqual({ kind: "edge", count: 2, label: "2 edges" });
    expect(dockCommandIds(ctx)).toEqual(["feature.fillet", "feature.chamfer", "measure.selection"]);
  });

  it("classifies mixed pair selections with measure first", () => {
    const ctx = classifySelection(new Set(["face:f1", "edge:e2"]));
    expect(ctx).toEqual({ kind: "mixed", count: 2, label: "2 selected" });
    expect(dockCommandIds(ctx)[0]).toBe("measure.selection");
  });

  it("classifies actual sketch entity and sketch feature refs", () => {
    const isSketch = (id: string) => id === "sk1";
    for (const ref of ["sline:sk1:l1", "spoint:sk1:p1", "sregion:sk1:r1", "region:sk1:r1", "feature:sk1"]) {
      const ctx = classifySelection(new Set([ref]), isSketch);
      expect(ctx).toEqual({ kind: "sketch", count: 1, label: "Sketch" });
      expect(dockCommandIds(ctx)).toContain("sketch.editSelected");
    }
    expect(classifySelection(new Set(["feature:ex1"]), isSketch).kind).toBe("mixed");
  });

  it("offers mass properties panel command for body selections", () => {
    const ctx = classifySelection(new Set(["body:b1"]));
    expect(ctx).toEqual({ kind: "body", count: 1, label: "Part" });
    expect(dockCommandIds(ctx)).toContain("panel.mass-properties");
  });
});
