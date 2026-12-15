import { describe, expect, it } from "vitest";
import { formatLength, formatMass, formatVolume, plural } from "./numbers";

const US = { locale: "en-US" };

describe("plural", () => {
  it("picks the English form and prefixes the count", () => {
    expect(plural(0, "edge", "edges", US)).toBe("0 edges");
    expect(plural(1, "edge", "edges", US)).toBe("1 edge");
    expect(plural(2, "edge", "edges", US)).toBe("2 edges");
    expect(plural(1.5, "mate", "mates", US)).toBe("1.5 mates");
    expect(plural(-1, "degree", "degrees", US)).toBe("-1 degree");
  });

  it("picks the form for the number it prints", () => {
    expect(plural(1.004, "edge", "edges", US)).toBe("1 edge");
    expect(plural(1.01, "edge", "edges", US)).toBe("1.01 edges");
  });

  it("keeps several words together", () => {
    expect(plural(3, "open design review", "open design reviews", US)).toBe("3 open design reviews");
  });

  it("groups large counts the locale's way", () => {
    expect(plural(1204, "face", "faces", US)).toBe("1,204 faces");
  });

  it("uses English plural rules even for a locale with other rules", () => {
    // French treats 0 as singular; the words are English, so 0 stays plural.
    expect(plural(0, "edge", "edges", { locale: "fr-FR" })).toBe("0 edges");
  });
});

describe("formatLength", () => {
  it("fixes the decimals per unit so columns line up", () => {
    expect(formatLength(12.5)).toBe("12.50 mm");
    expect(formatLength(0)).toBe("0.00 mm");
    expect(formatLength(12.5, "in")).toBe("0.492 in");
    expect(formatLength(25.4, "in")).toBe("1.000 in");
    expect(formatLength(-3, "mm")).toBe("-3.00 mm");
  });

  it("takes the number of decimals, clamped to 0..10", () => {
    expect(formatLength(10, "mm", 0)).toBe("10 mm");
    expect(formatLength(1234.5678, "mm", 1)).toBe("1234.6 mm");
    expect(formatLength(1, "mm", -2)).toBe("1 mm");
    expect(formatLength(1, "mm", 2.6)).toBe("1.000 mm");
    expect(formatLength(1, "mm", 99)).toBe("1.0000000000 mm");
  });

  it("rounds the decimal value half away from zero", () => {
    expect(formatLength(1.005)).toBe("1.01 mm");
    expect(formatLength(2.675)).toBe("2.68 mm");
    expect(formatLength(-1.005)).toBe("-1.01 mm");
    expect(formatLength(1.0049)).toBe("1.00 mm");
  });

  it("never prints a negative zero", () => {
    expect(formatLength(-0.001)).toBe("0.00 mm");
    expect(formatLength(-0)).toBe("0.00 mm");
    expect(formatLength(-1e-9, "in")).toBe("0.000 in");
  });

  it("handles tiny and huge values", () => {
    expect(formatLength(1e-7)).toBe("0.00 mm");
    expect(formatLength(1.234e-6, "mm", 9)).toBe("0.000001234 mm");
    expect(formatLength(123456789.125)).toBe("123456789.13 mm");
  });

  it("shows a dash for values that are not numbers", () => {
    expect(formatLength(Number.NaN)).toBe("—");
    expect(formatLength(Number.POSITIVE_INFINITY, "in")).toBe("—");
  });

  it("stays parseable by the expression language: dot decimals, no grouping, ASCII minus and space", () => {
    for (const v of [0, 1.005, -12345.678, 99999.999, 0.0005]) {
      for (const u of ["mm", "in"] as const) expect(formatLength(v, u)).toMatch(/^-?\d+(\.\d+)? (mm|in)$/);
    }
  });
});

describe("formatMass", () => {
  it("prints grams until a kilogram, then kilograms", () => {
    expect(formatMass(56.7)).toBe("56.7 g");
    expect(formatMass(0.45)).toBe("0.45 g");
    expect(formatMass(1250)).toBe("1.250 kg");
    expect(formatMass(Number.NaN)).toBe("—");
  });
});

describe("formatVolume", () => {
  // Fifteen Ø0.3 × 0.5 mm grille holes in a 3.8 cm³ body: the report read "0.00 cm³".
  const holes = 15 * Math.PI * 0.15 ** 2 * 0.5;
  it("never shows a non-zero volume as 0", () => {
    expect(formatVolume(holes)).toBe("0.530 mm³");
    expect(formatVolume(0.0004)).toBe("400000 µm³");
    expect(formatVolume(1e-6, "in")).not.toMatch(/^-?0(\.0*)? in³$/);
    expect(formatVolume(0)).toBe("0 mm³");
  });
  it("shows cm³ to 4 places, so a small feature moves the number", () => {
    expect(formatVolume(3800)).toBe("3.8000 cm³");
    expect(formatVolume(3800 - holes)).toBe("3.7995 cm³");
    expect(formatVolume(860)).toBe("860.0 mm³");
    expect(formatVolume(12.345)).toBe("12.3 mm³");
    expect(formatVolume(-0.25)).toBe("-0.250 mm³");
  });
  it("inches: 4 places from 1 in³, 3 significant figures below", () => {
    expect(formatVolume(16387.064, "in")).toBe("1.0000 in³");
    expect(formatVolume(holes, "in")).toBe("0.0000324 in³");
  });
});
