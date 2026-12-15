import { describe, expect, it } from "vitest";
import { decimals, formatNumber, hasOwnUnit, isTightUnit, parseNumber, stepFactor, stepText, stepValue, tidyNumberText, withUnit } from "./number";

describe("parseNumber", () => {
  it("reads plain numbers in the forms people type", () => {
    expect(parseNumber("10")).toBe(10);
    expect(parseNumber(" 10.5 ")).toBe(10.5);
    expect(parseNumber("-3")).toBe(-3);
    expect(parseNumber("+3")).toBe(3);
    expect(parseNumber(".5")).toBe(0.5);
    expect(parseNumber("5.")).toBe(5);
    expect(parseNumber("1e3")).toBe(1000);
  });

  it("treats a Unicode minus or a pasted dash as minus", () => {
    expect(parseNumber("−2.5")).toBe(-2.5);
    expect(parseNumber("–4")).toBe(-4);
  });

  it("accepts the field's own unit, with or without a space, in any case", () => {
    expect(parseNumber("10 mm", "mm")).toBe(10);
    expect(parseNumber("10mm", "mm")).toBe(10);
    expect(parseNumber("10 MM", "mm")).toBe(10);
    expect(parseNumber("45°", "°")).toBe(45);
  });

  it("returns null for expressions, other units and incomplete input", () => {
    expect(parseNumber("10 in", "mm")).toBeNull();
    expect(parseNumber("10 mm")).toBeNull();
    expect(parseNumber("width/2")).toBeNull();
    expect(parseNumber("mm", "mm")).toBeNull();
    expect(parseNumber("")).toBeNull();
    expect(parseNumber("-")).toBeNull();
    expect(parseNumber(".")).toBeNull();
    expect(parseNumber("1.2.3")).toBeNull();
  });
});

describe("stepping", () => {
  it("steps by 1, Shift by 10 and Alt by 0.1", () => {
    expect(stepFactor({})).toBe(1);
    expect(stepFactor({ shiftKey: true })).toBe(10);
    expect(stepFactor({ altKey: true })).toBe(0.1);
    expect(stepValue(10, 1)).toBe(11);
    expect(stepValue(10, -1)).toBe(9);
    expect(stepValue(10, 1, { shiftKey: true })).toBe(20);
    expect(stepValue(10, 1, { altKey: true })).toBe(10.1);
  });

  it("rounds away floating-point noise", () => {
    expect(stepValue(0.2, 1, { altKey: true })).toBe(0.3);
    expect(stepValue(1.25, -1, { altKey: true })).toBe(1.15);
    expect(stepValue(0.7, 1, { altKey: true })).toBe(0.8);
    expect(stepValue(1, 1, { altKey: true }, { step: 0.01 })).toBe(1.001);
    expect(stepValue(3.14159, 1)).toBe(4.14159);
  });

  it("scales a custom step", () => {
    expect(stepValue(0, 1, {}, { step: 0.5 })).toBe(0.5);
    expect(stepValue(0, 1, { shiftKey: true }, { step: 0.5 })).toBe(5);
    expect(stepValue(0, 1, { altKey: true }, { step: 0.5 })).toBe(0.05);
  });

  it("clamps to min and max", () => {
    expect(stepValue(9.5, 1, {}, { max: 10 })).toBe(10);
    expect(stepValue(10, 1, { shiftKey: true }, { max: 10 })).toBe(10);
    expect(stepValue(0.5, -1, {}, { min: 0 })).toBe(0);
  });

  it("keeps integer fields whole", () => {
    expect(stepValue(3, 1, { altKey: true }, { integer: true })).toBe(4);
    expect(stepValue(3, 1, { shiftKey: true }, { integer: true })).toBe(13);
    expect(stepValue(2.6, 1, {}, { integer: true })).toBe(4);
  });

  it("never produces -0", () => {
    expect(Object.is(stepValue(0.1, -1, { altKey: true }), 0)).toBe(true);
    expect(Object.is(stepValue(1, -1), 0)).toBe(true);
  });
});

describe("stepText", () => {
  it("keeps the unit the user typed", () => {
    expect(stepText("10 mm", 1, {}, { unit: "mm" })).toBe("11 mm");
    expect(stepText("10mm", -1, { shiftKey: true }, { unit: "mm" })).toBe("0mm");
    expect(stepText("10", 1, {}, { unit: "mm" })).toBe("11");
  });

  it("steps an empty field from zero, then clamps", () => {
    expect(stepText("", 1)).toBe("1");
    expect(stepText("", -1)).toBe("-1");
    expect(stepText("", 1, {}, { min: 5 })).toBe("5");
  });

  it("leaves expressions and other units alone", () => {
    expect(stepText("width/2", 1)).toBeNull();
    expect(stepText("1 in", 1, {}, { unit: "mm" })).toBeNull();
  });

  it("normalises a Unicode minus", () => {
    expect(stepText("−2", 1)).toBe("-1");
  });
});

describe("formatting", () => {
  it("drops trailing zeros and noise", () => {
    expect(formatNumber(0.1 + 0.2)).toBe("0.3");
    expect(formatNumber(10)).toBe("10");
    expect(formatNumber(2.5)).toBe("2.5");
    expect(formatNumber(-0)).toBe("0");
    expect(formatNumber(1 / 3, 3)).toBe("0.333");
    expect(formatNumber(Number.NaN)).toBe("");
  });

  it("counts decimals, including exponent forms", () => {
    expect(decimals(10)).toBe(0);
    expect(decimals(1.25)).toBe(2);
    expect(decimals(1e-7)).toBe(7);
    expect(decimals(1.5e-3)).toBe(4);
  });

  it("knows when the text carries its own unit", () => {
    expect(hasOwnUnit("10")).toBe(false);
    expect(hasOwnUnit("width/2")).toBe(false);
    expect(hasOwnUnit("1 in")).toBe(true);
    expect(hasOwnUnit("45°")).toBe(true);
    expect(hasOwnUnit("10 mm ")).toBe(true);
  });
});

describe("value and unit together", () => {
  it("writes angle marks against the number and other units after a space", () => {
    expect(withUnit("10", "mm")).toBe("10 mm");
    expect(withUnit("45", "°")).toBe("45°");
    expect(withUnit("10")).toBe("10");
    expect(isTightUnit("°")).toBe(true);
    expect(isTightUnit("mm")).toBe(false);
  });

  it("tidies a committed plain number into the field's own form", () => {
    expect(tidyNumberText("10", "mm")).toBe("10 mm");
    expect(tidyNumberText("010", "mm")).toBe("10 mm");
    expect(tidyNumberText("10mm", "mm")).toBe("10 mm");
    expect(tidyNumberText("1.", "mm")).toBe("1 mm");
    expect(tidyNumberText("−2.5", "mm")).toBe("-2.5 mm");
    expect(tidyNumberText("0", "°")).toBe("0°");
    expect(tidyNumberText("12", undefined)).toBe("12");
  });

  it("keeps every typed decimal and leaves anything that is not a plain number alone", () => {
    expect(tidyNumberText("3.14159265", "mm")).toBe("3.14159265 mm");
    expect(tidyNumberText("width / 2", "mm")).toBe("width / 2");
    expect(tidyNumberText("1 in", "mm")).toBe("1 in");
    expect(tidyNumberText("", "mm")).toBe("");
  });
});
