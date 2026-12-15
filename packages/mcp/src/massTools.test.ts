/**
 * `mass_properties` against a fake REST layer: a Component with a 10 × 20 ×
 * 30 mm aluminium box (the kernel's exact tensor), and an assembly of two of
 * them, one turned 90° and moved, standing on its lowest points.
 */
import { describe, expect, it } from "vitest";
import { massMcpTools } from "./massTools";
import type { Rest } from "./rest";

const b64 = (a: Float32Array | Uint32Array) => Buffer.from(a.buffer).toString("base64");

function box() {
  const positions = new Float32Array(24);
  for (let i = 0; i < 8; i++) positions.set([i & 1 ? 10 : 0, i & 2 ? 20 : 0, i & 4 ? 30 : 0], i * 3);
  const indices = new Uint32Array([0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5]);
  const V = 6000;
  return {
    id: "box", name: "Part 1", kind: "solid", positions: b64(positions), indices: b64(indices), edges: [],
    faces: [{ ref: "face:box:0", type: "plane", area: 600, origin: [0, 0, 0], normal: [-1, 0, 0] }, { ref: "face:box:1", type: "plane", area: 200, origin: [0, 0, 30], normal: [0, 0, 1] }],
    mass: { volume: V, area: 2200, com: [5, 10, 15], inertia: [(V * 1300) / 12, 0, 0, 0, (V * 1000) / 12, 0, 0, 0, (V * 500) / 12] },
  };
}

const doc = {
  id: "d1", name: "Robot",
  tabs: {
    ps: { id: "ps", name: "Parts", order: "a", kind: { type: "part_studio", variables: {}, features: {}, collections: { parts: { box: { name: "Chassis", material: "Aluminium 6061" } } } } },
    asm: {
      id: "asm", name: "Assembly", order: "b",
      kind: {
        type: "assembly",
        collections: {
          instances: {
            a: { id: "a", name: "Chassis <1>", source: { document: "d1", tab: "ps", part: "box" }, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
            b: { id: "b", name: "Chassis <2>", source: { document: "d1", tab: "ps", part: "box" }, transform: [0, -1, 0, 100, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
          },
        },
      },
    },
  },
};

const rest = {
  document: async () => ({ id: "d1", name: "Robot", default_branch: "main", branches: [], role: "owner" }),
  head: async () => ({ id: "b", name: "main", seq: 1, doc }),
  regenerate: async () => ({ tab_id: "ps", bodies: [box()], features: {} }),
} as unknown as Rest;

const [tool] = massMcpTools(rest);

describe("mass_properties (MCP)", () => {
  it("a Component box: the panel's numbers", async () => {
    const r = (await tool.run({ document_id: "d1" })) as Record<string, any>;
    expect(r.ok).toBe(true);
    expect(r.document).toMatchObject({ tab: "ps", kind: "part_studio" });
    expect(r.mass_g).toBeCloseTo(16.2, 6);
    expect(r.com_mm).toEqual([5, 10, 15]);
    expect(r.inertia_g_mm2[0]).toBeCloseTo(1755, 3);
    expect(r.principal.moments_g_mm2).toEqual([675, 1350, 1755]);
    expect(r.parts[0]).toMatchObject({ name: "Chassis", material: "Aluminium 6061", percent: 100, source: "brep" });
    expect(r.dimensions.largest_face).toEqual({ ref: "face:box:0", area_mm2: 600, distance_mm: 5 });
    expect(r.stability).toMatchObject({ ok: true, inside: true, com_height_mm: 15, margin_mm: 5 });
  });

  it("an assembly: placed instances, assembly coordinates and stability", async () => {
    const r = (await tool.run({ document_id: "d1", tab: "Assembly" })) as Record<string, any>;
    expect(r.ok).toBe(true);
    expect(r.frame).toBe("assembly");
    expect(r.mass_g).toBeCloseTo(32.4, 6);
    // (5, 10, 15) and (90, 5, 15).
    expect(r.com_mm).toEqual([47.5, 7.5, 15]);
    expect(r.parts.map((p: { percent: number }) => p.percent)).toEqual([50, 50]);
    expect(r.stability.ok).toBe(true);
    const one = (await tool.run({ document_id: "d1", tab: "asm", items: ["Chassis <2>"], supports: ["a", "b"] })) as Record<string, any>;
    expect(one.com_mm).toEqual([90, 5, 15]);
    expect(one.supports).toEqual(["Chassis <1>", "Chassis <2>"]);
    // Iyy of the turned box is the box's own Ixx.
    expect(one.inertia_g_mm2[4]).toBeCloseTo(1755, 3);
  });

  it("a part with a material is not assumed", async () => {
    const r = (await tool.run({ document_id: "d1" })) as Record<string, any>;
    expect(r.assumed).toBe(false);
    expect(r.parts[0].assumed_density).toBe(false);
    expect(r).not.toHaveProperty("assumed_density_parts");
  });

  it("a part with no material: weighed at 1.0 g/cm³ and says so; default_density changes it, 0 turns it off", async () => {
    const bare = { ...doc, tabs: { ...doc.tabs, ps: { ...doc.tabs.ps, kind: { ...doc.tabs.ps.kind, collections: { parts: { box: { name: "Bracket" } } } } } } };
    const [plain] = massMcpTools({ ...rest, head: async () => ({ id: "b", name: "main", seq: 1, doc: bare }) } as unknown as Rest);
    const r = (await plain.run({ document_id: "d1" })) as Record<string, any>;
    expect(r.ok).toBe(true);
    // 6000 mm³ = 6 cm³ at 1.0 g/cm³.
    expect(r.mass_g).toBeCloseTo(6, 6);
    expect(r).toMatchObject({ assumed: true, assumed_density_g_cm3: 1, assumed_density_parts: ["Bracket"], unweighed: 0, partial: false });
    expect(r.parts[0]).toMatchObject({ name: "Bracket", density_g_cm3: 1, assumed_density: true });
    expect(r.density_note).toMatch(/assumed 1 g\/cm³/);
    expect(r.inertia_g_mm2[0]).toBeCloseTo(650, 3);
    const pla = (await plain.run({ document_id: "d1", default_density: 1.24 })) as Record<string, any>;
    expect(pla.mass_g).toBeCloseTo(7.44, 6);
    expect(pla).toMatchObject({ assumed: true, assumed_density_g_cm3: 1.24 });
    const off = (await plain.run({ document_id: "d1", default_density: 0 })) as Record<string, any>;
    expect(off).toMatchObject({ mass_g: null, unweighed: 1, assumed: false });
    expect(off.parts[0].assumed_density).toBe(false);
    // An assembly of unmaterialled parts is weighed the same way, per instance.
    const asm = (await plain.run({ document_id: "d1", tab: "Assembly" })) as Record<string, any>;
    expect(asm.mass_g).toBeCloseTo(12, 6);
    expect(asm.assumed_density_parts).toEqual(["Chassis <1>", "Chassis <2>"]);
  });

  it("names what is missing", async () => {
    const r = await tool.run({ document_id: "d1", tab: "asm", items: ["Wheel"] });
    expect(r).toMatchObject({ ok: false });
    expect(String(r.error)).toMatch(/No "Wheel"/);
  });
});
