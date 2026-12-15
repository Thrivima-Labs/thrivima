import { describe, expect, it } from "vitest";
import { arcPoints, bboxOf, polygonsConflict, type P2 } from "./geom";
import { nest, placementShift, type NestPartIn } from "./nest";

const rect = (id: string, w: number, h: number, quantity = 1, extra: Partial<NestPartIn> = {}): NestPartIn => ({
  id, name: id, outline: [[0, 0], [w, 0], [w, h], [0, h]], area: w * h, quantity, ...extra,
});
const circle = (id: string, d: number, quantity = 1): NestPartIn => {
  const outline = arcPoints([d / 2, d / 2], d / 2, 0, 360, 0.05).slice(0, -1);
  return { id, name: id, outline, area: Math.PI * (d / 2) ** 2, quantity };
};

/** Every pair of placed parts, on the sheet, clear by at least the gap (the property that matters to a laser). */
function assertClear(parts: NestPartIn[], r: ReturnType<typeof nest>, gap: number) {
  const by = new Map(parts.map((p) => [p.id, p]));
  for (const s of r.sheets) {
    const polys = s.placements.map((pl) => {
      const o = by.get(pl.id)!.outline;
      const [dx, dy] = placementShift(o, pl);
      const t = (pl.rotation * Math.PI) / 180;
      return o.map(([x, y]): P2 => [x * Math.cos(t) - y * Math.sin(t) + dx, x * Math.sin(t) + y * Math.cos(t) + dy]);
    });
    polys.forEach((a, i) => {
      const b = bboxOf(a);
      expect(b.min[0]).toBeGreaterThan(-1e-6);
      expect(b.max[0]).toBeLessThan(s.width + 1e-6);
      expect(b.max[1]).toBeLessThan(s.height + 1e-6);
      for (let j = i + 1; j < polys.length; j++) expect(polygonsConflict(a, polys[j], gap), `${s.placements[i].id}#${i} vs ${s.placements[j].id}#${j}`).toBe(false);
    });
  }
}

describe("nesting", () => {
  it("four 500 mm squares fill a 1 m sheet; a fifth needs a second", () => {
    const o = { width: 1000, height: 1000 };
    const a = nest([rect("sq", 500, 500, 4)], o);
    expect(a.sheets).toHaveLength(1);
    expect(a.sheets[0].utilisation).toBeCloseTo(1, 6);
    const b = nest([rect("sq", 500, 500, 5)], o);
    expect(b.sheets.map((s) => s.placements.length)).toEqual([4, 1]);
    expect(b.sheets[1].utilisation).toBeCloseTo(0.25, 6);
  });

  it("rotates a part to fit, and says so when rotation is not allowed", () => {
    const tall = rect("tall", 400, 1000);
    const r = nest([tall], { width: 1000, height: 400 });
    expect(r.sheets).toHaveLength(1);
    expect(r.sheets[0].placements[0].rotation % 180).toBe(90);
    const locked = nest([tall], { width: 1000, height: 400, rotations: [0] });
    expect(locked.sheets).toHaveLength(0);
    expect(locked.unplaced).toHaveLength(1);
    expect(locked.unplaced[0].reason).toMatch(/does not fit/);
  });

  it("packs rectangles and circles: two long bars fill sheet 1, five 200 mm discs make sheet 2", () => {
    const parts = [rect("bar-a", 1000, 600), rect("bar-b", 1000, 400), circle("disc", 200, 5)];
    const r = nest(parts, { width: 1000, height: 1000 });
    expect(r.sheets).toHaveLength(2);
    expect(r.unplaced).toEqual([]);
    expect(r.sheets[0].placements.map((p) => p.id).sort()).toEqual(["bar-a", "bar-b"]);
    expect(r.sheets[0].utilisation).toBeCloseTo(1, 6);
    expect(r.sheets[1].placements.filter((p) => p.id === "disc")).toHaveLength(5);
    assertClear(parts, r, 0);
  });

  it("keeps the spacing between parts: nine 100 mm discs make a 3 × 3 grid, eighteen need two sheets", () => {
    // 3 × 100 + 2 × 1 = 302 mm fits the 310 mm inside a 5 mm border; a fourth row of discs would need 363 mm even tucked in.
    const nine = [circle("d", 100, 9)];
    const r = nest(nine, { width: 320, height: 320, margin: 5, spacing: 1 });
    expect(r.sheets).toHaveLength(1);
    assertClear(nine, r, 1);
    const eighteen = [circle("d", 100, 18)];
    const m = nest(eighteen, { width: 320, height: 320, margin: 5, spacing: 1 });
    expect(m.sheets).toHaveLength(2);
    expect(m.sheets[0].placements.length).toBeGreaterThanOrEqual(9);
    assertClear(eighteen, m, 1);
  });

  it("is deterministic and reports an oversize part instead of dropping it", () => {
    const parts = [rect("a", 120, 80, 7), rect("big", 3000, 100)];
    const o = { width: 1000, height: 500, margin: 5, spacing: 2 };
    const r1 = nest(parts, o), r2 = nest(parts, o);
    expect(JSON.stringify(r1)).toBe(JSON.stringify(r2));
    expect(r1.unplaced.map((u) => u.id)).toEqual(["big"]);
    expect(r1.sheets.flatMap((s) => s.placements).filter((p) => p.id === "a")).toHaveLength(7);
    assertClear(parts, r1, 2);
  });

  it("respects a sheet limit", () => {
    const r = nest([rect("sq", 600, 600, 3)], { width: 1000, height: 1000, maxSheets: 2 });
    expect(r.sheets).toHaveLength(2);
    expect(r.unplaced).toHaveLength(1);
    expect(r.unplaced[0].reason).toMatch(/no room within 2 sheets/);
  });

  it("an L part lets a small one into its notch", () => {
    const L: P2[] = [[0, 0], [200, 0], [200, 50], [50, 50], [50, 200], [0, 200]];
    const parts: NestPartIn[] = [{ id: "L", name: "L", outline: L, area: 200 * 50 + 150 * 50, quantity: 1, rotations: [0] }, rect("small", 100, 100, 1, { rotations: [0] })];
    // Bounding boxes alone would need 200 + 100 mm of width; the notch is 150 × 150.
    const r = nest(parts, { width: 210, height: 210, spacing: 2 });
    expect(r.sheets).toHaveLength(1);
    assertClear(parts, r, 2);
  });
});

describe("nesting: harder sets", () => {
  it("two 60 × 108.5 brackets share a 150 × 125 sheet (the lowest-first rotation alone would give each a sheet)", () => {
    // Lying down (108.5 × 60) the first ends lowest, but then the second fits neither beside nor above it; side by side they fit.
    const parts = [rect("bracket", 60, 108.5, 2)];
    const r = nest(parts, { width: 150, height: 125, margin: 5, spacing: 3 });
    expect(r.sheets).toHaveLength(1);
    expect(r.sheets[0].placements).toHaveLength(2);
    assertClear(parts, r, 3);
  });

  it("packs a robot's worth of plates quickly and without overlap", () => {
    const parts = [rect("base", 300, 200, 2), rect("side", 220, 140, 6), rect("gusset", 60, 40, 24), rect("strap", 250, 30, 8), circle("wheel-disc", 90, 8), rect("cover", 144.7, 117.9, 3)];
    const t0 = performance.now();
    const r = nest(parts, { width: 1220, height: 2440, margin: 5, spacing: 3 });
    const ms = performance.now() - t0;
    expect(r.unplaced).toEqual([]);
    expect(r.sheets.reduce((n, s) => n + s.placements.length, 0)).toBe(2 + 6 + 24 + 8 + 8 + 3);
    // Half a square metre of parts on a three square metre sheet: one sheet.
    expect(r.sheets).toHaveLength(1);
    expect(ms).toBeLessThan(5000);
    assertClear(parts, r, 3);
  });
});

describe("part-in-part", () => {
  const sq = (x: number, y: number, w: number, h: number): [number, number][] => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  // A 300 × 300 frame with a 200 × 200 window, and four 80 × 80 squares, on a sheet only the frame fits.
  const parts = [
    { id: "frame", name: "Frame", outline: sq(0, 0, 300, 300), holes: [sq(50, 50, 200, 200)], area: 300 * 300 - 200 * 200, quantity: 1 },
    { id: "pad", name: "Pad", outline: sq(0, 0, 80, 80), area: 6400, quantity: 4 },
  ];
  it("nests small parts inside a larger part's cut-out", () => {
    const r = nest(parts, { width: 320, height: 320, margin: 5, spacing: 4 });
    expect(r.sheets).toHaveLength(1);
    expect(r.unplaced).toEqual([]);
    const pads = r.sheets[0].placements.filter((p) => p.id === "pad");
    // Every pad sits in the window (frame at the sheet's corner: window from 55 to 255).
    const frame = r.sheets[0].placements.find((p) => p.id === "frame")!;
    for (const p of pads) {
      expect(p.x).toBeGreaterThanOrEqual(frame.x + 50 + 4 - 1e-6);
      expect(p.x + p.w).toBeLessThanOrEqual(frame.x + 250 - 4 + 1e-6);
      expect(p.y).toBeGreaterThanOrEqual(frame.y + 50 + 4 - 1e-6);
    }
  });
  it("can be turned off", () => {
    const r = nest(parts, { width: 320, height: 320, margin: 5, spacing: 4, partInPart: false });
    expect(r.sheets.length).toBeGreaterThan(1);
  });
});
