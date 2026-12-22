import { describe, expect, it } from "vitest";
import { familyOf, feaAdvice, feaWords, nearCopyOf, orientationWords, plain, recommend, times, verdictOf } from "./verdict";

describe("plain words for strength results", () => {
  it("never writes scientific notation", () => {
    expect(plain(2.32e-4)).toBe("0.000232");
    expect(plain(3e-9)).toBe("0.000000003");
    expect(plain(40384)).toBe("40,384");
    expect(plain(4.666)).toBe("4.67");
    expect(plain(-0.0477, 1)).toBe("-0.05");
    expect(times(2.333)).toBe("2.3×");
    expect(times(14.2)).toBe("14×");
  });

  it("calls a part safe from 1.5 × the target, marginal from the target, not safe below it", () => {
    expect(verdictOf(4.67, 2)).toBe("safe");
    expect(verdictOf(2.9, 2)).toBe("marginal");
    expect(verdictOf(2, 2)).toBe("marginal");
    expect(verdictOf(1.99, 2)).toBe("not_safe");
    expect(verdictOf(Number.NaN, 2)).toBe("not_safe");
  });

  it("states the consequence as the load it would carry, quoting the numbers", () => {
    const w = feaWords({ sf: 4.67, target: 2, governedBy: "layer_tension", heightMm: 7.79, deflectionMm: 0.566, appliedN: 50 });
    expect(w.headline).toBe("Safe by 2.3× · weakest at 7.8 mm up the print · bends 0.57 mm");
    expect(w.consequence).toBe("Would carry about 234 N before the layers pull apart (4.67 × the 50 N on it now; a linear estimate).");
    expect(feaWords({ sf: 0.62, target: 2, appliedN: 50 }).headline).toBe("Not safe: it fails at this load (safety factor 0.62)");
    expect(feaWords({ sf: 0.62, target: 2, appliedN: 50, governedBy: "layer_shear" }).consequence).toMatch(/^Would give way at about 31 N, less than the 50 N/);
  });

  it("says what to change with the study's own number and the button that does it", () => {
    const o = feaAdvice({ sf: 4.67, target: 2, governedBy: "layer_tension", orientation: { label: "rotate 90° about Y (part −X up)", sf: 10.7, current: 4.67 } });
    expect(o).toMatchObject({ action: "orient", text: "Rotating 90° about Y (part −X up) raises the safety factor to 10.7, from 4.67." });
    expect(feaAdvice({ sf: 1.2, target: 2, governedBy: "filament" })).toMatchObject({ action: "material", text: expect.stringContaining("about 1.7×") });
    expect(feaAdvice({ sf: 4.67, target: 2 }).action).toBe("study");
    expect(feaAdvice({ sf: 3.2, target: 2 })).toMatchObject({ action: null, text: "Nothing needs to change for your target of 2." });
  });

  it("names candidates by what they look like and recommends one", () => {
    expect(familyOf("ga", "Parametric ribs (GA + Nelder-Mead)")).toBe("Ribbed");
    expect(familyOf("simp", "Topology (SIMP), filter 1.5 elements")).toBe("Organic");
    expect(orientationWords("+Z up (as modelled)")).toBe("prints as shown, sitting on the bed");
    const cs = [
      { id: "c1", rank: 1, mass_g: 42.9, safety_factor: 39.8, target_safety_factor: 2, safe: true, rejected: false, family: "Ribbed" },
      { id: "c2", rank: 2, mass_g: 45.2, safety_factor: 39.8, target_safety_factor: 2, safe: true, rejected: false, family: "Ribbed" },
      { id: "c3", rank: 3, mass_g: 69.7, safety_factor: 49.4, target_safety_factor: 2, safe: true, rejected: false, family: "Ribbed" },
    ];
    expect(recommend(cs)).toEqual({ pick: "c1", text: "Every candidate clears your target safety factor of 2, so they are ranked by weight: #1 is the lightest (42.9 g). Pick #1." });
    expect(nearCopyOf(cs[1], cs.slice(0, 1))).toBe("Like #1, 2.3 g heavier, same safety factor");
    expect(nearCopyOf(cs[2], cs.slice(0, 2))).toBeNull();
    expect(recommend(cs.map((c) => ({ ...c, safe: false, safety_factor: 1.6 }))).pick).toBeNull();
    expect(recommend([cs[0], { ...cs[2], safe: false, safety_factor: 1.5 }]).text).toBe("#1 is the lightest that clears your target safety factor of 2 (42.9 g at 39.8); those under it come after. Pick #1.");
    // The ranking also weighs print checks: when a lighter candidate is ranked lower, say so instead of calling #1 the lightest.
    const shape = [
      { id: "s1", rank: 1, mass_g: 121.7, safety_factor: 23.4, target_safety_factor: 2, safe: true, rejected: false, flags: [] },
      { id: "s3", rank: 3, mass_g: 119.6, safety_factor: 34.2, target_safety_factor: 2, safe: true, rejected: false, flags: ["second difference 0.50 of the bound"] },
    ];
    expect(recommend(shape).text).toBe("Every candidate clears your target safety factor of 2. #1 ranks first at 122 g; #3 is lighter (120 g) but it is flagged: second difference 0.50 of the bound. Pick #1, or #3 if that is acceptable.");
  });
});

describe("a verdict that knows its mesh", () => {
  const trust = (level: "good" | "check" | "poor", cautious: number) => ({ level, summary: "", reasons: [{ code: "x", level, text: "t", fix: "Use an element size of 1 mm or less." }], refine_to_mm: 1, cautious_safety_factor: cautious });
  it("does not pass a part on a mesh that cannot show it, and still fails one that fails", () => {
    expect(feaWords({ sf: 16.8, target: 2, trust: trust("poor", 12) }).verdict).toBe("unproven");
    expect(feaWords({ sf: 1.5, target: 2, trust: trust("poor", 1.2) }).verdict).toBe("not_safe");
    expect(feaAdvice({ sf: 16.8, target: 2, trust: trust("poor", 12) }).action).toBe("refine");
  });
  it("decides on the cautious number and shows both", () => {
    const w = feaWords({ sf: 2.1, target: 2, trust: trust("check", 1.8) });
    expect(w.verdict).toBe("not_safe");
    expect(w.headline).toContain("about 1.8");
    expect(w.headline).toContain("computed 2.1");
  });
});
