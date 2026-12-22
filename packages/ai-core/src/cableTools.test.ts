import { describe, expect, it } from "vitest";
import { planCableRoute } from "./cableTools";

describe("CAD wire, cable & hose routing (cableTools)", () => {
  it("plans a smooth 3D spline with catenary sag, exact BOM cut length, and bend-radius verification", () => {
    const straight = planCableRoute(
      [[0, 0, 100], [200, 0, 100]],
      { diameter_mm: 6, routing: "spline", sag_mm: 0 },
    );
    expect(straight.cutLengthMm).toBeCloseTo(200, 1);
    expect(straight.bendOk).toBe(true);

    const sagging = planCableRoute(
      [[0, 0, 100], [200, 0, 100]],
      { diameter_mm: 6, routing: "spline", sag_mm: 25 },
    );
    expect(sagging.points).toHaveLength(3);
    expect(sagging.points[1]).toEqual({ id: "p2", x: 100, y: 0, z: 75 });
    expect(sagging.cutLengthMm).toBeGreaterThan(204);
    expect(sagging.actualMinBendRadiusMm).toBeGreaterThan(30);
    expect(sagging.bendOk).toBe(true);
  });

  it("flags an IPC minimum bend-radius warning when a cable has an overly sharp hairpin bend", () => {
    const tight = planCableRoute(
      [[0, 0, 0], [10, 0, 0], [12, 6, 0], [0, 6, 0]],
      { diameter_mm: 10, routing: "spline" },
    );
    expect(tight.recommendedMinBendRadiusMm).toBe(50);
    expect(tight.bendOk).toBe(false);
    expect(tight.warning).toContain("Minimum bend radius");
  });

  it("supports orthogonal harness routing with tangent bend_radius fillets", () => {
    const ortho = planCableRoute(
      [[0, 0, 0], [100, 0, 0], [100, 100, 0], [100, 100, 80]],
      { diameter_mm: 8, routing: "orthogonal", bend_radius_mm: 40 },
    );
    expect(ortho.entityType).toBe("polyline");
    expect(ortho.bendRadiusMm).toBe(40);
    expect(ortho.cutLengthMm).toBeCloseTo(280, 1);
    expect(ortho.bendOk).toBe(true);
  });
});
