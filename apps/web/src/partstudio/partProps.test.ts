import { describe, expect, it } from "vitest";
import { MATERIALS } from "../tabs/bomData";
import { appearanceFor } from "../viewport/materials";
import { formatMass } from "../ui/format";
import {
  appearanceOf,
  densityOf,
  displayPartName,
  hexToRgb,
  massGrams,
  MATERIAL_NAMES,
  parsePartProps,
  partNameTaken,
  rgbToHex,
  serializePartProps,
  systemMassGrams,
  withMaterial,
  withPartName,
} from "./partProps";

describe("part properties", () => {
  it("weighs a 21 cm³ Aluminium 6061 block at 56.7 g", () => {
    expect(MATERIALS["Aluminium 6061"]).toBe(2.7);
    expect(massGrams(21_000, 2.7)).toBeCloseTo(56.7, 6);
    expect(formatMass(56.7)).toBe("56.7 g");
  });

  it("uses the material's manufacturing density when density is omitted", () => {
    expect(densityOf({ material: "aluminium 6061" })).toBe(2.7);
    expect(densityOf({ material: "Steel" })).toBe(7.85);
    expect(densityOf({ material: "Steel", density: 7.2 })).toBe(7.2);
    expect(densityOf({})).toBeUndefined();
    expect(massGrams(1000, undefined)).toBeUndefined();
  });

  it("loads every standard manufacturing material the BOM already offers", () => {
    expect(MATERIAL_NAMES).toEqual(Object.keys(MATERIALS));
    expect(MATERIAL_NAMES).toContain("Aluminium 6061");
    expect(MATERIAL_NAMES).toContain("Stainless steel 304");
    expect(MATERIAL_NAMES).toContain("ABS");
  });

  it("picks a material by filling its standard density, and omits that density on save", () => {
    const next = withMaterial({}, "Aluminium 6061");
    expect(next).toEqual({ material: "Aluminium 6061", density: 2.7 });
    expect(serializePartProps(next)).toEqual({ material: "Aluminium 6061" });
    expect(serializePartProps({ material: "Aluminium 6061", density: 2.8 })).toEqual({
      material: "Aluminium 6061",
      density: 2.8,
    });
  });

  it("tints the material's look with a custom colour, and paints CAD satin when only a colour is set", () => {
    const painted = parsePartProps({ material: "Brass", color: [0.2, 0.4, 0.6] });
    expect(appearanceOf(painted)).toEqual(appearanceFor("Brass", [0.2, 0.4, 0.6]));
    expect(appearanceOf({ color: [1, 0, 0] })).toEqual(appearanceFor(null, [1, 0, 0]));
    expect(appearanceOf({})).toBeUndefined();
    expect(serializePartProps({})).toBeNull();
  });

  it("round-trips a hex colour", () => {
    expect(rgbToHex([1, 0, 0])).toBe("#ff0000");
    expect(hexToRgb("#00ff80")).toEqual([0, 1, 128 / 255]);
    expect(hexToRgb("not a colour")).toBeNull();
  });

  it("keeps a custom Bodies-list name and omits the kernel default", () => {
    expect(displayPartName("Part 1", undefined)).toBe("Part 1");
    expect(displayPartName("Part 1", { name: "Bracket" })).toBe("Bracket");
    expect(withPartName({ material: "Steel" }, "Bracket", "Part 1")).toEqual({ material: "Steel", name: "Bracket" });
    expect(withPartName({ name: "Bracket", material: "Steel" }, "Part 1", "Part 1")).toEqual({ material: "Steel" });
    expect(serializePartProps({ name: "Bracket" })).toEqual({ name: "Bracket" });
    expect(parsePartProps({ name: "  Lid  ", material: "ABS" })).toEqual({ name: "Lid", material: "ABS" });
    const bodies = [{ id: "a", name: "Part 1" }, { id: "b", name: "Part 2" }];
    const parts = { a: { name: "Bracket" } };
    expect(partNameTaken("bracket", "b", bodies, parts)).toBe("A part named Bracket already exists");
    expect(partNameTaken("Part 2", "a", bodies, parts)).toBe("A part named Part 2 already exists");
    expect(partNameTaken("Lid", "a", bodies, parts)).toBeNull();
  });

  it("sums the parts that have a density and counts the rest", () => {
    const bodies = [
      { id: "a", mass: { volume: 21_000 } },
      { id: "b", mass: { volume: 10_000 } },
      { id: "c", mass: { volume: 5_000 } },
    ];
    const props = { a: { material: "Aluminium 6061" }, b: { density: 1.24 } };
    const { total, unweighed } = systemMassGrams(bodies, (id) => props[id as keyof typeof props]);
    expect(total).toBeCloseTo(56.7 + 12.4, 6);
    expect(unweighed).toBe(1);
  });
});

describe("part appearance (display opacity)", () => {
  it("round-trips through the stored entry, keeps the rest, and reaches the view", () => {
    const p = parsePartProps({ name: "Lid", material: "Steel", appearance: { opacity: 0.3 } });
    expect(p.appearance).toEqual({ opacity: 0.3 });
    expect(serializePartProps(p)).toMatchObject({ name: "Lid", material: "Steel", appearance: { opacity: 0.3 } });
    expect(appearanceOf(p)?.opacity).toBe(0.3);
    // Only an opacity set: the default look, translucent.
    expect(appearanceOf(parsePartProps({ appearance: { opacity: 0.5 } }))).toEqual({ ...appearanceFor(null, null), opacity: 0.5 });
    // Opaque: no opacity on the look; nonsense is ignored.
    expect(appearanceOf(parsePartProps({ material: "Steel", appearance: { opacity: 1 } }))?.opacity).toBeUndefined();
    expect(parsePartProps({ appearance: { opacity: "x" } }).appearance).toBeUndefined();
  });
});

describe("fixed parts", () => {
  it("keeps fixed only when it is true, alongside the rest", () => {
    expect(parsePartProps({ name: "Base", fixed: true })).toEqual({ name: "Base", fixed: true });
    expect(parsePartProps({ fixed: "yes" })).toEqual({});
    expect(serializePartProps({ name: "Base", fixed: true })).toEqual({ name: "Base", fixed: true });
    expect(serializePartProps({ fixed: false })).toBeNull();
  });
});
