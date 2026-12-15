import { describe, expect, it } from "vitest";
import { VIEWS } from "./navigation";
import { aimOfAxes, CARDINAL_POLES, gyroAim, gyroRect, inGyro, nearestOrientation, ORIENTATION_NODES, type AxisTriple } from "./orientationGyro";

describe("gyroAim", () => {
  it("looks at the front pole from the front", () => {
    const a = gyroAim([0, -0.6, 0]);
    expect(a).not.toBeNull();
    expect(a!.theta).toBeCloseTo(VIEWS.front[0]);
    expect(a!.phi).toBeCloseTo(VIEWS.front[1]);
    expect(a!.axes).toEqual([0, -1, 0]);
  });

  it("keeps +X to the right when looking down on the top pole", () => {
    const a = gyroAim([0.08, -0.04, 0.6]);
    expect(a!.theta).toBeCloseTo(VIEWS.top[0]);
    expect(a!.phi).toBeCloseTo(VIEWS.top[1]);
    expect(a!.axes).toEqual([0, 0, 1]);
  });

  it("maps the front-right-top octant onto the isometric view", () => {
    const a = gyroAim([0.5, -0.5, 0.5]);
    expect(a!.theta).toBeCloseTo(VIEWS.iso[0]);
    expect(a!.phi).toBeCloseTo(VIEWS.iso[1]);
    expect(a!.axes).toEqual([1, -1, 1]);
  });

  it("ignores a point too close to the origin to name a direction", () => {
    expect(gyroAim([0.05, -0.05, 0.05])).toBeNull();
  });
});

describe("gyroRect", () => {
  it("sits in the top-right with the margin, and moves in for insets", () => {
    expect(gyroRect(800, 600)).toEqual({ x: 644, y: 12, w: 144, h: 144 });
    expect(gyroRect(800, 600, { top: 20, right: 40, bottom: 0, left: 0 })).toEqual({ x: 604, y: 32, w: 144, h: 144 });
  });
});

describe("26 spherical orientation nodes", () => {
  it("exposes 6 cardinal poles, 12 meridian midpoints, and 8 isometric octants", () => {
    expect(ORIENTATION_NODES).toHaveLength(26);
    expect(CARDINAL_POLES).toHaveLength(6);
    const byDegree = [0, 0, 0, 0];
    const views = new Set<string>();
    for (const a of ORIENTATION_NODES) {
      byDegree[a.filter((v) => v !== 0).length]++;
      const len = Math.hypot(...a);
      const aim = gyroAim([(a[0] / len) * 0.55, (a[1] / len) * 0.55, (a[2] / len) * 0.55])!;
      expect(aim.axes).toEqual(a);
      const d = [Math.sin(aim.phi) * Math.cos(aim.theta), Math.sin(aim.phi) * Math.sin(aim.theta), Math.cos(aim.phi)];
      expect((d[0] * a[0] + d[1] * a[1] + d[2] * a[2]) / len).toBeGreaterThan(0.999);
      views.add(`${aim.theta.toFixed(3)},${aim.phi.toFixed(3)}`);
    }
    expect(byDegree.slice(1)).toEqual([6, 12, 8]);
    expect(views.size).toBe(26);
  });

  it("snaps a camera direction to its nearest orientation node", () => {
    for (const a of ORIENTATION_NODES as readonly AxisTriple[]) {
      const aim = aimOfAxes(a)!;
      const near = nearestOrientation(aim.theta, aim.phi);
      expect(near.axes).toEqual(a);
      expect(near.off).toBeLessThan(1e-3);
    }
    expect(nearestOrientation(-Math.PI / 2 + 0.1, Math.PI / 2).axes).toEqual([0, -1, 0]);
    expect(nearestOrientation(-Math.PI / 4, Math.PI / 2).axes).toEqual([1, -1, 0]);
  });
});

describe("inGyro", () => {
  const canvas = (shown: boolean) =>
    ({
      closest: () => ({ querySelector: () => (shown ? {} : null) }),
      getBoundingClientRect: () => ({ left: 0, top: 52, width: 390, height: 600 }),
    }) as unknown as Element;
  const r = gyroRect(390, 600);

  it("takes presses inside the gyro square when shown", () => {
    expect(inGyro(canvas(true), r.x + 10, 52 + r.y + 10)).toBe(true);
    expect(inGyro(canvas(true), 20, 400)).toBe(false);
  });

  it("leaves that corner to the model when the gyro is hidden", () => {
    expect(inGyro(canvas(false), r.x + 10, 52 + r.y + 10)).toBe(false);
  });
});
