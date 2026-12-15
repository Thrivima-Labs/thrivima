import { describe, expect, it } from "vitest";
import { importToolLibrary, renumber } from "./toolLibrary";

describe("tool library import", () => {
  it("reads a Fusion tool library: kinds, sizes in mm, numbers; holders skipped silently, unknown kinds listed", () => {
    const lib = {
      data: [
        { type: "flat end mill", unit: "millimeters", description: "6mm 3FL", vendor: "Acme", BMC: "carbide", geometry: { DC: 6, LCF: 18, OAL: 57, NOF: 3, LB: 25, SFDM: 6 }, "post-process": { number: 4 } },
        { type: "bull nose end mill", unit: "inches", description: "1/4 BN", geometry: { DC: 0.25, RE: 0.03, NOF: 4, LCF: 0.75 }, "post-process": { number: 5 } },
        { type: "drill", unit: "millimeters", description: "3.3 drill", BMC: "hss", geometry: { DC: 3.3, SIG: 135, LCF: 30 }, "post-process": { number: 6 } },
        { type: "chamfer mill", unit: "millimeters", description: "90° chamfer", geometry: { DC: 8, TA: 45 }, "post-process": { number: 7 } },
        { type: "holder", description: "ER20" },
        { type: "thread mill", description: "M6 TM", geometry: { DC: 4.8 } },
      ],
    };
    const r = importToolLibrary(JSON.stringify(lib));
    expect(r.format).toBe("fusion-json");
    expect(r.tools.map((t) => [t.number, t.kind, t.diameter])).toEqual([[4, "flat", 6], [5, "bull", 6.35], [6, "drill", 3.3], [7, "chamfer", 8]]);
    expect(r.tools[0]).toMatchObject({ name: "6mm 3FL (Acme)", flutes: 3, flute_length: 18, stickout: 25, material: "carbide" });
    expect(r.tools[1]).toMatchObject({ corner_radius: 0.762, flute_length: 19.05 });
    expect(r.tools[2]).toMatchObject({ tip_angle: 135, material: "hss" });
    expect(r.tools[3]).toMatchObject({ tip_angle: 90 });
    expect(r.skipped).toEqual([{ name: "M6 TM", reason: expect.stringMatching(/thread mill/) }]);
  });

  it("reads a CSV with its own headers, in inches when it says so", () => {
    const r = importToolLibrary("T,Name,Type,Diameter (mm),Flutes,Flute length\n1,Rougher,Flat end mill,10,4,25\n2,Finisher,ball,6,2,12\n3,Mystery,saw,3,,\n");
    expect(r.format).toBe("csv");
    expect(r.tools.map((t) => [t.number, t.name, t.kind, t.diameter, t.flutes])).toEqual([[1, "Rougher", "flat", 10, 4], [2, "Finisher", "ball", 6, 2]]);
    expect(r.skipped[0].name).toBe("Mystery");
    expect(importToolLibrary("number;name;type;dia;unit\n1;Quarter;flat;0.25;inch").tools[0].diameter).toBe(6.35);
  });

  it("refuses what it cannot read, and moves clashing numbers", () => {
    expect(() => importToolLibrary("hello")).toThrow(/header row/);
    expect(() => importToolLibrary("a,b\n1,2")).toThrow(/diameter/);
    expect(renumber([{ name: "a", number: 1, kind: "flat", diameter: 6 }, { name: "b", number: 2, kind: "flat", diameter: 3 }], [1, 2]).map((t) => t.number)).toEqual([3, 4]);
  });
});
