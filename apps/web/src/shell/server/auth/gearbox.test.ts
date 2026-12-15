import { describe, expect, it } from "vitest";
import { CENTRE_DISTANCE, gearOutline, MODULE, PLANET_COUNT, PLANET_TEETH, planetAngle, planetPhase, poseAt, RATIO, RING_TEETH, ringToothSpaces, SUN_TEETH } from "./gearbox";

const TAU = 2 * Math.PI;
/** Distance of x from the nearest whole number. */
const offWhole = (x: number) => Math.abs(x - Math.round(x));

describe("planetary gearbox", () => {
  it("is a valid planetary set", () => {
    expect(RING_TEETH).toBe(SUN_TEETH + 2 * PLANET_TEETH);
    expect((SUN_TEETH + RING_TEETH) % PLANET_COUNT).toBe(0);
    expect(RATIO).toBe(5);
    expect(CENTRE_DISTANCE).toBe(30);
  });

  // Tooth phase along a direction: 0 where a tooth (or, for the ring, a tooth space) is centred.
  // Meshing gears keep sun + planet phases half a pitch apart, and planet and ring phases equal.
  it.each([0, 0.1, 0.77, 1.3, 2.9, 7.4])("keeps every planet in mesh at carrier angle %f", (carrier) => {
    const pose = poseAt(carrier);
    for (let i = 0; i < PLANET_COUNT; i++) {
      const dir = planetAngle(i) + carrier;
      const planetAbs = planetPhase(i) + pose.carrier + pose.planetSpin;
      const sun = ((dir - pose.sun) * SUN_TEETH) / TAU;
      const planetTowardSun = ((dir + Math.PI - planetAbs) * PLANET_TEETH) / TAU;
      expect(offWhole(sun + planetTowardSun - 0.5)).toBeLessThan(1e-9);
      const planetTowardRing = ((dir - planetAbs) * PLANET_TEETH) / TAU;
      const ringSpace = ((dir - Math.PI / RING_TEETH) * RING_TEETH) / TAU;
      expect(offWhole(planetTowardRing - ringSpace)).toBeLessThan(1e-9);
    }
  });

  it("draws teeth between the root and tip circles", () => {
    const pts = gearOutline(SUN_TEETH);
    const radii = pts.map(([x, y]) => Math.hypot(x, y));
    const pitch = (SUN_TEETH * MODULE) / 2;
    expect(Math.min(...radii)).toBeCloseTo(pitch - 1.25 * MODULE, 6);
    expect(Math.max(...radii)).toBeCloseTo(pitch + MODULE, 6);
    // Every tooth keeps a tip land: the involute never crosses itself.
    expect(pts.length).toBe(SUN_TEETH * (2 * 7 + 3));
  });

  it("opens the ring's tooth spaces outward", () => {
    const radii = ringToothSpaces().map(([x, y]) => Math.hypot(x, y));
    const pitch = (RING_TEETH * MODULE) / 2;
    expect(Math.min(...radii)).toBeCloseTo(pitch - MODULE, 6);
    expect(Math.max(...radii)).toBeCloseTo(pitch + 1.25 * MODULE, 6);
  });
});
