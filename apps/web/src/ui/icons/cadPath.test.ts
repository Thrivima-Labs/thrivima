import { describe, expect, it } from "vitest";
import { arc, arcArrow, arrowHead, circle, doubleArrow, ellipse, fitDashes, isoBox, measurePath, onCircle, parsePath, poly, rect } from "./cadPath";

const near = (a: number, b: number, rel = 1e-3) => expect(Math.abs(a - b)).toBeLessThanOrEqual(Math.abs(b) * rel + 1e-9);

describe("parsePath", () => {
  it("reads packed arc flags and implicit linetos", () => {
    expect(parsePath("a2 2 0 011 1")).toEqual([{ cmd: "a", args: [2, 2, 0, 0, 1, 1, 1] }]);
    expect(parsePath("M1 2 3 4m1 1 2 2")).toEqual([
      { cmd: "M", args: [1, 2] },
      { cmd: "L", args: [3, 4] },
      { cmd: "m", args: [1, 1] },
      { cmd: "l", args: [2, 2] },
    ]);
    expect(parsePath("M.5-1.5e1z")).toEqual([{ cmd: "M", args: [0.5, -15] }, { cmd: "z", args: [] }]);
  });

  it("rejects malformed data", () => {
    expect(() => parsePath("12 3")).toThrow();
    expect(() => parsePath("M1 2 a2 2 0 2 1 3 3")).toThrow();
    expect(() => parsePath("M1 2 X3")).toThrow();
  });
});

describe("measurePath", () => {
  it("measures straight segments, absolute and relative, and closepath", () => {
    expect(measurePath("M2 2H12V7").length).toBe(15);
    expect(measurePath("m2 2 3 4").length).toBe(5);
    const square = measurePath("M2 2h10v10H2z");
    expect(square).toMatchObject({ length: 40, closed: true, subpaths: 1, box: [2, 2, 12, 12] });
  });

  it("measures circles, ellipses and rounded rectangles from the shape builders", () => {
    near(measurePath(circle(12, 12, 5)).length, 2 * Math.PI * 5);
    const [a, b] = [6, 2.5];
    const h = (a - b) ** 2 / (a + b) ** 2;
    near(measurePath(ellipse(12, 12, a, b)).length, Math.PI * (a + b) * (1 + (3 * h) / (10 + Math.sqrt(4 - 3 * h))));
    near(measurePath(rect(3, 4, 18, 16)).length, 2 * (18 + 16) - 8 * 2 + 2 * Math.PI * 2);
    for (const d of [circle(1, 1, 1), ellipse(0, 0, 3, 1), rect(0, 0, 4, 4), rect(0, 0, 4, 4, 0)]) {
      expect(measurePath(d)).toMatchObject({ closed: true, subpaths: 1 });
    }
  });

  it("measures curves and reports their extent", () => {
    // A straight cubic and quadratic are as long as their chord.
    near(measurePath("M0 0C1 1 2 2 3 3").length, Math.hypot(3, 3));
    near(measurePath("M0 0Q2 0 4 0").length, 4);
    // A half circle as an arc bulges to y = -5.
    const half = measurePath("M7 10a5 5 0 0 1 10 0");
    near(half.length, Math.PI * 5);
    near(half.box[1], 5, 1e-2);
    // S reflects the previous control point: two mirrored quarter waves.
    const wave = measurePath("M3 9c2.5-2.5 5.5-2.5 9 0s6.5 2.5 9 0");
    expect(wave.box[1]).toBeLessThan(9);
    expect(wave.box[3]).toBeGreaterThan(9);
  });

  it("counts subpaths", () => {
    expect(measurePath("M1 1h2M5 5h2").subpaths).toBe(2);
  });
});

describe("fitDashes", () => {
  const stroke = 2.625; // 1.75 px at 16 px
  it("starts and ends an open path on a dash, with gaps at least as long as nominal", () => {
    for (const length of [8, 10, 20, 33.3]) {
      const fit = fitDashes(length, false, stroke);
      expect(fit).not.toBeNull();
      const [dash, gap] = fit!;
      const n = (length - dash) / (dash + gap);
      near(n, Math.round(n));
      expect(gap).toBeGreaterThanOrEqual(1.9 * stroke - 0.4 * stroke - 1e-6);
    }
  });

  it("wraps a closed path seamlessly", () => {
    const length = 2 * Math.PI * 6;
    const [dash, gap] = fitDashes(length, true, stroke)!;
    const n = length / (dash + gap);
    near(n, Math.round(n));
  });

  it("leaves paths too short to dash solid", () => {
    expect(fitDashes(3, false, stroke)).toBeNull();
    expect(fitDashes(5, true, stroke)).toBeNull();
    expect(fitDashes(0, false, stroke)).toBeNull();
  });
});

describe("drawing helpers", () => {
  it("isoBox projects x and y at 2:1 and z straight up", () => {
    const b = isoBox(12, 3, 9, 9, 9);
    expect(b.points).toEqual({ T: [12, 3], RT: [21, 7.5], FT: [12, 12], LT: [3, 7.5], RB: [21, 16.5], FB: [12, 21], LB: [3, 16.5] });
    expect(measurePath(b.outline)).toMatchObject({ closed: true, subpaths: 1, box: [3, 3, 21, 21] });
  });

  it("arrowHead puts its wings at 45 degrees behind the tip", () => {
    expect(arrowHead(12, 2, 0, -1, 3)).toBe(poly([[15, 5], [12, 2], [9, 5]]));
  });
});

describe("arcs and double arrows", () => {
  it("places points on a circle clockwise from east, as the screen does", () => {
    const [x, y] = onCircle(12, 12, 5, 90);
    near(x, 12);
    near(y, 17);
  });

  it("draws an arc of the right length and direction", () => {
    near(measurePath(arc(12, 12, 6, 0, 90)).length, (Math.PI * 6) / 2);
    near(measurePath(arc(12, 12, 6, 0, 270)).length, (3 * Math.PI * 6) / 2);
    // Counter-clockwise: the same quarter, the other way round.
    near(measurePath(arc(12, 12, 6, 90, 0)).length, (Math.PI * 6) / 2);
    expect(arc(12, 12, 6, 0, 90)).toBe("M18 12A6 6 0 0 1 12 18");
  });

  it("puts heads on rotation arrows and on both ends of a double arrow", () => {
    expect(measurePath(arcArrow(12, 12, 6, 0, 90)).subpaths).toBe(2);
    expect(measurePath(arcArrow(12, 12, 6, 0, 90, 2.5, 2)).subpaths).toBe(3);
    const d = doubleArrow(4, 12, 20, 12, 3);
    expect(measurePath(d).subpaths).toBe(3);
    expect(measurePath(d).box).toEqual([4, 9, 20, 15]);
  });
});
