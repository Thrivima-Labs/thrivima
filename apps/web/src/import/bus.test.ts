import { describe, expect, it } from "vitest";
import { canImport, isCadFileName, isDrawingFileName, isImportFileName, onImportRequest, requestImport, stashImportFile, takeImportFile } from "./bus";

describe("import bus", () => {
  it("knows CAD files by extension", () => {
    for (const n of ["a.step", "B.STP", "c.iges", "d.IGS", " e.p21 ", "f.stl", "G.STL"]) expect(isCadFileName(n), n).toBe(true);
    for (const n of ["a.obj", "step", "a.step.txt", ""]) expect(isCadFileName(n), n).toBe(false);
  });

  it("knows 2D drawings (DXF, and DWG only to refuse it) apart from models", () => {
    for (const n of ["plate.dxf", "B.DXF", "old.dwg"]) expect(isDrawingFileName(n) && isImportFileName(n) && !isCadFileName(n), n).toBe(true);
    for (const n of ["a.step", "a.dxf.txt", "dxf"]) expect(isDrawingFileName(n), n).toBe(false);
    expect(isImportFileName("a.stp")).toBe(true);
    expect(isImportFileName("a.stl")).toBe(true);
    expect(isImportFileName("a.obj")).toBe(false);
  });

  it("delivers requests only while a document listens", () => {
    expect(canImport()).toBe(false);
    expect(requestImport({ target: { kind: "new" } })).toBe(false);
    const got: string[] = [];
    const off = onImportRequest((r) => got.push(r.target.kind));
    expect(requestImport({ target: { kind: "studio", tabId: "t" } })).toBe(true);
    off();
    expect(requestImport({ target: { kind: "new" } })).toBe(false);
    expect(got).toEqual(["studio"]);
  });

  it("hands a dashboard file to its new document once", () => {
    const f = new File(["x"], "arm.step");
    stashImportFile("d1", f);
    expect(takeImportFile("d1")).toBe(f);
    expect(takeImportFile("d1")).toBeUndefined();
  });
});
