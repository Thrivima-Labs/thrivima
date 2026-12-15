import { describe, expect, it } from "vitest";
import type { Feature, PartStudio } from "../doc/types";
import { partOfRef, RELATION_CHARS, RELATION_PAIRS, studioContext, type StudioSnapshot } from "./context";

const sketch: Feature = {
  id: "sk",
  name: "Sketch 1",
  order: "a",
  kind: "sketch",
  suppressed: false,
  params: { plane: { t: "refs", v: ["plane:top"] }, geometry: { t: "json", v: { points: [1, 2, 3, 4], entities: [1, 2, 3, 4], constraints: [] } } },
};

describe("studioContext", () => {
  it("sends the feature tree, body refs and selection, not a mesh", () => {
    const ps: PartStudio = { variables: {}, features: { sk: sketch }, collections: { parts: { b1: { material: "Aluminium 6061" } } } };
    const snap: StudioSnapshot = {
      tabId: "t",
      tabName: "Component 1",
      units: "mm",
      features: [sketch],
      ps,
      selection: ["body:b1"],
      names: { feature: (id) => (id === "sk" ? "Sketch 1" : undefined), order: () => 0, body: () => "Cube" },
      result: {
        bodies: [{
          id: "b1",
          name: "Cube",
          kind: "solid",
          positions: new Float32Array([0, 0, 0, 20, 20, 20]),
          indices: new Uint32Array([0, 1, 2]),
          faceInfo: [{ ref: "face:ex.end", start: 0, count: 3, type: "plane", area: 400, origin: [1.2345, 2, 3], normal: [0, 0, 1] }],
          edges: [{ ref: "edge:ex.end|ex.side.l1", points: new Float32Array() }],
          mass: { volume: 8000, area: 2400, com: [0, 0, 0] },
        }],
        features: { sk: { status: "ok" } },
        planes: {},
      },
    };
    const ctx = studioContext(snap);
    const json = JSON.stringify(ctx);
    expect(json).not.toMatch(/positions|Float32|indices/);
    expect(ctx.tab).toEqual({ id: "t", name: "Component 1", units: "mm" });
    expect(ctx.features).toEqual([{
      id: "sk", name: "Sketch 1", kind: "sketch", suppressed: false,
      params: { plane: ["plane:top"], geometry: { points: 4, entities: 4, constraints: 0 } },
    }]);
    const body = (ctx.bodies as { id: string; volume_cm3: number; material: string; faces: { ref: string }[]; edges: string[]; size_mm: number[]; center_mm: number[] }[])[0];
    expect(body.id).toBe("b1");
    expect(body.volume_cm3).toBe(8);
    expect(body.material).toBe("Aluminium 6061");
    expect(body.faces[0]).toMatchObject({
      ref: "face:ex.end",
      origin_mm: [1.235, 2, 3],
      normal: [0, 0, 1],
    });
    expect(body.edges[0]).toBe("edge:ex.end|ex.side.l1");
    expect(ctx.selection).toEqual([{ ref: "body:b1", label: "Cube" }]);
    expect(body.size_mm).toEqual([20, 20, 20]);
    expect(body.center_mm).toEqual([10, 10, 10]);
  });

  it("sends sketch outlines and how two bodies sit relative to each other", () => {
    const hull: Feature = {
      ...sketch,
      params: {
        plane: { t: "refs", v: ["plane:top"] },
        geometry: {
          t: "json",
          v: {
            points: [{ id: "p1", x: -20, y: -40 }, { id: "p2", x: 20, y: -40 }, { id: "p3", x: 0, y: 40 }],
            entities: [1, 2, 3],
            constraints: [],
          },
        },
      },
    };
    const hatchBody = {
      id: "hatch",
      name: "Hatch",
      kind: "solid" as const,
      positions: new Float32Array([0, 0, 27, 10, 10, 31]),
      indices: new Uint32Array([0, 1, 2]),
      faceInfo: [],
      edges: [],
    };
    const hullBody = {
      id: "hull",
      name: "Hull",
      kind: "solid" as const,
      positions: new Float32Array([-20, -40, 0, 20, 40, 26]),
      indices: new Uint32Array([0, 1, 2]),
      faceInfo: [],
      edges: [],
    };
    const ctx = studioContext({
      tabId: "t",
      tabName: "Component 1",
      units: "mm",
      features: [hull],
      ps: { variables: {}, features: { sk: hull } },
      selection: [],
      names: { feature: () => undefined, order: () => 0 },
      result: { bodies: [hullBody, hatchBody], features: {}, planes: {} },
    });
    expect((ctx.features as { params: { geometry: { outline_mm: number[][] } } }[])[0].params.geometry.outline_mm)
      .toEqual([[-20, -40], [20, -40], [0, 40]]);
    const rel = (ctx.layout as { relative: { note: string }[] }).relative;
    expect(rel[0].note).toMatch(/above Hull/);
  });

  it("says how two touching boxes sit: per axis, the facing faces and the move that would close a gap", () => {
    const face = (ref: string, origin: [number, number, number], normal: [number, number, number], area: number) => ({ ref, start: 0, count: 1, type: "plane", area, origin, normal });
    const body = (id: string, name: string, min: number[], max: number[], faces: ReturnType<typeof face>[]) => ({
      id, name, kind: "solid" as const, positions: new Float32Array([...min, ...max]), indices: new Uint32Array([0, 1, 0]), faceInfo: faces, edges: [],
    });
    const base = body("base", "Base", [0, 0, 0], [100, 60, 20], [face("face:base.top", [50, 30, 20], [0, 0, 1], 6000), face("face:base.right", [100, 30, 10], [1, 0, 0], 1200)]);
    const lid = body("lid", "Lid", [0, 0, 20], [100, 60, 25], [face("face:lid.bottom", [50, 30, 20], [0, 0, -1], 6000)]);
    const peg = body("peg", "Peg", [112, 25, 5], [120, 35, 15], [face("face:peg.left", [112, 30, 10], [-1, 0, 0], 100)]);
    const ctx = studioContext({
      tabId: "t", tabName: "Box", units: "mm", features: [], ps: { variables: {}, features: {} }, selection: [],
      names: { feature: () => undefined, order: () => 0 },
      result: { bodies: [base, lid, peg], features: {}, planes: {} },
    });
    const rel = (ctx.layout as { relative: Record<string, unknown>[] }).relative;
    const pair = (a: string, b: string) => rel.find((r) => r.a === a && r.b === b)!;
    expect(pair("Base", "Lid")).toEqual({
      a: "Base", b: "Lid", from_a_to_b_mm: [0, 0, 12.5],
      note: "Lid is directly above Base (+Z), touching (gap 0 mm); centred in X and Y (within 0.5 mm)",
      axes: { x: "overlap 100 mm, centred", y: "overlap 60 mm, centred", z: "touching, b on +Z" },
      facing: { a: "face:base.top", b: "face:lid.bottom", gap_mm: 0, normal: [0, 0, 1], touching: true },
    });
    expect(pair("Base", "Peg").facing).toEqual({ a: "face:base.right", b: "face:peg.left", gap_mm: 12, normal: [1, 0, 0], move_b_mm: [-12, 0, 0] });
    expect(rel).toHaveLength(3);
    expect((ctx.how_to_edit as string[]).some((l) => /move_b_mm/.test(l))).toBe(true);
  });

  it("keeps an imported board of thousands of parts small, leading with the selected, modelled and largest parts", () => {
    // A box body with a few faces and edges, like an imported component.
    const box = (id: string, name: string, min: number[], max: number[]) => ({
      id,
      name,
      kind: "solid" as const,
      positions: new Float32Array([min[0], min[1], min[2], max[0], max[1], max[2]]),
      indices: new Uint32Array([0, 1, 0]),
      faceInfo: Array.from({ length: 6 }, (_, k) => ({ ref: `face:${id}.${k}`, start: 0, count: 1, type: "plane", area: 1, origin: [0, 0, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number] })),
      edges: Array.from({ length: 12 }, (_, k) => ({ ref: `edge:${id}.${k}`, points: new Float32Array() })),
    });
    const imp: Feature = { id: "imp", name: "Import 1", order: "a", kind: "import", suppressed: false, params: { file_name: { t: "text", v: "board.step" } } };
    const enc: Feature = { id: "enc", name: "Enclosure", order: "b", kind: "extrude", suppressed: false, params: {} };
    const parts = Array.from({ length: 2000 }, (_, i) => box(`imp.i${i}`, `R${i}`, [i % 50, Math.floor(i / 50), 1.6], [i % 50 + 1, Math.floor(i / 50) + 0.5, 2.2]));
    const board = box("imp.i9999", "PCB", [0, 0, 0], [100, 80, 1.6]);
    const shell = box("enc.body", "Enclosure", [-3, -3, -3], [103, 83, 20]);
    const snap: StudioSnapshot = {
      tabId: "t",
      tabName: "Board",
      units: "mm",
      features: [imp, enc],
      ps: { variables: {}, features: { imp, enc }, collections: {} },
      selection: ["face:imp.i1234.2"],
      names: { feature: () => undefined, order: () => 0 },
      result: { bodies: [...parts, board, shell], features: {}, planes: {} },
    };
    const ctx = studioContext(snap);
    // The board that failed sent 6 million tokens; this must stay a few thousand.
    expect(JSON.stringify(ctx).length).toBeLessThan(40_000);
    const ids = (ctx.bodies as { id: string }[]).map((b) => b.id);
    expect(ids.slice(0, 3)).toEqual(["imp.i1234", "enc.body", "imp.i9999"]);
    expect(ids).toHaveLength(16);
    expect((ctx.other_bodies as unknown[]).length).toBe(120);
    expect(ctx.bodies_summary).toMatchObject({ total: 2002, with_faces: 16, listed: 120, not_listed: 1866, bbox_mm: { min: [-3, -3, -3], max: [103, 83, 20] } });
    // Nearest neighbours, not every pair, within a hard cap.
    const relative = (ctx.layout as { relative: unknown[] }).relative;
    expect(relative.length).toBeGreaterThan(10);
    // A large model gets a smaller share than a small one.
    expect(relative.length).toBeLessThanOrEqual(RELATION_PAIRS / 1.5);
    expect(JSON.stringify(relative).length).toBeLessThanOrEqual(RELATION_CHARS / 2);
  });
});

describe("part colours", () => {
  const body = (id: string, name: string, color?: [number, number, number, number]) => ({
    id,
    name,
    kind: "solid" as const,
    positions: new Float32Array([0, 0, 0, 10, 10, 10]),
    indices: new Uint32Array([0, 1, 0]),
    faceInfo: [{ ref: `face:${id}.top`, start: 0, count: 1, type: "plane", area: 1, origin: [0, 0, 10] as [number, number, number], normal: [0, 0, 1] as [number, number, number] }],
    edges: [{ ref: `edge:${id}.e1`, points: new Float32Array() }],
    ...(color ? { color } : {}),
  });
  const snap = (): StudioSnapshot => ({
    tabId: "t",
    tabName: "Box",
    units: "mm",
    features: [],
    // The user coloured Lid blue in the Parts list; Base keeps the rebuild's red; Peg has no colour.
    ps: { variables: {}, features: {}, collections: { parts: { lid: { color: [0.12, 0.53, 0.9] } } } } as unknown as PartStudio,
    selection: [],
    names: { feature: () => undefined, order: () => 0 },
    result: { bodies: [body("base", "Base", [0.9, 0.22, 0.21, 1]), body("lid", "Lid", [0.9, 0.22, 0.21, 1]), body("peg", "Peg")], features: {}, planes: {} },
  });

  it("the model reads each part's colour by name, the user's own first", () => {
    const ctx = studioContext(snap());
    const bodies = ctx.bodies as { name: string; color?: string; color_name?: string }[];
    expect(bodies.map((b) => [b.name, b.color_name])).toEqual(expect.arrayContaining([["Base", "red"], ["Lid", "blue"], ["Peg", undefined]]));
    expect(bodies.find((b) => b.name === "Lid")?.color).toBe("#1f87e6");
    const layout = (ctx.layout as { parts: { name: string; color?: string }[] }).parts;
    expect(layout.find((p) => p.name === "Base")?.color).toBe("red");
  });

  it("a mark's face or edge names its part and colour", () => {
    expect(partOfRef(snap(), "face:lid.top")).toMatchObject({ id: "lid", name: "Lid", color_name: "blue" });
    expect(partOfRef(snap(), "edge:base.e1")).toMatchObject({ id: "base", color_name: "red" });
    expect(partOfRef(snap(), "face:nowhere")).toBeNull();
  });
});
