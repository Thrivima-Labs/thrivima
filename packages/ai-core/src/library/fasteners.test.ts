import { describe, expect, it } from "vitest";
import { applyM, bores, classifyBore, fastenerTransform, holeSites, localFrame, rotateM, siblings, suggestFastener, type HoleSite, type M16, type SiteBody, type Vec3 } from "./fasteners";

const I: M16 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const at = (x: number, y: number, z: number): M16 => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];

/** A plate's clearance hole, drilled down from z = top to z = top - t. */
const clearance = (instance: string, x: number, y: number, top: number, t: number, extra: Partial<HoleSite> = {}): HoleSite => ({
  instance, feature: "h1", label: "Hole 1", entry: [x, y, top], exit: [x, y, top - t], axis: [0, 0, -1], diameter: 3.4, role: "clearance", size: "M3", blind: false, ...extra,
});
/** A motor's tapped hole, drilled down from its face at z = 0. */
const tapped = (instance: string, x: number, y: number, depth: number): HoleSite => ({
  instance, feature: "holes", label: "Mounting holes", entry: [x, y, 0], exit: [x, y, -depth], axis: [0, 0, -1], diameter: 2.5, role: "tapped", size: "M3", blind: true,
});

describe("classifyBore", () => {
  it("tells tap drills from clearance holes", () => {
    expect(classifyBore(2.5)).toEqual({ role: "tapped", size: "M3" });
    expect(classifyBore(3.4)).toEqual({ role: "clearance", size: "M3" });
    expect(classifyBore(5.5)).toEqual({ role: "clearance", size: "M5" });
    expect(classifyBore(22)).toEqual({ role: "other" });
  });
});

describe("suggestFastener", () => {
  const motor = [15.5, -15.5].flatMap((x) => [15.5, -15.5].map((y) => tapped("motor", x, y, 4.5)));

  it("a 5.5 mm plate on a NEMA 17's 4.5 mm M3 threads takes M3×10", () => {
    const s = suggestFastener(clearance("plate", 15.5, 15.5, 5.5, 5.5), motor);
    if ("error" in s) throw new Error(s.error);
    expect(s.size).toBe("M3");
    expect(s.length).toBe(10);
    expect(s.grip).toBeCloseTo(5.5, 9);
    expect(s.into).toEqual({ kind: "tapped", instance: "motor", depth: 4.5 });
    expect(s.seat).toEqual([15.5, 15.5, 5.5]);
    expect(s.why).toBe("5.5 mm grip + 4.5 mm thread = 10 mm → M3×10");
    expect(s.warnings).toEqual([]);
  });

  it("rounds up to the next standard length", () => {
    // A 10 mm plate tapped right through: 3 + 4.5 = 7.5 → 8.
    const through = { ...tapped("block", 15.5, 15.5, 10), blind: false };
    const s = suggestFastener(clearance("plate", 15.5, 15.5, 3, 3), [through]);
    if ("error" in s) throw new Error(s.error);
    expect(s.length).toBe(8);
    expect(s.warnings).toEqual([]);
  });

  it("steps down instead of bottoming out in a blind thread", () => {
    const s = suggestFastener(clearance("plate", 15.5, 15.5, 5, 5), motor);
    if ("error" in s) throw new Error(s.error);
    // 5 + 4.5 = 9.5 rounds to 10, which would hit the bottom of a 4.5 mm thread: 8 still bites 3 mm (1 d).
    expect(s.length).toBe(8);
    expect(s.warnings[0]).toMatch(/bottom out/);
    const thin = suggestFastener(clearance("plate", 15.5, 15.5, 3, 3), motor);
    if ("error" in thin) throw new Error(thin.error);
    expect(thin.length).toBe(6);
  });

  it("seats the head on a counterbore floor", () => {
    const s = suggestFastener(clearance("plate", 15.5, 15.5, 10, 10, { cbore: { diameter: 6.5, depth: 3.3 } }), motor);
    if ("error" in s) throw new Error(s.error);
    expect(s.seat[2]).toBeCloseTo(6.7, 9);
    expect(s.grip).toBeCloseTo(6.7, 9);
    expect(s.length).toBe(10);
  });

  it("adds the clearance holes stacked behind and finishes an open stack with a nut", () => {
    const s = suggestFastener(clearance("a", 0, 0, 10, 4), [clearance("b", 0, 0, 6, 6)]);
    if ("error" in s) throw new Error(s.error);
    expect(s.grip).toBeCloseTo(10, 9);
    expect(s.into).toEqual({ kind: "nut", m: 2.4 });
    // 10 + 2.4 + 2 × 0.5 = 13.4 → 14.
    expect(s.length).toBe(14);
    expect(s.nutAt).toEqual([0, 0, 0]);
  });

  it("from a tapped hole, works back through the part in front of it", () => {
    const s = suggestFastener(motor[0], [clearance("plate", 15.5, 15.5, 5.5, 5.5)]);
    if ("error" in s) throw new Error(s.error);
    expect(s.length).toBe(10);
    expect(s.seat).toEqual([15.5, 15.5, 5.5]);
    const lonely = suggestFastener(motor[0], []);
    expect("error" in lonely && lonely.error).toMatch(/nothing clearance-drilled/);
  });

  it("button heads use their own table", () => {
    const s = suggestFastener(clearance("plate", 15.5, 15.5, 5.5, 5.5), motor, { standard: "iso7380" });
    if ("error" in s) throw new Error(s.error);
    expect([s.standard, s.length]).toEqual(["iso7380", 10]);
  });

  it("explains sizes it has no screw for", () => {
    const s = suggestFastener({ ...clearance("p", 0, 0, 5, 5), size: undefined, diameter: 22 }, []);
    expect("error" in s && s.error).toMatch(/matches no ISO metric screw/);
  });
});

describe("placement", () => {
  it("puts the screw's head-down frame on the seat with its shank down the hole", () => {
    const seat: Vec3 = [15.5, 15.5, 5.5];
    const m = fastenerTransform(seat, [0, 0, -1]);
    expect(applyM(m, [0, 0, 0])).toEqual(seat);
    // The screw's -Z (its shank) goes down the hole.
    expect(rotateM(m, [0, 0, -1]).map((v) => Math.round(v * 1e9) / 1e9)).toEqual([0, 0, -1]);
    const tilted = fastenerTransform([0, 0, 0], [1, 0, 0]);
    expect(rotateM(tilted, [0, 0, 1]).map((v) => Math.round(v * 1e9) / 1e9)).toEqual([-1, 0, 0]);
    // Rigid: orthonormal columns.
    const x = rotateM(tilted, [1, 0, 0]), y = rotateM(tilted, [0, 1, 0]);
    expect(x[0] * y[0] + x[1] * y[1] + x[2] * y[2]).toBeCloseTo(0, 12);
  });

  it("expresses a connector in an instance's own frame", () => {
    const f = localFrame(at(10, 0, 0), [10, 5, 3], [1, 0, 0], [0, 0, 1]);
    expect(f.origin).toEqual([0, 5, 3]);
  });
});

describe("holeSites", () => {
  /** A 10 mm thick slab with one Ø3.4 vertical bore at (5, 0), as a mesh with face ranges. */
  function slabWithBore(): SiteBody {
    const pos: number[] = [], nrm: number[] = [], idx: number[] = [];
    const n = 16, r = 1.7;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * 2 * Math.PI;
      for (const z of [0, 10]) {
        pos.push(5 + r * Math.cos(a), r * Math.sin(a), z);
        nrm.push(-Math.cos(a), -Math.sin(a), 0);
      }
    }
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      idx.push(2 * i, 2 * j, 2 * i + 1, 2 * j, 2 * j + 1, 2 * i + 1);
    }
    return {
      positions: pos, normals: nrm, indices: idx,
      faceInfo: [{ ref: "face:h1.hole.p1.wall0", start: 0, count: idx.length, type: "cylinder", radius: r, axis: { origin: [5, 0, 0], dir: [0, 0, 1] } }],
    };
  }

  it("finds a Hole feature's bore with its entry where it was drilled", () => {
    const body = slabWithBore();
    expect(bores(body)).toHaveLength(1);
    const sites = holeSites("plate", at(0, 0, 100), body, [{ feature: "h1", point: [5, 0, 10], axis: [0, 0, -1], size: "M3", kind: "clearance", spec: { diameter: 3.4, through: true } }], () => "Hole 1");
    expect(sites).toHaveLength(1);
    expect(sites[0]).toMatchObject({ instance: "plate", feature: "h1", label: "Hole 1", role: "clearance", size: "M3", entry: [5, 0, 110], axis: [0, 0, -1], ref: "plate/face:h1.hole.p1.wall0" });
    expect(sites[0].exit[2]).toBeCloseTo(100, 6);
  });

  it("classifies plain bores and skips bosses", () => {
    const body = slabWithBore();
    expect(holeSites("plate", I, body)).toMatchObject([{ role: "clearance", size: "M3", entry: [5, 0, 10], axis: [0, 0, -1] }]);
    const boss = { ...body, normals: Array.from(body.normals!, (v) => -v) };
    expect(holeSites("plate", I, boss)).toEqual([]);
  });

  it("groups a hole feature's locations", () => {
    const a = clearance("p", 0, 0, 5, 5), b = clearance("p", 10, 0, 5, 5), c = { ...clearance("p", 20, 0, 5, 5), feature: "h2" };
    expect(siblings(a, [a, b, c])).toEqual([a, b]);
  });

  it("groups plain bores drilled alike from one face: a flange's bolt circle is one group", () => {
    const bore = (x: number, top: number, t: number, extra: Partial<HoleSite> = {}) => clearance("p", x, 0, top, t, { feature: undefined, label: "Ø3.4 bore", ...extra });
    const a = bore(0, 5, 5), b = bore(10, 5, 5), c = bore(20, 5, 5);
    // Another size, another face, another depth, another part, or a Hole feature's location: not the same pattern.
    const wider = bore(30, 5, 5, { diameter: 4.5 }), lower = bore(40, 2, 2), deeper = bore(50, 5, 3), other = { ...bore(60, 5, 5), instance: "q" }, featured = clearance("p", 70, 0, 5, 5);
    const all = [a, b, c, wider, lower, deeper, other, featured];
    expect(siblings(a, all)).toEqual([a, b, c]);
    expect(siblings(wider, all)).toEqual([wider]);
  });
});

describe("standard fasteners M10, M12, M16 expansion (G13)", () => {
  it("provides ISO 4762, ISO 7380, ISO 10642, ISO 4017, ISO 4032 and ISO 7089 up to M16 with lengths to 100 mm", async () => {
    const { ISO_4762, ISO_7380, ISO_10642, ISO_4017, ISO_4032, ISO_7089, SHCS_FAMILY, NUT_FAMILY, WASHER_FAMILY } = await import("./families/fasteners");
    const { resolveItem } = await import("./catalog");
    expect(SHCS_FAMILY.summary).toContain("M2 to M16");
    expect(NUT_FAMILY.summary).toContain("M2 to M16");
    expect(WASHER_FAMILY.summary).toContain("M2 to M16");

    expect(ISO_4762.find((z) => z.size === "M10")).toMatchObject({ d: 10, pitch: 1.5, dk: 16, k: 10, s: 8, t: 5 });
    expect(ISO_4762.find((z) => z.size === "M12")).toMatchObject({ d: 12, pitch: 1.75, dk: 18, k: 12, s: 10, t: 6 });
    expect(ISO_4762.find((z) => z.size === "M16")).toMatchObject({ d: 16, pitch: 2, dk: 24, k: 16, s: 14, t: 8 });
    for (const sz of ["M10", "M12", "M16"]) {
      expect(ISO_4762.find((z) => z.size === sz)?.lengths).toContain(100);
      expect(ISO_7380.find((z) => z.size === sz)).toBeTruthy();
      expect(ISO_10642.find((z) => z.size === sz)?.lengths).toContain(100);
      expect(ISO_4017.find((z) => z.size === sz)?.lengths).toContain(100);
    }
    expect(ISO_4032.find(([s]) => s === "M10")).toEqual(["M10", 10, 16, 8.4, 8.5]);
    expect(ISO_4032.find(([s]) => s === "M12")).toEqual(["M12", 12, 18, 10.8, 10.2]);
    expect(ISO_4032.find(([s]) => s === "M16")).toEqual(["M16", 16, 24, 14.8, 14]);
    expect(ISO_7089.find(([s]) => s === "M10")).toEqual(["M10", 10.5, 20, 2]);
    expect(ISO_7089.find(([s]) => s === "M12")).toEqual(["M12", 13, 24, 2.5]);
    expect(ISO_7089.find(([s]) => s === "M16")).toEqual(["M16", 17, 30, 3]);

    // Hydraulic pump bolt: M10×80 SHCS resolves cleanly from catalog.
    expect(resolveItem("iso4762", "M10x80").pick?.item.designation).toBe("ISO 4762 M10×80");
    expect(resolveItem("iso4762", "M12x100").pick?.item.designation).toBe("ISO 4762 M12×100");
    expect(resolveItem("iso4762", "M16x60").pick?.item.designation).toBe("ISO 4762 M16×60");
    expect(resolveItem("iso4032", "M10").pick?.item.designation).toBe("ISO 4032 M10");
    expect(resolveItem("iso7089", "M16").pick?.item.designation).toBe("ISO 7089 M16");
  });

  it("classifies M10/M12/M16 bores and suggests M10×80 for a 65 mm grip + 15 mm tapped hole", () => {
    expect(classifyBore(8.5)).toEqual({ role: "tapped", size: "M10" });
    expect(classifyBore(11)).toEqual({ role: "clearance", size: "M10" });
    expect(classifyBore(10.2)).toEqual({ role: "tapped", size: "M12" });
    expect(classifyBore(13.5)).toEqual({ role: "clearance", size: "M12" });
    expect(classifyBore(14)).toEqual({ role: "tapped", size: "M16" });
    expect(classifyBore(17.5)).toEqual({ role: "clearance", size: "M16" });

    const clrM10: HoleSite = { instance: "cover", feature: "h1", label: "M10 bolts", entry: [0, 0, 65], exit: [0, 0, 0], axis: [0, 0, -1], diameter: 11, role: "clearance", size: "M10", blind: false };
    const tapM10: HoleSite = { instance: "body", feature: "h2", label: "M10 tapped", entry: [0, 0, 0], exit: [0, 0, -20], axis: [0, 0, -1], diameter: 8.5, role: "tapped", size: "M10", blind: true };
    const s = suggestFastener(clrM10, [tapM10]);
    if ("error" in s) throw new Error(s.error);
    expect(s.size).toBe("M10");
    expect(s.length).toBe(80);
    expect(s.warnings).toEqual([]);
  });
});
