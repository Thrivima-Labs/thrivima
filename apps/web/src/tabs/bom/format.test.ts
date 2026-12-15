import { describe, expect, it } from "vitest";
import { currencySymbol, formatMoney, massText, parseMass, parseNumber } from "./format";

describe("money", () => {
  it("formats in the BOM's currency and leaves no cost empty", () => {
    expect(formatMoney(1234.5, "USD", "en-US")).toBe("$1,234.50");
    expect(formatMoney(3, "EUR", "de-DE")).toBe("3,00 €");
    expect(formatMoney(1234.5, "JPY", "en-US")).toBe("¥1,235");
    expect(formatMoney(12.5, "USD", "en-IN")).toBe("$12.50");
    expect(formatMoney(0, "USD", "en-US")).toBe("");
    expect(formatMoney(null, "USD", "en-US")).toBe("");
  });
  it("falls back to dollars for an unknown code", () => {
    expect(formatMoney(2, "NOPE", "en-US")).toBe("$2.00");
    expect(currencySymbol("EUR", "en-US")).toBe("€");
  });
});

describe("mass", () => {
  it("reads 21 cm³ of aluminium as 56.7 g", () => {
    expect(massText(0.0567)).toBe("56.7 g");
    expect(massText(1.25)).toBe("1.250 kg");
    expect(massText(0)).toBe("");
  });
  it("parses a typed mass with or without its unit (bare numbers are grams)", () => {
    expect(parseMass("56.7 g")).toBeCloseTo(0.0567, 9);
    expect(parseMass("56,7")).toBeCloseTo(0.0567, 9);
    expect(parseMass("1.2 kg")).toBeCloseTo(1.2, 9);
    expect(parseMass("1 lb")).toBeCloseTo(0.45359237, 9);
    expect(parseMass("")).toBeNull();
    expect(parseMass("heavy")).toBeNaN();
  });
});

describe("parseNumber", () => {
  it("ignores currency signs and grouping, and takes either decimal mark", () => {
    expect(parseNumber("$1,234.50")).toBe(1234.5);
    expect(parseNumber("1.234,50 €")).toBe(1234.5);
    expect(parseNumber("3,5")).toBe(3.5);
    expect(parseNumber("12,345,678")).toBe(12345678);
    expect(parseNumber("  ")).toBeNull();
    expect(parseNumber("abc")).toBeNaN();
    expect(parseNumber("-2")).toBe(-2);
  });
});
