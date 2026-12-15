import { beforeAll, describe, expect, it } from "vitest";
import { axisLikeEdge, edgeDetail, faceDetail, regionDetail, regionPoint, segPoints, sketchEntityWhere } from "./refDetail";
import { fillsHole, orderRegionRefs, outerProfiles, regionUse, soleProfile } from "./regionPicks";
import type { Region, Sketch } from "./sketch/sketchModel";
import { loadSolver, regions } from "./sketch/tools/testSolver";

beforeAll(loadSolver);

const circles = (cs: [number, number, number][]): Sketch => ({
  points: cs.map(([x, y], i) => ({ id: `p${i}`, x, y })),
  entities: cs.map(([, , r], i) => ({ type: "circle" as const, id: `c${i}`, center: `p${i}`, r })),
  constraints: [],
});
const rect = (x0: number, y0: number, x1: number, y1: number, pre: string): Pick<Sketch, "points" | "entities"> => {
  const P = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y], i) => ({ id: `${pre}p${i}`, x, y }));
  return { points: P, entities: P.map((p, i) => ({ type: "line" as const, id: `${pre}l${i}`, p1: p.id, p2: P[(i + 1) % 4].id })) };
};
const regs = (s: Sketch) => regions(s, []) as Region[];

describe("a ring sketch (book survey 3d-b-07)", () => {
  const ring = circles([[0, 105, 35], [0, 105, 30]]);
  it("the profile is the ring, never the disk inside it", () => {
    const r = regs(ring);
    expect(r).toHaveLength(2);
    expect(soleProfile(r)?.holes).toHaveLength(1);
    expect(outerProfiles(r).map((x) => x.holes.length)).toEqual([1]);
  });
  it("its list rows say which is which: the ring by a point in its wall, the bore's disk as a hole", () => {
    const r = regs(ring);
    const [disk, wall] = [...r].sort((a, b) => a.holes.length - b.holes.length);
    expect(regionDetail(disk, "mm", { fillsHole: fillsHole(r, disk) })).toBe("Ø60.00 hole · 2,827 mm² · at (0.00, 105.00)");
    expect(regionDetail(wall, "mm", { fillsHole: fillsHole(r, wall) })).toMatch(/^Ø70\.00 ring with 1 hole · 1,021 mm² · at \(0\.00, \d+\.\d\d\)$/);
    // Phase 3, 3D-23: the box middle (0, 105) is in the bore; the point given is in the wall.
    const [x, y] = regionPoint(wall)!;
    const d = Math.hypot(x, y - 105);
    expect(d).toBeGreaterThan(30);
    expect(d).toBeLessThan(35);
  });
});

describe("outerProfiles (book survey 3d-d-02)", () => {
  it("a box wall, not its larger inside", () => {
    const a = rect(0, 0, 100, 50, "a"), b = rect(5, 5, 95, 45, "b");
    const r = regs({ points: [...a.points, ...b.points], entities: [...a.entities, ...b.entities], constraints: [] });
    const out = outerProfiles(r);
    expect(out).toHaveLength(1);
    expect(Math.abs(out[0].area)).toBeCloseTo(5000 - 3600, 3);
  });
  it("every one of separate circles", () => {
    expect(outerProfiles(regs(circles([[0, 0, 5], [20, 0, 5], [40, 0, 5], [60, 0, 5]])))).toHaveLength(4);
  });
  it("a plate with two holes and a separate boss: plate and boss", () => {
    const a = rect(0, 0, 100, 50, "a");
    const c = circles([[20, 25, 5], [80, 25, 5], [200, 25, 10]]);
    const r = regs({ points: [...a.points, ...c.points], entities: [...a.entities, ...c.entities], constraints: [] });
    expect(r).toHaveLength(4);
    expect(outerProfiles(r).map((x) => x.holes.length).sort()).toEqual([0, 2]);
  });
});

describe("curve and edge details", () => {
  it("a sketch line by its ends, a circle by its centre", () => {
    const a = rect(0, 58, 88, 70, "a");
    const s: Sketch = { points: a.points, entities: a.entities, constraints: [] };
    expect(sketchEntityWhere(s, "al0", "mm")).toBe("(0.00, 58.00) → (88.00, 58.00)");
    expect(sketchEntityWhere(circles([[3, 4, 5]]), "c0", "mm")).toBe("at (3.00, 4.00)");
    expect(sketchEntityWhere(s, "nope", "mm")).toBeNull();
  });
  it("a tessellated Ø90 rim reads Ø90.00, not 89.99 (3d-d-10)", () => {
    const pts: number[] = [];
    for (let i = 0; i <= 48; i++) pts.push(-45 + 45 * Math.cos((i / 48) * 2 * Math.PI), 45 * Math.sin((i / 48) * 2 * Math.PI), 7.5);
    expect(edgeDetail(pts, "mm")).toBe("⌀90.00 mm");
    expect(axisLikeEdge(pts)).toBe(true);
  });
  it("axes: straight edges and whole circles, not open arcs", () => {
    expect(axisLikeEdge([0, 0, 0, 10, 0, 0])).toBe(true);
    const arc: number[] = [];
    for (let i = 0; i <= 8; i++) arc.push(10 * Math.cos((i / 8) * Math.PI), 10 * Math.sin((i / 8) * Math.PI), 0);
    expect(axisLikeEdge(arc)).toBe(false);
    expect(axisLikeEdge(undefined)).toBe(false);
  });
});

describe("faceDetail (book survey 3d-d-03)", () => {
  it("a round face by diameter, area and place; a flat one by area and place", () => {
    expect(faceDetail({ radius: 30, area: 1884.96, origin: [0, -5, 105] }, "mm")).toBe("⌀60.00 mm · 1,885 mm² · at (0, −5.0, 105.0)");
    expect(faceDetail({ area: 1021.02, origin: [0, 0, 105] }, "mm")).toBe("1,021 mm² · at (0, 0, 105.0)");
    expect(faceDetail(undefined, "mm")).toBeNull();
  });
});

describe("a ring cut in pieces (book phase 3, 3D-23)", () => {
  it("each piece is placed by a point inside it; a C piece's is in its wall, not in the bore", () => {
    // Ø20 ring about the origin with a Ø14 bore, cut across by a 2-high bar: two C pieces whose box middles are in the bore.
    const c = circles([[0, 0, 10], [0, 0, 7]]);
    const bar = rect(-12, -1, 12, 1, "s");
    const r = regs({ points: [...c.points, ...bar.points], entities: [...c.entities, ...bar.entities], constraints: [] });
    const inPoly = (pt: [number, number], poly: [number, number][]) => {
      let inside = false;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [xi, yi] = poly[i], [xj, yj] = poly[j];
        if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
      }
      return inside;
    };
    let walls = 0;
    for (const p of r) {
      const pt = regionPoint(p)!;
      expect(inPoly(pt, p.outer.segs.flatMap(segPoints))).toBe(true);
      expect(p.holes.some((h) => inPoly(pt, h.segs.flatMap(segPoints)))).toBe(false);
      const ys = p.outer.segs.flatMap(segPoints).map((q) => q[1]);
      if (Math.min(...ys) > 0.5 && Math.max(...ys) > 9.9 && Math.abs(p.area) > 30) {
        walls++;
        expect(Math.hypot(...pt)).toBeGreaterThan(7);
      }
    }
    expect(walls).toBe(1);
  });
});

describe("profile list order (book phase 3, 3D-18)", () => {
  const features: { id: string; name: string; suppressed?: boolean; params: Record<string, { t: string; v?: unknown }> }[] = [
    { id: "s1", name: "Sketch 1", params: {} },
    { id: "e1", name: "Extrude 1", params: { profiles: { t: "refs", v: ["region:s1:a"] } } },
    { id: "s2", name: "Sketch 2", params: {} },
    { id: "e2", name: "Extrude 2", params: { profiles: { t: "refs", v: ["region:s2:a", "region:s2:b"] } } },
    { id: "s3", name: "Sketch 3", params: {} },
    { id: "x", name: "Extrude 3", suppressed: true, params: { profiles: { t: "refs", v: ["region:s3:a"] } } },
  ];
  const sketches = [
    { id: "s1", refs: ["region:s1:a", "region:s1:b"] },
    { id: "s2", refs: ["region:s2:a", "region:s2:b"] },
    { id: "s3", refs: ["region:s3:a", "region:s3:b"] },
  ];
  it("knows which feature used each region, not counting the one being edited or a suppressed one", () => {
    const used = regionUse(features, null);
    expect(used.get("region:s1:a")).toEqual(["Extrude 1"]);
    expect(used.has("region:s3:a")).toBe(false);
    expect(regionUse(features, "e1").has("region:s1:a")).toBe(false);
  });
  it("the sketch in play first, then newest first; all-used sketches last; used rows after unused ones", () => {
    const used = regionUse(features, null);
    expect(orderRegionRefs(sketches, null, used)).toEqual(["region:s3:a", "region:s3:b", "region:s1:b", "region:s1:a", "region:s2:a", "region:s2:b"]);
    expect(orderRegionRefs(sketches, "s2", used).slice(0, 2)).toEqual(["region:s2:a", "region:s2:b"]);
  });
});
