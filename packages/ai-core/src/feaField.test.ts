import { describe, expect, it } from "vitest";
import { barycentric, colorize, decodeF32, defaultDeformScale, deformedPositions, formatFieldValue, legendOf, probe, rainbow, sweep } from "./feaField";

function b64(v: number[]): string {
  return Buffer.from(new Uint8Array(new Float32Array(v).buffer)).toString("base64");
}

describe("FEA field: legend", () => {
  it("min and max are the field's own extremes", () => {
    const values = new Float32Array(1000);
    let seed = 7;
    for (let i = 0; i < values.length; i++) {
      seed = (seed * 16807) % 2147483647;
      values[i] = (seed / 2147483647) * 37.2 - 4.1;
    }
    const l = legendOf("von_mises", values);
    let mn = Infinity, mx = -Infinity;
    for (const v of values) {
      mn = Math.min(mn, v);
      mx = Math.max(mx, v);
    }
    expect(Math.abs(l.min - mn)).toBeLessThanOrEqual(1e-9);
    expect(Math.abs(l.max - mx)).toBeLessThanOrEqual(1e-9);
    expect(l.ticks[0]).toBe(l.min);
    expect(l.ticks[4]).toBe(l.max);
    expect(l.units).toBe("MPa");
  });

  it("refuses a non-finite value instead of colouring it", () => {
    expect(() => legendOf("displacement", [0, 1, Number.NaN])).toThrow(/non-finite/);
  });

  it("colours min blue and max red; safety factor is reversed (low = red)", () => {
    const l = legendOf("von_mises", [2, 10]);
    const c = colorize([2, 10], l);
    expect([...c.slice(0, 3)].map((x) => +x.toFixed(2))).toEqual(rainbow(0).map((x) => +x.toFixed(2)));
    expect([...c.slice(3, 6)].map((x) => +x.toFixed(2))).toEqual(rainbow(1).map((x) => +x.toFixed(2)));
    const s = legendOf("safety_factor", [1.2, 8]);
    const cs = colorize([1.2, 8], s);
    expect(cs[0]).toBeCloseTo(rainbow(1)[0], 5);
  });
});

describe("FEA field: probe", () => {
  it("a probe at a known node returns that node's value; between nodes it interpolates", () => {
    const values = new Float32Array([3.5, 7.25, -1]);
    const idx = [0, 1, 2];
    expect(probe(values, idx, 0, [1, 0, 0])).toBe(3.5);
    expect(probe(values, idx, 0, [0, 1, 0])).toBe(7.25);
    expect(probe(values, idx, 0, [1 / 3, 1 / 3, 1 / 3])).toBeCloseTo((3.5 + 7.25 - 1) / 3, 12);
    const a = [0, 0, 0], b = [4, 0, 0], c = [0, 2, 0];
    const w = barycentric(b, a, b, c);
    expect(probe(values, idx, 0, w)).toBeCloseTo(7.25, 9);
  });
});

describe("FEA field: animation", () => {
  const base = new Float32Array([0, 0, 0, 10, 0, 0, 0, 5, 3]);
  const disp = new Float32Array([0, 0, 0, 0.01, -0.02, 0.005, 0.001, 0, -0.003]);

  it("t = 0 is the undeformed part and t = 1 the fully deformed one", () => {
    const s = 250;
    const at0 = deformedPositions(base, disp, s, 0);
    const at1 = deformedPositions(base, disp, s, 1);
    for (let i = 0; i < base.length; i++) {
      expect(Math.abs(at0[i] - base[i])).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(at1[i] - (base[i] + s * disp[i]))).toBeLessThanOrEqual(1e-6);
    }
  });

  it("the scale slider is honoured (twice the scale, twice the movement)", () => {
    const a = deformedPositions(base, disp, 100, 1);
    const b = deformedPositions(base, disp, 200, 1);
    for (let i = 0; i < base.length; i++) expect(b[i] - base[i]).toBeCloseTo(2 * (a[i] - base[i]), 5);
  });

  it("default scale shows the largest movement as 10 % of the bounding-box diagonal", () => {
    expect(defaultDeformScale(120, 0.6) * 0.6).toBeCloseTo(12, 9);
    expect(defaultDeformScale(120, 0)).toBe(1);
  });

  it("the sweep goes 0 → 1 → 0 over a cycle", () => {
    expect(sweep(0)).toBe(0);
    expect(sweep(0.25)).toBe(0.5);
    expect(sweep(0.5)).toBe(1);
    expect(sweep(0.75)).toBe(0.5);
    expect(sweep(1)).toBe(0);
  });

  it("reuses the output buffer (no allocation per frame)", () => {
    const out = new Float32Array(base.length);
    expect(deformedPositions(base, disp, 10, 0.5, out)).toBe(out);
  });
});

describe("FEA field: transport and text", () => {
  it("decodes base64 f32 exactly", () => {
    const v = [1.5, -2.25, 3.0e-7, 12345.5];
    expect([...decodeF32(b64(v))]).toEqual([...new Float32Array(v)]);
  });

  it("formats values with units, and the capped safety factor as ≥ 10", () => {
    expect(formatFieldValue(12.3456, "MPa")).toBe("12.3 MPa");
    expect(formatFieldValue(0.0123456, "mm")).toBe("0.0123 mm");
    expect(formatFieldValue(10, "", "safety_factor")).toBe("≥ 10");
    expect(formatFieldValue(4.5, "", "safety_factor")).toBe("4.5");
    // Designer-facing: no scientific notation at either end.
    expect(formatFieldValue(2.32e-4, "MPa")).toBe("0.000232 MPa");
    expect(formatFieldValue(123456, "MPa")).toBe("123,456 MPa");
    expect(formatFieldValue(-0.048, "")).toBe("-0.048");
  });
});
