import { describe, expect, it } from "vitest";
import { documentSheetProps, massLabel, partMass, sheetProps } from "./titleBlock";
import type { Document } from "./types";

describe("title block mass", () => {
  it("is volume × density, an entered BOM mass winning", () => {
    // 21 cm³ of Aluminium 6061 is 56.7 g.
    expect(partMass({ id: "a", material: "Aluminium 6061", volume: 21000 })).toBeCloseTo(0.0567, 6);
    expect(partMass({ id: "a", material: "pla", volume: 10000 })).toBeCloseTo(0.0124, 6);
    expect(partMass({ id: "a", material: "Unobtainium", density: 2, volume: 1000 })).toBeCloseTo(0.002, 6);
    expect(partMass({ id: "a", material: "Steel", volume: 1000, bom: { mass: 0.5 } })).toBe(0.5);
    expect(partMass({ id: "a", material: "Steel", volume: 1000, bom: { mass: "" } })).toBeCloseTo(0.00785, 6);
    expect(partMass({ id: "a", material: "Steel" })).toBeNull();
    expect(partMass({ id: "a", volume: 1000 })).toBeNull();
  });

  it("reads in grams below a kilogram, kilograms above", () => {
    expect(massLabel(0.0567)).toBe("56.7 g");
    expect(massLabel(1.25)).toBe("1.250 kg");
    expect(massLabel(0.0004)).toBe("0.40 g");
  });
});

describe("sheetProps", () => {
  const src = { tab: "ps" };
  const parts = [
    { id: "b1", name: "Base", bom: { part_number: "P-100", material: "Aluminium 6061" }, volume: 21000 },
    { id: "b2", name: "Lid", bom: { part_number: "P-101" }, material: "Aluminium 6061", volume: 1000 },
  ];

  it("fills MATERIAL and MASS for one part, the Component's material first", () => {
    expect(sheetProps({ ...src, part: "b1" }, parts, "PS", "Doc")).toEqual({ name: "Base", document: "Doc", part_number: "P-100", material: "Aluminium 6061", mass: "56.7 g" });
    const studioWins = [{ id: "c", bom: { material: "Steel" }, material: "PLA", volume: 10000 }];
    expect(sheetProps({ ...src, part: "c" }, studioWins, "PS", "Doc")).toMatchObject({ material: "PLA", mass: "12.4 g" });
  });

  it("totals the mass of a whole Component only when every part has one", () => {
    expect(sheetProps(src, parts, "PS", "Doc")).toEqual({ name: "PS", document: "Doc", material: "Aluminium 6061", part_number: "P-100, P-101", mass: "59.4 g" });
    expect(sheetProps(src, [...parts, { id: "b3", volume: 500 }], "PS", "Doc").mass).toBeUndefined();
  });

  it("never prints a BOM's bare kg number as the mass", () => {
    expect(sheetProps({ ...src, part: "x" }, [{ id: "x", bom: { mass: 0.25 } }], "PS", "Doc").mass).toBe("250.0 g");
  });
});

describe("documentSheetProps", () => {
  const doc = {
    id: "d",
    name: "Arm",
    tabs: {
      ps: { id: "ps", name: "Links", order: "a", kind: { type: "part_studio", features: {}, order: [], collections: { parts: { b1: { name: "Upper arm", material: "PLA" } } } } },
      bom: { id: "bom", name: "BOM", order: "b", kind: { type: "bom", collections: { properties: { "ps:b1": { part_number: "SO-101-03" } } } } },
    },
  } as unknown as Document;

  it("reads the part's material, its BOM properties and the rebuild's volume", () => {
    expect(documentSheetProps(doc, { tab: "ps", part: "b1" }, [{ id: "b1", name: "Part 1", volume: 63900 }])).toEqual({
      name: "Upper arm",
      document: "Arm",
      part_number: "SO-101-03",
      material: "PLA",
      mass: "79.2 g",
    });
  });

  it("still fills MATERIAL when the rebuild gave no volume, and leaves surfaces out", () => {
    expect(documentSheetProps(doc, { tab: "ps" }, [{ id: "b1", volume: undefined }, { id: "s1", kind: "surface", volume: 5 }])).toMatchObject({ material: "PLA", name: "Upper arm" });
    expect(documentSheetProps(doc, { tab: "ps", part: "b1" }, [])).toMatchObject({ material: "PLA" });
    expect(documentSheetProps(doc, null, [])).toEqual({ document: "Arm" });
  });
});
