import { describe, expect, it } from "vitest";
import { minHole, preflightDoc } from "./preflight";
import { manufactureTools } from "./tools";
import { doc, sheetBody, studio } from "./testkit";

describe("cut preflight", () => {
  it("passes a clean part and lists the rules it used", () => {
    const r = preflightDoc(doc([studio("ps", "P", [sheetBody("a", "Bracket", 120, 60, 2, [{ x: 20, y: 20, r: 3 }, { x: 100, y: 20, r: 3 }], "steel")])]), "laser");
    expect(r.totals).toEqual({ parts: 1, ready: 1, errors: 0, warnings: 0 });
    expect(r.rules.min_hole).toMatch(/0\.5 × thickness/);
  });

  it("flags holes too small to cut, thin webs and tiny parts", () => {
    const parts = [
      // ⌀1.6 in 4 mm stainless needs ⌀4 on a laser; a ⌀6 hole 0.5 mm from the edge; two holes 1 mm apart.
      sheetBody("a", "Plate", 100, 50, 4, [{ x: 20, y: 20, r: 0.8 }, { x: 3.5, y: 25, r: 3 }, { x: 60, y: 25, r: 3 }, { x: 67, y: 25, r: 3 }], "stainless_304"),
      sheetBody("b", "Shim", 10, 8, 1, [], "steel"),
    ];
    const r = preflightDoc(doc([studio("ps", "P", parts)]), "laser", { sheet: [1220, 2440] });
    const plate = r.parts.find((p) => p.part === "Plate")!;
    const codes = plate.findings.map((f) => f.code);
    expect(codes).toContain("hole_too_small");
    expect(codes.filter((c) => c === "web_too_thin").length).toBe(2);
    expect(plate.findings.find((f) => f.code === "hole_too_small")!.message).toMatch(/⌀1\.60 hole is under the 4\.00 mm/);
    expect(r.parts.find((p) => p.part === "Shim")!.findings.map((f) => f.code)).toEqual(["too_small"]);
    expect(r.totals.ready).toBe(1);
  });

  it("process rules differ: plasma does not cut plastic, waterjet pierces small holes", () => {
    expect(minHole("waterjet", "steel", 3)).toBe(1.8);
    expect(minHole("plasma", "steel", 6)).toBe(9);
    const r = preflightDoc(doc([studio("ps", "P", [sheetBody("a", "Panel", 100, 100, 3, [], "acrylic")])]), "plasma");
    expect(r.parts[0].findings[0].code).toBe("not_cuttable");
  });

  it("as a tool", async () => {
    const t = manufactureTools({ load: async () => doc([studio("ps", "P", [sheetBody("a", "Bracket", 120, 60, 2, [], "steel")])]) }).find((x) => x.name === "cut_preflight")!;
    const r = (await t.run({ process: "waterjet" })) as Record<string, any>;
    expect(r.summary).toBe("1 of 1 part(s) ready for waterjet; 0 error(s), 0 warning(s)");
  });
});
