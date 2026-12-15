/**
 * `capture_view` against a fake REST layer whose Component has a real
 * 10 × 20 × 30 mm box mesh: the Component picture as before, and an
 * Assembly drawn at its instances' solved poses (one turned 90° and moved),
 * with suppressed, hidden and linked instances left out and said so, a
 * sub-assembly expanded to its parts, and the context's tree of instances
 * then mates, as the app's Assembly tab builds it.
 */
import { inflateSync } from "node:zlib";
import { beforeAll, describe, expect, it } from "vitest";
import { withAliases } from "./aliases";
import { loadKernel } from "./kernel";
import type { Rest } from "./rest";
import { viewMcpTools } from "./viewTools";

const b64 = (a: Float32Array | Uint32Array) => Buffer.from(a.buffer).toString("base64");

function box() {
  const positions = new Float32Array(24);
  for (let i = 0; i < 8; i++) positions.set([i & 1 ? 10 : 0, i & 2 ? 20 : 0, i & 4 ? 30 : 0], i * 3);
  const indices = new Uint32Array([0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5]);
  return { id: "box", name: "Part 1", kind: "solid", positions: b64(positions), indices: b64(indices), edges: [], faces: [], mass: { volume: 6000, area: 2200, com: [5, 10, 15] } };
}

const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const TURNED = [0, -1, 0, 100, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const UP100 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 100, 0, 0, 0, 1];
const inst = (id: string, name: string, transform: number[], more: Record<string, unknown> = {}) => ({
  id, name, kind: "part", source: { document: "d1", tab: "ps", part: "box" }, transform, fixed: id === "a", suppressed: false, hidden: false, ...more,
});

const doc = {
  id: "d1", name: "Robot", units: "mm", variables: { w: "10 mm" },
  tabs: {
    ps: { id: "ps", name: "Parts", order: "a", kind: { type: "part_studio", variables: {}, features: {} } },
    asm: {
      id: "asm", name: "Assembly", order: "b",
      kind: {
        type: "assembly",
        collections: {
          instances: {
            a: inst("a", "Chassis <1>", I),
            b: inst("b", "Chassis <2>", TURNED),
            c: inst("c", "Spare", UP100, { suppressed: true }),
            h: inst("h", "Ghost", UP100, { hidden: true }),
            l: inst("l", "Motor", UP100, { source: { document: "other", version: "v1", tab: "t", part: "p" } }),
          },
          connectors: {
            ca: { id: "ca", instance: "a", origin: [0, 0, 30], x_axis: [1, 0, 0], z_axis: [0, 0, 1] },
            cb: { id: "cb", instance: "b", origin: [0, 0, 0], x_axis: [1, 0, 0], z_axis: [0, 0, -1] },
          },
          mates: { m1: { id: "m1", name: "Stack", kind: "fastened", a: "ca", b: "cb", offset: [0, 0, 0], angle_offset: 0, flip: false, limits: [], suppressed: true } },
        },
      },
    },
    top: {
      id: "top", name: "Top", order: "c",
      kind: { type: "assembly", collections: { instances: { s: { id: "s", name: "Base <1>", kind: "assembly", source: { document: "d1", tab: "asm" }, transform: UP100, fixed: true, suppressed: false, hidden: false } } } },
    },
  },
};

const rest = {
  document: async () => ({ id: "d1", name: "Robot", default_branch: "main", branches: [], role: "owner" }),
  head: async () => ({ id: "b", name: "main", seq: 1, doc }),
  versionDoc: async () => {
    throw new Error("no access");
  },
  regenerate: async (_d: string, _b: string, tab: string) => (tab === "ps" ? { tab_id: "ps", bodies: [box()], features: {} } : { tab_id: tab, bodies: [], features: {} }),
} as unknown as Rest;

const tool = withAliases(viewMcpTools(rest)[0]);
type Reply = Record<string, any>;

beforeAll(() => loadKernel());

describe("capture_view", () => {
  it("a Component, as before", async () => {
    const r = (await tool.run({ document_id: "d1" })) as Reply;
    expect(r.ok).toBe(true);
    expect(r).not.toHaveProperty("note");
    expect(r).not.toHaveProperty("assembly");
    expect(r.context.tab).toEqual({ kind: "part_studio", name: "Parts" });
    expect(r.image.media_type).toBe("image/png");
    expect(r.document).toEqual({ id: "d1", branch: "main", tab: "ps" });
  });

  it("an Assembly: its instances at their poses, the tree of instances and mates, what was not drawn", async () => {
    const r = (await tool.run({ document_id: "d1", tab: "Assembly", width: 320, height: 240, perf: true })) as Reply;
    expect(r.ok).toBe(true);
    expect(r).not.toHaveProperty("note");
    expect(r.picture).toMatchObject({ width: 320, height: 240, view: "iso" });
    expect(Buffer.from(r.image.data, "base64").subarray(1, 4).toString()).toBe("PNG");
    expect(r.document).toEqual({ id: "d1", branch: "main", tab: "asm" });
    // The two boxes: x 0…10 and 80…100 (turned), y 0…20 and 0…10, z 0…30: the camera looks at the middle.
    expect(r.context.camera.target).toEqual([50, 10, 15]);
    expect(r.context.tab).toEqual({ kind: "assembly", name: "Assembly" });
    expect(r.context.features).toEqual([
      { name: "Chassis <1>", kind: "part instance" },
      { name: "Chassis <2>", kind: "part instance" },
      { name: "Ghost", kind: "part instance", suppressed: true },
      { name: "Motor", kind: "part instance" },
      { name: "Spare", kind: "part instance", suppressed: true },
      { name: "Stack", kind: "fastened mate", suppressed: true },
    ]);
    expect(r.context.rebuild_profile).toMatchObject({ bodies: 2, triangles: 24, assembly_solve_ms: expect.any(Number) });
    expect(r.assembly.solve).toMatchObject({ status: expect.any(String), dof: expect.any(Number) });
    const byName = Object.fromEntries((r.assembly.instances as Reply[]).map((i) => [i.name, i]));
    expect(byName["Chassis <2>"]).toMatchObject({ drawn: true, parts: 1, position_mm: [100, 0, 0] });
    expect(byName.Spare).toMatchObject({ drawn: false, reason: "suppressed" });
    expect(byName.Ghost).toMatchObject({ drawn: false, reason: "hidden" });
    expect(byName.Motor).toMatchObject({ drawn: false, reason: expect.stringMatching(/another document/) });
    expect(r.assembly.not_drawn).toEqual([expect.stringMatching(/^Motor: /)]);
    expect(r.assembly.mates).toEqual([{ id: "m1", name: "Stack", kind: "fastened", suppressed: true, status: "suppressed" }]);
    expect(Object.keys(r.assembly.source_rebuild_ms)).toEqual(["Parts"]);
  });

  it("draws the solved pose, not the saved one: an active mate moves the instance", async () => {
    const asm = doc.tabs.asm.kind.collections;
    const mated = { ...doc, tabs: { ...doc.tabs, asm: { ...doc.tabs.asm, kind: { ...doc.tabs.asm.kind, collections: { ...asm, mates: { m1: { ...asm.mates.m1, suppressed: false } } } } } } };
    const t = viewMcpTools({ ...rest, head: async () => ({ id: "b", name: "main", seq: 1, doc: mated }) } as unknown as Rest)[0];
    const r = (await t.run({ document_id: "d1", tab: "Assembly" })) as Reply;
    expect(r.assembly.warnings).toBeUndefined();
    expect(r.assembly.mates[0].status).not.toBe("suppressed");
    const b = (r.assembly.instances as Reply[]).find((i) => i.name === "Chassis <2>")!;
    // Fastened onto the top of Chassis <1> (connector at z 30): no longer at its saved (100, 0, 0).
    expect(b.position_mm).not.toEqual([100, 0, 0]);
    expect(b.position_mm[2]).toBeCloseTo(30, 6);
    expect(r.context.camera.target).not.toEqual([50, 10, 15]);
  });

  it("picked instances are named in the context and drawn highlighted", async () => {
    const plain = (await tool.run({ document_id: "d1", tab: "asm", width: 160, height: 120 })) as Reply;
    const r = (await tool.run({ document_id: "d1", tab: "asm", width: 160, height: 120, refs: ["Chassis <2>", "instance:a"] })) as Reply;
    expect(r.context.picked).toEqual([
      { ref: "instance:b", label: "Chassis <2>", kind: "instance" },
      { ref: "instance:a", label: "Chassis <1>", kind: "instance" },
    ]);
    expect(r.image.data).not.toBe(plain.image.data);
  });

  it("a sub-assembly is expanded to its parts, placed by its own pose", async () => {
    const r = (await tool.run({ document_id: "d1", tab: "Top" })) as Reply;
    expect(r.ok).toBe(true);
    expect(r.assembly.instances).toEqual([expect.objectContaining({ name: "Base <1>", kind: "sub-assembly", drawn: true, parts: 2, reason: expect.stringMatching(/Motor: in another document/) })]);
    expect(r.context.camera.target).toEqual([50, 10, 115]);
    expect(r.context.features).toEqual([{ name: "Base <1>", kind: "sub-assembly" }]);
  });

  it("an empty assembly says there is nothing to draw; other tabs are refused as before", async () => {
    const empty = { ...doc, tabs: { ...doc.tabs, e: { id: "e", name: "Empty", order: "d", kind: { type: "assembly", collections: {} } }, dr: { id: "dr", name: "Sheet", order: "e", kind: { type: "drawing", collections: {} } } } };
    const t = viewMcpTools({ ...rest, head: async () => ({ id: "b", name: "main", seq: 1, doc: empty }) } as unknown as Rest)[0];
    expect(await t.run({ document_id: "d1", tab: "Empty" })).toMatchObject({ ok: true, note: expect.stringMatching(/no instances/) });
    await expect(t.run({ document_id: "d1", tab: "Sheet" })).rejects.toThrow(/drawing tab/);
  });

  it("takes studio for tab like the other Component tools", async () => {
    const r = (await tool.run({ document_id: "d1", studio: "Assembly" })) as Reply;
    expect(r.context.tab.kind).toBe("assembly");
  });

  it("draws each part in its material: the Component's, and in an assembly the BOM's first", async () => {
    // encodePng writes one IDAT with filter 0 on every row: the pixels are the inflated rows minus their filter byte.
    const pixel = (r: Reply, x: number, y: number) => {
      const png = Buffer.from(r.image.data, "base64");
      const len = png.readUInt32BE(33);
      const raw = inflateSync(png.subarray(41, 41 + len));
      const k = y * (r.picture.width * 4 + 1) + 1 + x * 4;
      return [raw[k], raw[k + 1], raw[k + 2]];
    };
    const withParts = (parts: Record<string, unknown>, bom?: Record<string, unknown>) => {
      const d = structuredClone(doc) as Reply;
      d.tabs.ps.kind.collections = { parts };
      if (bom) d.tabs.bom = { id: "bom", name: "BOM", order: "z", kind: { type: "bom", collections: { properties: bom } } };
      return viewMcpTools({ ...rest, head: async () => ({ id: "b", name: "main", seq: 1, doc: d }) } as unknown as Rest)[0];
    };
    const at = { width: 120, height: 120, view: "front", quality: "draft" };
    const grey = pixel((await tool.run({ document_id: "d1", ...at })) as Reply, 60, 60);
    expect(Math.max(...grey) - Math.min(...grey)).toBeLessThan(30);
    const brass = pixel((await withParts({ box: { material: "Brass" } }).run({ document_id: "d1", ...at })) as Reply, 60, 60);
    expect(brass[0]).toBeGreaterThan(brass[2] + 40);
    const red = pixel((await withParts({ box: { material: "ABS", color: [0.85, 0.1, 0.1] } }).run({ document_id: "d1", ...at })) as Reply, 60, 60);
    expect(red[0]).toBeGreaterThan(red[1] + 80);
    // In the assembly the BOM's material wins over the Component's colour.
    const t = withParts({ box: { material: "ABS", color: [0.85, 0.1, 0.1] } }, { "ps:box": { material: "PLA" } });
    const asm = (await t.run({ document_id: "d1", tab: "Assembly", ...at, view: "top" })) as Reply;
    // From the top, about 0.96 px/mm around x = 50: Chassis <1> (x 0…10) is drawn at x ≈ 17.
    const blue = pixel(asm, 17, 60);
    expect(blue[2]).toBeGreaterThan(blue[0] + 40);
  });

  it("a part two sub-assemblies down keeps its own material: two materials, two colours", async () => {
    // Nest › Pair holder › Pair: a green board (FR-4) from Parts and a blue bracket (PLA) from Brackets, two levels down.
    const d = structuredClone(doc) as Reply;
    d.tabs.ps.kind.collections = { parts: { box: { material: "FR-4 (PCB)" } } };
    d.tabs.ps2 = { id: "ps2", name: "Brackets", order: "f", kind: { type: "part_studio", variables: {}, features: {}, collections: { parts: { box: { material: "PLA" } } } } };
    const sub = (id: string, tab: string, transform: number[]) => ({ id, name: id, kind: "assembly", source: { document: "d1", tab }, transform, fixed: true, suppressed: false, hidden: false });
    d.tabs.pair = { id: "pair", name: "Pair", order: "g", kind: { type: "assembly", collections: { instances: {
      pa: inst("pa", "Board", I), pb: inst("pb", "Bracket", [1, 0, 0, 40, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], { source: { document: "d1", tab: "ps2", part: "box" } }),
    } } } };
    d.tabs.holder = { id: "holder", name: "Pair holder", order: "h", kind: { type: "assembly", collections: { instances: { h1: sub("pair <1>", "pair", I) } } } };
    d.tabs.nest = { id: "nest", name: "Nest", order: "i", kind: { type: "assembly", collections: { instances: { n1: sub("holder <1>", "holder", I) } } } };
    const r2 = { ...rest, head: async () => ({ id: "b", name: "main", seq: 1, doc: d }), regenerate: async (_d: string, _b: string, tab: string) => (tab === "ps" || tab === "ps2" ? { tab_id: tab, bodies: [box()], features: {} } : { tab_id: tab, bodies: [], features: {} }) } as unknown as Rest;
    const r = (await viewMcpTools(r2)[0].run({ document_id: "d1", tab: "Nest", width: 200, height: 120, view: "top", quality: "draft" })) as Reply;
    expect(r.assembly.instances).toEqual([expect.objectContaining({ name: "holder <1>", kind: "sub-assembly", drawn: true, parts: 2 })]);
    // From the top: the board at x 0…10, the bracket at x 40…50, both y 0…20; the camera looks at x 25.
    const s = (0.85 * 120) / Math.hypot(50, 20, 30);
    const at = (wx: number) => pixelOf(r, Math.round(100 + (wx - 25) * s), 60);
    const green = at(5), blue = at(45);
    expect(green[1]).toBeGreaterThan(green[0] + 30);
    expect(blue[2]).toBeGreaterThan(blue[0] + 40);
  });

  it("frames everything by default, and a subset with focus, or a sphere given by target and radius; says what it framed", async () => {
    const all = (await tool.run({ document_id: "d1", tab: "Assembly", width: 160, height: 120, quality: "draft" })) as Reply;
    expect(all.picture.framed).toEqual({ by: "all", target_mm: [50, 10, 15], radius_mm: expect.any(Number), parts: 2 });
    expect(all.context.camera.target).toEqual([50, 10, 15]);
    // Chassis <1> alone: the box x 0…10, y 0…20, z 0…30; a name that matches nothing is said.
    const one = (await tool.run({ document_id: "d1", tab: "Assembly", width: 160, height: 120, quality: "draft", focus: ["chassis <1>", "Wing"] })) as Reply;
    expect(one.picture.framed).toEqual({ by: "meshes", target_mm: [5, 10, 15], radius_mm: 18.708, parts: 1, focus: ["chassis <1>", "Wing"], unmatched: ["Wing"] });
    expect(one.context.camera.target).toEqual([5, 10, 15]);
    expect(one.picture.width).toBe(160);
    // "!" leaves a match out of the fit; a prefix with *.
    const minus = (await tool.run({ document_id: "d1", tab: "Assembly", width: 160, height: 120, quality: "draft", focus: ["!Chassis <2>"] })) as Reply;
    expect(minus.picture.framed.target_mm).toEqual([5, 10, 15]);
    const star = (await tool.run({ document_id: "d1", tab: "Assembly", width: 160, height: 120, quality: "draft", focus: ["chass*"] })) as Reply;
    expect(star.picture.framed).toMatchObject({ by: "meshes", parts: 2 });
    // Focus that names nothing fits everything, and says so.
    const none = (await tool.run({ document_id: "d1", tab: "Assembly", width: 160, height: 120, quality: "draft", focus: ["Wing"] })) as Reply;
    expect(none.picture.framed).toMatchObject({ by: "all", parts: 2, unmatched: ["Wing"], note: expect.stringMatching(/none of the drawn parts/) });
    // Through a sub-assembly: the child's name on the path picks it.
    const sub = (await tool.run({ document_id: "d1", tab: "Top", width: 160, height: 120, quality: "draft", focus: ["Base <1>/Chassis <2>"] })) as Reply;
    expect(sub.picture.framed).toMatchObject({ by: "meshes", parts: 1, target_mm: [90, 5, 115] });
    // Explicit sphere.
    const t = (await tool.run({ document_id: "d1", tab: "Assembly", width: 160, height: 120, quality: "draft", target: [0, 0, 0], radius: 500 })) as Reply;
    expect(t.picture.framed).toEqual({ by: "target", target_mm: [0, 0, 0], radius_mm: 500, parts: 2 });
    // A Component frames by body name.
    const ps = (await tool.run({ document_id: "d1", width: 160, height: 120, quality: "draft", focus: ["Part 1"] })) as Reply;
    expect(ps.picture.framed).toMatchObject({ by: "meshes", parts: 1, target_mm: [5, 10, 15] });
    const schema = (viewMcpTools(rest)[0].parameters as Reply).properties;
    expect(Object.keys(schema)).toEqual(expect.arrayContaining(["focus", "target", "radius"]));
  });

  it("takes quality, perspective and fov, and says what it drew", async () => {
    const r = (await tool.run({ document_id: "d1", width: 160, height: 120, quality: "hero", perspective: true, fov: 40 })) as Reply;
    expect(r.picture).toMatchObject({ width: 160, height: 120, quality: "hero", projection: "perspective", fov: 40, render_ms: expect.any(Number) });
    expect(r.context.camera.projection).toBe("perspective");
    const d = (await tool.run({ document_id: "d1", width: 160, height: 120 })) as Reply;
    expect(d.picture).toMatchObject({ quality: "standard", projection: "orthographic" });
    // The schema refuses other values (the server validates); the renderer itself falls back to standard.
    expect((viewMcpTools(rest)[0].parameters as Reply).properties.quality.enum).toEqual(["draft", "standard", "hero"]);
  });
});

/** encodePng writes one IDAT with filter 0 on every row: the pixels are the inflated rows minus their filter byte. */
function pixelOf(r: Reply, x: number, y: number) {
  const png = Buffer.from(r.image.data, "base64");
  const len = png.readUInt32BE(33);
  const raw = inflateSync(png.subarray(41, 41 + len));
  const k = y * (r.picture.width * 4 + 1) + 1 + x * 4;
  return [raw[k], raw[k + 1], raw[k + 2]];
}
