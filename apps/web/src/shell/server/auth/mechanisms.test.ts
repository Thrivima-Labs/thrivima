import { describe, expect, it } from "vitest";
import { massProperties, OVERALL, POCKET, HOUSING_WIDTH, NIPPLE, shoelace, baseOutline, BASE, housingOutline, HOUSING_RADIUS, SHAFT_HEIGHT } from "./bracket";
import { belowTopDeadCentre, CRANK_RADIUS, crankPin, DISPLACEMENT, FIRING_ORDER, pistonPin, ROD_LENGTH, rodLean, STROKE, THROWS } from "./mechanisms";

describe("engine slider-crank", () => {
  it("is a two-litre square four", () => {
    expect(Math.round(DISPLACEMENT)).toBe(1998);
    expect(FIRING_ORDER).toEqual([1, 3, 4, 2]);
    // Pairs of throws: 1 with 4, 2 with 3, half a turn apart.
    expect(THROWS[0]).toBe(THROWS[3]);
    expect(THROWS[1] - THROWS[0]).toBeCloseTo(Math.PI, 12);
  });

  it.each([0, 0.4, 1.3, Math.PI / 2, 2.9, Math.PI, 4.4, 6])("keeps the rod's length and points it at the piston at %f rad", (a) => {
    const [y, z] = crankPin(a);
    const pin = pistonPin(a);
    expect(Math.hypot(pin - y, z)).toBeCloseTo(ROD_LENGTH, 9);
    const lean = rodLean(a);
    expect(y + ROD_LENGTH * Math.cos(lean)).toBeCloseTo(pin, 9);
    expect(z + ROD_LENGTH * Math.sin(lean)).toBeCloseTo(0, 9);
  });

  it("travels one stroke between the dead centres", () => {
    expect(pistonPin(0) - pistonPin(Math.PI)).toBeCloseTo(STROKE, 9);
    expect(belowTopDeadCentre(0)).toBeCloseTo(0, 9);
    expect(belowTopDeadCentre(Math.PI)).toBeCloseTo(2 * CRANK_RADIUS, 9);
  });
});

describe("pillow block", () => {
  it("is 140 × 90 × 70 overall", () => {
    expect(OVERALL).toEqual([140, 90, 70]);
  });

  // The outlines are polygons, so their arcs measure a hair under true circles: within 0.1 %.
  const near = (a: number, b: number) => expect(Math.abs(a / b - 1)).toBeLessThan(1e-3);

  it("measures its own outlines to within the arcs' sampling", () => {
    const r = BASE.corner;
    near(shoelace(baseOutline()).area, BASE.length * BASE.width - (4 - Math.PI) * r * r);
    const R = HOUSING_RADIUS;
    near(shoelace(housingOutline(0)).area, 2 * R * SHAFT_HEIGHT + (Math.PI * R * R) / 2);
  });

  it("weighs about 2.3 kg in steel, centred on its own axes", () => {
    const v1 = massProperties("v1");
    expect(v1.mass).toBeGreaterThan(2.2);
    expect(v1.mass).toBeLessThan(2.35);
    expect(v1.com[0]).toBeCloseTo(0, 9);
    expect(v1.com[2]).toBeCloseTo(0, 9);
    expect(v1.com[1]).toBeGreaterThan(BASE.thickness);
    expect(v1.com[1]).toBeLessThan(SHAFT_HEIGHT);
  });

  it("merges the slot and the nipple into the mass", () => {
    const v1 = massProperties("v1");
    const merged = massProperties("merged");
    const slot = (POCKET.width * POCKET.height - (4 - Math.PI) * POCKET.corner ** 2) * HOUSING_WIDTH;
    const nipple = Math.PI * NIPPLE.radius ** 2 * NIPPLE.height;
    near(v1.volume - merged.volume, slot - nipple);
  });
});
