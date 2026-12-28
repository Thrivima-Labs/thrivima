/**
 * Where parts sit relative to each other: per-axis gaps, contact and overlap,
 * containment, facing planar faces with the move that closes the gap,
 * coaxial round faces, placements in words, and the caps that keep a large
 * model's layout small.
 */
import { describe, expect, it } from "vitest";
import { IDENT, rotationM, type AssemblyData, type M16 } from "./assembly";
import { assemblyLayout, coaxialFaces, placement, relatePair, relations, type SpatialPart } from "./spatial";
import type { FaceInfo, Vec3 } from "./types";

/** A box part with its six planar faces (centroid, outward normal, area). */
function box(id: string, min: Vec3, max: Vec3, extra: FaceInfo[] = []): SpatialPart {
  const c = [0, 1, 2].map((k) => (min[k] + max[k]) / 2);
  const s = [0, 1, 2].map((k) => max[k] - min[k]);
  const faces: FaceInfo[] = [];
  const names = [["right", "left"], ["back", "front"], ["top", "bottom"]];
  for (let k = 0; k < 3; k++) {
    const area = s[(k + 1) % 3] * s[(k + 2) % 3];
    for (const [sign, at, name] of [[1, max[k], names[k][0]], [-1, min[k], names[k][1]]] as const) {
      const origin = [...c] as Vec3;
      origin[k] = at;
      const normal = [0, 0, 0] as Vec3;
      normal[k] = sign;
      faces.push({ ref: `face:${id}.${name}`, type: "plane", area, origin, normal });
    }
  }
  return { id, name: id[0].toUpperCase() + id.slice(1), box: { min, max }, faces: [...faces, ...extra] };
}

const bore = (ref: string, at: Vec3, r: number, dir: Vec3 = [0, 0, 1]): FaceInfo => ({ ref, type: "cylinder", area: 2 * Math.PI * r * 10, origin: at, normal: [1, 0, 0], axis: { origin: at, dir }, radius: r });

describe("relatePair", () => {
  it("a lid sitting on a base: directly above, touching, centred, facing faces in contact", () => {
    const r = relatePair(box("base", [0, 0, 0], [100, 60, 20]), box("lid", [0, 0, 20], [100, 60, 25]));
    expect(r.note).toBe("Lid is directly above Base (+Z), touching (gap 0 mm); centred in X and Y (within 0.5 mm)");
    expect(r.axes).toEqual({ x: "overlap 100 mm, centred", y: "overlap 60 mm, centred", z: "touching, b on +Z" });
    expect(r.from_a_to_b_mm).toEqual([0, 0, 12.5]);
    expect(r.facing).toEqual({ a: "face:base.top", b: "face:lid.bottom", gap_mm: 0, normal: [0, 0, 1], touching: true });
  });

  it("a gap along one axis: which side, how far, and the move that makes the facing faces touch", () => {
    const r = relatePair(box("bracket", [0, 0, 0], [100, 60, 20]), box("peg", [112, 10, 5], [120, 20, 15]));
    expect(r.note).toBe("Peg is directly to the right of Bracket (+X), 12 mm away; centred in Z (within 0.5 mm); overlapping in Y");
    expect((r.axes as Record<string, string>).x).toBe("gap 12 mm, b on +X");
    expect(r.facing).toEqual({ a: "face:bracket.right", b: "face:peg.left", gap_mm: 12, normal: [1, 0, 0], move_b_mm: [-12, 0, 0], centre_offset_mm: [0, -15, 0] });
    // Below and to the left: the larger gap leads.
    const d = relatePair(box("a", [0, 0, 0], [10, 10, 10]), box("b", [-15, 0, -40], [-5, 10, -30]));
    expect(d.note).toBe("B is below A (−Z), 30 mm away, and to the left of it (−X) 5 mm away; centred in Y (within 0.5 mm)");
    expect(relatePair(box("a", [0, 0, 0], [10, 10, 10]), box("b", [0, -30, 0], [10, -20, 10])).note).toBe("B is directly on the −Y side of A, 20 mm away; centred in X and Z (within 0.5 mm)");
  });

  it("containment and interpenetration", () => {
    const outer = box("outer", [0, 0, 0], [100, 100, 100]);
    expect(relatePair(outer, box("inner", [10, 10, 10], [20, 20, 20])).note).toMatch(/^Inner is inside Outer's bounding box/);
    expect(relatePair(box("inner", [10, 10, 10], [20, 20, 20]), outer).note).toMatch(/^Inner is inside Outer's bounding box/);
    const x = relatePair(box("a", [0, 0, 0], [10, 10, 10]), box("b", [5, 5, 5], [15, 15, 15]));
    expect(x.note).toBe("B and A interpenetrate: their boxes share 125 mm³ (13 % of the smaller); overlapping in X, Y and Z");
    expect(x.facing).toBeUndefined();
  });

  it("coaxial round faces, and the move that lines up nearly coaxial ones", () => {
    const base = box("base", [0, 0, 0], [100, 60, 20], [bore("face:base.hole", [50, 30, 10], 4)]);
    const pin = box("pin", [46, 26, 20], [54, 34, 40], [bore("face:pin.shank", [50, 30, 30], 4)]);
    expect(relatePair(base, pin).coaxial).toEqual({ a: "face:base.hole", b: "face:pin.shank", radius_a_mm: 4, radius_b_mm: 4, axis: [0, 0, 1], coaxial: true });
    const off = box("pin", [47, 26, 20], [55, 34, 40], [bore("face:pin.shank", [51, 30, 30], 4, [0, 0, -1])]);
    expect(coaxialFaces(base, off)).toEqual([{ a: "face:base.hole", b: "face:pin.shank", radius_a_mm: 4, radius_b_mm: 4, axis: [0, 0, 1], axis_offset_mm: 1, move_b_mm: [-1, 0, 0] }]);
    // Far apart or crossing axes are not paired.
    expect(coaxialFaces(base, box("far", [0, 0, 0], [1, 1, 1], [bore("face:far.b", [90, 30, 10], 4)]))).toEqual([]);
    expect(coaxialFaces(base, box("x", [0, 0, 0], [1, 1, 1], [bore("face:x.b", [50, 30, 10], 4, [1, 0, 0])]))).toEqual([]);
  });

  it("detail lists ids, boxes, several facing pairs and flush faces", () => {
    const r = relatePair(box("base", [0, 0, 0], [100, 60, 20]), box("side", [100, 0, 0], [110, 60, 20]), true);
    expect(r).toMatchObject({ a_id: "base", b_id: "side", a_bbox_mm: { min: [0, 0, 0], max: [100, 60, 20] } });
    expect((r.facing as unknown[])[0]).toMatchObject({ a: "face:base.right", b: "face:side.left", touching: true });
    expect(r.flush).toEqual(expect.arrayContaining([{ a: "face:base.top", b: "face:side.top", normal: [0, 0, 1], plane_offset_mm: 20 }]));
  });
});

describe("relations", () => {
  it("every pair for a few parts, nearest first", () => {
    const parts = [box("a", [0, 0, 0], [10, 10, 10]), box("b", [10, 0, 0], [20, 10, 10]), box("c", [100, 0, 0], [110, 10, 10])];
    const { pairs, omitted } = relations(parts);
    expect(pairs.map((p) => `${p.a}-${p.b}`)).toEqual(["A-B", "B-C", "A-C"]);
    expect(omitted).toBe(0);
  });

  it("many parts: nearest neighbours only, capped in pairs and characters", () => {
    const parts = Array.from({ length: 300 }, (_, i) => box(`p${i}`, [i * 20, 0, 0], [i * 20 + 10, 10, 10]));
    const { pairs, omitted } = relations(parts);
    // 40 pairs at most, and 12 000 characters, whichever comes first.
    expect(pairs.length).toBeGreaterThan(20);
    expect(pairs.length).toBeLessThanOrEqual(40);
    expect(JSON.stringify(pairs).length).toBeLessThanOrEqual(12_000);
    expect(omitted).toBeGreaterThan(250);
    expect(pairs[0]).toMatchObject({ a: "P0", b: "P1" });
    const small = relations(parts, { maxChars: 3000 });
    expect(JSON.stringify(small.pairs).length).toBeLessThanOrEqual(3000);
    expect(small.pairs.length).toBeGreaterThan(3);
  });
});

describe("placements and assemblies", () => {
  it("says a pose as an origin, an axis and angle, and rotations about X, Y, Z", () => {
    expect(placement(IDENT)).toEqual({ origin_mm: [0, 0, 0] });
    const m = rotationM([0, 0, 1], 90);
    m[3] = 10;
    expect(placement(m)).toEqual({ origin_mm: [10, 0, 0], rotation: { axis: [0, 0, 1], deg: 90 }, rotate_xyz_deg: [0, 0, 90] });
    expect(placement(rotationM([1, 0, 0], 180))).toMatchObject({ rotation: { axis: [1, 0, 0], deg: 180 }, rotate_xyz_deg: [180, 0, 0] });
    expect(placement(rotationM([0, 1, 0], -30))).toMatchObject({ rotation: { axis: [0, -1, 0], deg: 30 }, rotate_xyz_deg: [0, -30, 0] });
  });

  it("two instances, one moved and turned, one fastened mate: placements, mates and relations in assembly coordinates", () => {
    const t: M16 = rotationM([0, 0, 1], 90);
    t[3] = 30; t[7] = 50; t[11] = 20;
    const d: AssemblyData = {
      instances: {
        i1: { id: "i1", name: "Base", kind: "part", source: { document: "d", tab: "ps1", part: "base", configuration: null }, transform: IDENT, fixed: true, suppressed: false, hidden: false },
        i2: { id: "i2", name: "Lid", kind: "part", source: { document: "d", tab: "ps2", part: "lid", configuration: null }, transform: t, fixed: false, suppressed: false, hidden: false },
      },
      connectors: {
        c1: { id: "c1", instance: "i1", origin: [30, 50, 20], x_axis: [1, 0, 0], z_axis: [0, 0, 1], attach: { ref: "face:base.top" } },
        c2: { id: "c2", instance: "i2", origin: [0, 0, 0], x_axis: [1, 0, 0], z_axis: [0, 0, -1], attach: { ref: "face:lid.bottom" } },
      },
      mates: { m1: { id: "m1", name: "Fastened 1", kind: "fastened", a: "c1", b: "c2", offset: [0, 0, 0], angle_offset: 0, flip: false, limits: [], suppressed: false } },
      relations: {}, explode_steps: {}, path_drives: {},
    } as unknown as AssemblyData;
    // Base 60 × 100 × 20 at the origin; the lid 100 × 60 × 5 centred on its own origin, turned a quarter about Z onto the base.
    const bodies: Record<string, SpatialPart> = { base: box("base", [0, 0, 0], [60, 100, 20]), lid: box("lid", [-50, -30, 0], [50, 30, 5]) };
    const out = assemblyLayout(d, (i) => ({ bbox: bodies[i.source.part].box, faces: bodies[i.source.part].faces as FaceInfo[] }));
    const rows = out.instances as Record<string, unknown>[];
    expect(rows[0]).toEqual({ name: "Base", id: "i1", fixed: true, origin_mm: [0, 0, 0], bbox_mm: { min: [0, 0, 0], max: [60, 100, 20] }, mated: ["Fastened 1: fastened with Lid, face:base.top on face:lid.bottom"] });
    expect(rows[1]).toEqual({
      name: "Lid", id: "i2", origin_mm: [30, 50, 20], rotation: { axis: [0, 0, 1], deg: 90 }, rotate_xyz_deg: [0, 0, 90],
      bbox_mm: { min: [0, 0, 20], max: [60, 100, 25] }, mated: ["Fastened 1: fastened with Base, face:lid.bottom on face:base.top"],
    });
    const rel = (out.relative as Record<string, unknown>[])[0];
    expect(rel.note).toBe("Lid is directly above Base (+Z), touching (gap 0 mm); centred in X and Y (within 0.5 mm)");
    expect(rel.facing).toMatchObject({ a: "face:base.top", b: "face:lid.bottom", touching: true });
    // An instance whose part is not rebuilt keeps its placement row and is left out of the relations.
    const none = assemblyLayout(d, (i) => (i.id === "i1" ? { bbox: bodies.base.box, faces: [] } : null));
    expect((none.instances as unknown[]).length).toBe(2);
    expect(none.relative).toEqual([]);
  });

  it("rolls up secondary rigid-group members and puts structural parts ahead of fastener arrays", () => {
    const instances: AssemblyData["instances"] = {};
    // 10 M3 screws added FIRST in map order
    for (let k = 1; k <= 10; k++) {
      instances[`s${k}`] = {
        id: `s${k}`, name: `ISO 4762 M3x10 <${k}>`, kind: "part",
        source: { document: "d", tab: "ps_screw", part: "p0", configuration: "M3x10" },
        transform: [1, 0, 0, k * 10, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        fixed: false, suppressed: false, hidden: false,
      };
    }
    // 1 structural chassis + 3-part rigid-grouped Sport Body added AFTER screws
    instances.ch = {
      id: "ch", name: "Chassis", kind: "part",
      source: { document: "d", tab: "ps_ch", part: "p0", configuration: null },
      transform: IDENT, fixed: true, suppressed: false, hidden: false,
    };
    for (let k = 1; k <= 3; k++) {
      instances[`b${k}`] = {
        id: `b${k}`, name: `Sport Body · Part ${k}`, kind: "part",
        source: { document: "d", tab: "ps_body", part: `p${k}`, configuration: null },
        transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 20, 0, 0, 0, 1],
        fixed: false, suppressed: false, hidden: false,
      };
    }
    const d: AssemblyData = {
      instances,
      connectors: {},
      mates: {},
      relations: {},
      explode_steps: {},
      groups: { g1: { id: "g1", name: "Sport Body", instances: ["b1", "b2", "b3"], suppressed: false } },
      path_drives: {},
    };
    const out = assemblyLayout(d, (i) => ({ bbox: box(i.id, [0, 0, 0], [10, 10, 10]).box, faces: [] }), { maxInstances: 5 });
    const rows = out.instances as { id: string; rigid_group?: { name: string; member_count: number } }[];
    // Structural Chassis & Sport Body primary appear FIRST (never crowded out by screws), and b2/b3 are rolled up!
    expect(rows.slice(0, 2).map((r) => r.id)).toEqual(["ch", "b1"]);
    expect(rows[1].rigid_group).toEqual({ name: "Sport Body", member_count: 3 });
    expect(out.rigid_group_subparts_rolled_up).toBe(2);
    // Relative pairs should NOT contain fastener-to-fastener or intra-group pairs!
    const rels = out.relative as { a: string; b: string }[];
    expect(rels.some((r) => r.a.startsWith("ISO 4762") && r.b.startsWith("ISO 4762"))).toBe(false);
    expect(rels.some((r) => r.a.startsWith("Sport Body") && r.b.startsWith("Sport Body"))).toBe(false);
  });
});
