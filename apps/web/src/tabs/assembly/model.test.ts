import { describe, expect, it } from "vitest";
import {
  boxesOverlap, boxOf, connectorOnEdge, connectorOnFace, copyName, displayName, dofBadge, freedomText, guessMateKind, IDENT, insertPlacement, lerpPose, mateKindInfo,
  pickLabel, type M16,
} from "./model";

const near = (a: readonly number[], b: readonly number[], eps = 1e-6) => a.every((v, i) => Math.abs(v - b[i]) <= eps);

describe("names", () => {
  it("numbers copies in brackets and reads the old '<2>' names the same way", () => {
    expect(copyName("Part 1", [])).toBe("Part 1");
    expect(copyName("Part 1", ["Part 1"])).toBe("Part 1 (2)");
    expect(copyName("Part 1", ["Part 1", "Part 1 <2>"])).toBe("Part 1 (3)");
    expect(displayName("Part 1 <2>")).toBe("Part 1 (2)");
  });
});

describe("insertPlacement", () => {
  it("puts a new copy beside everything there, with boxes that never overlap", () => {
    const pts = new Float32Array([0, 0, 0, 50, 30, 10]);
    const own = boxOf(pts, IDENT)!;
    const t = insertPlacement(own, own);
    const placed = boxOf(pts, t)!;
    expect(boxesOverlap(placed, own)).toBe(false);
    expect(placed.min[0]).toBeGreaterThan(own.max[0]);
    expect(placed.min[1]).toBeCloseTo(own.min[1]);
  });
  it("keeps every further copy clear of all the copies before it", () => {
    const pts = new Float32Array([-20, -5, 0, 30, 25, 40]);
    const own = boxOf(pts, IDENT)!;
    const boxes = [own];
    for (let k = 0; k < 5; k++) {
      const all = boxes.reduce<ReturnType<typeof boxOf>>((acc, b) => boxOf(new Float32Array([...b.min, ...b.max]), IDENT, acc), null);
      const next = boxOf(pts, insertPlacement(own, all))!;
      for (const b of boxes) expect(boxesOverlap(next, b)).toBe(false);
      boxes.push(next);
    }
  });
  it("leaves the first part where its Component put it", () => {
    const own = boxOf(new Float32Array([0, 0, 0, 1, 1, 1]), IDENT);
    expect(insertPlacement(own, null)).toEqual(IDENT);
  });
});

describe("lerpPose", () => {
  it("moves straight and turns about one axis", () => {
    // A quarter turn about Z and a move of 10 along X.
    const b: M16 = [0, -1, 0, 10, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const half = lerpPose(IDENT, b, 0.5);
    const c = Math.SQRT1_2;
    expect(near(half, [c, -c, 0, 5, c, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 1e-6)).toBe(true);
    expect(lerpPose(IDENT, b, 0)).toBe(IDENT);
    expect(lerpPose(IDENT, b, 1)).toBe(b);
  });
});

describe("mate words", () => {
  it("says what the mate leaves free", () => {
    expect(freedomText(mateKindInfo("revolute").free)).toBe("1 rotation left");
    expect(freedomText(mateKindInfo("cylindrical").free)).toBe("1 slide and 1 rotation left");
    expect(freedomText(mateKindInfo("fastened").free)).toBe("Nothing moves");
  });
  it("badges an instance with words, never a bare number", () => {
    expect(dofBadge({ fixed: true }, 6).text).toBe("Fixed");
    expect(dofBadge({ fixed: false }, 1)).toMatchObject({ text: "1 DOF", tone: "neutral" });
    expect(dofBadge({ fixed: false }, 0)).toMatchObject({ text: "Fully defined", tone: "success" });
  });
  it("labels picks the way the dialog's chips read", () => {
    expect(pickLabel("plane", "Part 1")).toBe("Face of Part 1");
    expect(pickLabel("cylinder", "Part 2")).toBe("Cylindrical face of Part 2");
    expect(pickLabel("circle", "Part 2")).toBe("Circular edge of Part 2");
  });
});

describe("guessMateKind", () => {
  it("turns round picks and leaves flat faces to the user", () => {
    expect(guessMateKind({ type: "cylinder" }, { type: "cylinder" })).toMatchObject({ kind: "revolute", strong: true });
    expect(guessMateKind({ type: "sphere" }, null)).toMatchObject({ kind: "ball", strong: true });
    expect(guessMateKind({ type: "plane" }, { type: "plane" })).toMatchObject({ kind: "fastened", strong: false });
    expect(guessMateKind(null, null)).toBeNull();
  });
});

describe("connectors", () => {
  it("sits on a round face's axis, level with the face", () => {
    const c = connectorOnFace({ ref: "f", start: 0, count: 0, type: "cylinder", origin: [5, 0, 7], normal: [1, 0, 0], axis: { origin: [0, 0, 0], dir: [0, 0, 2] } });
    expect(near(c.origin, [0, 0, 7])).toBe(true);
    expect(near(c.z, [0, 0, 1])).toBe(true);
  });
  it("finds a circle's centre and axis from its points", () => {
    const pts: number[] = [];
    for (let i = 0; i <= 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      pts.push(10 + 4 * Math.cos(a), -3 + 4 * Math.sin(a), 2);
    }
    const c = connectorOnEdge(pts)!;
    expect(c.circular).toBe(true);
    expect(near(c.origin, [10, -3, 2], 1e-6)).toBe(true);
    expect(Math.abs(c.z[2])).toBeCloseTo(1);
  });
  it("puts a straight edge's connector in its middle, pointing along it", () => {
    const c = connectorOnEdge([0, 0, 0, 5, 0, 0, 10, 0, 0])!;
    expect(c.circular).toBe(false);
    expect(near(c.origin, [5, 0, 0])).toBe(true);
    expect(near(c.z, [1, 0, 0])).toBe(true);
  });
});
