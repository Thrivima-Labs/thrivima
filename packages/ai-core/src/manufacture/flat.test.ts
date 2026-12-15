import { describe, expect, it } from "vitest";
import { cutList } from "./flat";
import { cutCsv, jobFiles } from "./files";
import { nestSheets } from "./nestSheets";
import { assembly, doc, instance, plateBody, sheetBody, studio } from "./testkit";

const parts = { b2: { name: "Gusset", material: "Aluminium 6061" } };

describe("cut list", () => {
  it("lists sheet-metal flats with quantities from the assembly", () => {
    const s = studio("ps1", "Chassis", [sheetBody("b1", "Side plate", 200, 100, 2, [{ x: 20, y: 20, r: 4 }, { x: 180, y: 20, r: 4 }]), sheetBody("b2", "Gusset", 80, 40, 3), sheetBody("b3", "Lid", 150, 120, 2, [], "aluminium_5052", 2)], parts);
    const d = doc([s], [assembly("a1", "Robot", [instance("i1", "Side plate 1", "ps1", "b1"), instance("i2", "Side plate 2", "ps1", "b1"), instance("i3", "Gusset", "ps1", "b2"), instance("i4", "Lid", "ps1", "b3")])]);
    const r = cutList(d);
    // By material, then thickness, then the larger flat first.
    expect(r.rows.map((x) => [x.name, x.material, x.thickness, x.quantity, x.length, x.width, x.holes, x.bends])).toEqual([
      ["Side plate", "Aluminium 5052", 2, 2, 200, 100, 2, 0],
      ["Lid", "Aluminium 5052", 2, 1, 150, 120, 0, 2],
      ["Gusset", "Aluminium 6061", 3, 1, 80, 40, 0, 0],
    ]);
    expect(r.rows.find((x) => x.name === "Side plate")!.area_mm2).toBeCloseTo(200 * 100 - 2 * Math.PI * 16, 0);
    expect(r.totals.pieces).toBe(4);
    expect(r.rows.find((x) => x.name === "Gusset")!.mass_kg).toBeCloseTo((80 * 40 * 3 * 2.7) / 1e6, 5);
    const csv = cutCsv(r.rows).split("\n");
    expect(csv[0]).toBe("Item,Name,Material,Thickness (mm),Qty,Length (mm),Width (mm),Area (mm2),Holes,Bends,Mass each (kg),Source,Notes");
    expect(csv).toHaveLength(4);
    expect(csv.some((l) => /^\d,Side plate,Aluminium 5052,2,2,200,100,/.test(l))).toBe(true);
  });

  it("groups identical parts and counts a part no assembly places once, with a note", () => {
    const s = studio("ps1", "P", [sheetBody("a", "Rib A", 100, 50, 2), sheetBody("b", "Rib B", 100, 50, 2), sheetBody("c", "Spare", 60, 60, 2)]);
    const r = cutList(doc([s], [assembly("a1", "Asm", [instance("i1", "Rib A", "ps1", "a"), instance("i2", "Rib B", "ps1", "b")])]));
    expect(r.rows).toHaveLength(2);
    const rib = r.rows.find((x) => x.length === 100)!;
    expect(rib.quantity).toBe(2);
    expect(rib.name).toBe("Rib A / Rib B");
    const spare = r.rows.find((x) => x.name === "Spare")!;
    expect(spare.quantity).toBe(1);
    expect(spare.placed).toBe(false);
    expect(spare.notes.join(" ")).toMatch(/Not placed in any assembly/);
  });

  it("falls back to the projected outline of a thin plate, with a clear warning, and skips blocks and frame members", () => {
    const s = studio("ps1", "P", [plateBody("p", "Base plate", 100, 60, 5, { hole: [30, 20, 20, 20] }), plateBody("d", "Disc", 50, 50, 4, { round: true }), plateBody("blk", "Block", 40, 40, 40)], {}, { m1: { feature: "f", profile: "shs", label: "SHS", length: 100, angles: [0, 0] } });
    const r = cutList(doc([s]));
    const plate = r.rows.find((x) => x.name === "Base plate")!;
    expect(plate.source).toBe("projection");
    expect(plate.thickness).toBeCloseTo(5, 3);
    expect([plate.length, plate.width]).toEqual([100, 60]);
    expect(plate.holes).toBe(1);
    expect(plate.area_mm2).toBeCloseTo(100 * 60 - 400, 1);
    expect(plate.notes.join(" ")).toMatch(/projected from the part's largest planar face, not a flat pattern/);
    expect(r.warnings.join(" ")).toMatch(/Base plate.*projected/);
    const disc = r.parts.find((p) => p.name === "Disc")!;
    expect(disc.loops[0].edges[0].type).toBe("circle");
    expect(r.skipped.find((k) => k.name === "Block")!.reason).toMatch(/not a plate|not a thin part/);
    // m1 has no body here, so nothing is reported for it; a body with that id would be listed as a frame member.
    const withMember = studio("ps2", "F", [plateBody("m1", "Tube 1", 100, 60, 5)], {}, { m1: { feature: "f", profile: "shs", label: "SHS", length: 100, angles: [0, 0] } });
    expect(cutList(doc([withMember])).skipped[0].reason).toMatch(/frame member/);
  });

  it("projection can be turned off, and the projected plate squares up when it was turned in space", () => {
    const s = studio("ps1", "P", [plateBody("p", "Plate", 100, 60, 5)]);
    expect(cutList(doc([s]), { projection: false }).rows).toEqual([]);
    // Turn the plate 30° about Z in its mesh: the outline still comes out as 100 × 60.
    const b = plateBody("p", "Plate", 100, 60, 5);
    const pos = b.mesh!.positions as Float32Array;
    const c = Math.cos(Math.PI / 6), sn = Math.sin(Math.PI / 6);
    for (let i = 0; i < pos.length; i += 3) [pos[i], pos[i + 1]] = [pos[i] * c - pos[i + 1] * sn, pos[i] * sn + pos[i + 1] * c];
    const r = cutList(doc([studio("ps1", "P", [b])]));
    expect([r.rows[0].length, r.rows[0].width]).toEqual([100, 60]);
  });
});

describe("nest job files", () => {
  it("nests the cut list per material and thickness, and writes sheet DXFs, part DXFs, CSV and a manifest", () => {
    const s = studio("ps1", "Chassis", [sheetBody("b1", "Side plate", 400, 300, 2, [{ x: 50, y: 50, r: 10 }]), sheetBody("b2", "Gusset", 80, 40, 3)], parts);
    const d = doc([s], [assembly("a1", "Robot", [instance("i1", "S1", "ps1", "b1"), instance("i2", "S2", "ps1", "b1"), instance("i3", "S3", "ps1", "b1"), instance("i4", "G", "ps1", "b2")])]);
    const r = nestSheets(d, { sheet: [1000, 700], margin: 5, spacing: 3 });
    // 3 side plates of 400 × 300 fit a 1000 × 700 sheet (two across, one above); the gusset is another material and thickness.
    expect(r.totals.sheets).toBe(2);
    expect(r.groups.map((g) => [g.material, g.thickness, g.sheets, g.pieces])).toEqual([["Aluminium 5052", 2, 1, 3], ["Aluminium 6061", 3, 1, 1]]);
    expect(r.sheets[0].utilisation).toBeGreaterThan(0.5);
    const files = jobFiles(r, { generated: "2026-01-01T00:00:00Z", document: "Test robot" });
    const names = files.map((f) => f.path);
    expect(names).toEqual(expect.arrayContaining(["cut-list.csv", "manifest.json", "sheets/aluminium-5052_2mm_S01.dxf", "sheets/aluminium-6061_3mm_S02.dxf", "parts/side-plate.dxf", "parts/gusset.dxf"]));
    const dxf = files.find((f) => f.path === "sheets/aluminium-5052_2mm_S01.dxf")!.text;
    expect(dxf).toMatch(/\$INSUNITS\n70\n4/);
    for (const layer of ["SHEET", "CUT_INNER", "CUT_OUTER", "LABEL"]) expect(dxf).toContain(`\n2\n${layer}\n70\n0\n62\n`);
    expect((dxf.match(/\nCIRCLE\n/g) ?? []).length).toBe(3);
    // Holes come before outlines in the file, the order a laser should cut them in.
    expect(dxf.indexOf("\nCIRCLE\n")).toBeLessThan(dxf.indexOf("\n8\nCUT_OUTER\n"));
    const m = JSON.parse(files.find((f) => f.path === "manifest.json")!.text);
    expect(m.units).toBe("mm");
    expect(m.sheets).toHaveLength(2);
    expect(m.sheets[0].parts).toHaveLength(3);
    expect(m.sheets[0].file).toBe("sheets/aluminium-5052_2mm_S01.dxf");
    expect(m.cut_list).toHaveLength(2);
  });

  it("per-part layers carry the part name", () => {
    const s = studio("ps1", "P", [sheetBody("b1", "Plate A", 100, 80, 2, [{ x: 20, y: 20, r: 5 }])]);
    const r = nestSheets(doc([s]), { sheet: [500, 500] });
    const f = jobFiles(r, { layers: "part", generated: "x" }).find((x) => x.path.startsWith("sheets/"))!;
    expect(f.text).toMatch(/\nPLATE_A_1_CUT_OUTER\n/);
    expect(f.text).toMatch(/\nPLATE_A_1_CUT_INNER\n/);
  });

  it("reports parts that fit no sheet instead of dropping them", () => {
    const s = studio("ps1", "P", [sheetBody("b1", "Long rail", 3000, 60, 2)]);
    const r = nestSheets(doc([s]), { sheet: [1220, 2440] });
    expect(r.totals.sheets).toBe(0);
    expect(r.unplaced).toHaveLength(1);
    expect(r.warnings.join(" ")).toMatch(/Long rail.*does not fit/);
  });
});
