/** Refs by name: one answer can sketch, extrude, hollow and drill, since a call may name what an earlier one makes. */
import { describe, expect, it } from "vitest";
import { createEngine } from "./engine";
import { emptyDoc, wasmHost } from "./testing/wasmHost";
import type { Document, PartStudio, RegenView } from "./types";

const psOf = (d: Document) => Object.values(d.tabs)[0].kind as PartStudio;
const refs = (d: Document, id: string, key: string) => (psOf(d).features[id].params[key] as { v: string[] }).v;

/** A stand-in rebuild: each new-body extrude is a part with its two end faces. */
function regen(doc: Document): RegenView {
  const fs = Object.values(psOf(doc).features);
  const face = (ref: string, z: number, n: number) => ({ ref, type: "plane", area: 100, origin: [0, 0, z], normal: [0, 0, n] });
  return {
    features: Object.fromEntries(fs.map((f) => [f.id, { status: "ok" }])),
    planes: {},
    bodies: fs.filter((f) => f.kind === "extrude" && f.params.operation.v === "new").map((f) => ({ id: f.id, name: f.name, kind: "solid", faces: [face(`face:${f.id}.end`, 10, 1), face(`face:${f.id}.start`, 0, -1)], edges: [] })),
  } as unknown as RegenView;
}

const start = () => {
  const host = wasmHost(emptyDoc(), { regen });
  const engine = createEngine(host);
  const id = async (name: string, args: unknown) => {
    const r = await engine.run(name, JSON.stringify(args));
    expect(r.error).toBeUndefined();
    return String(((r.feature ?? r.sketch) as { id: string }).id);
  };
  return { host, engine, id };
};
const ring = { plane: "plane:top", name: "Ring: big", entities: [{ type: "circle", id: "o", center: [0, 0], diameter: 80 }, { type: "circle", id: "i", center: [0, 0], diameter: 74 }] };

describe("refs by name", () => {
  it("the whole outline of a sketch, its holes left open, is region:<sketch name>", async () => {
    const { host, id } = start();
    const sk = await id("create_sketch", ring);
    const ex = await id("add_extrude", { profiles: ["region:ring: BIG"], depth: 5, name: "Ring" });
    const got = refs(host.working, ex, "profiles");
    // The ring alone (its boundary and its hole), though the disc inside it has six times the area.
    expect(got).toHaveLength(1);
    expect(got[0]).toMatch(new RegExp(`^region:${sk}:.*-`));
  });

  it("separate outlines in one sketch come together: two screw holes cut in one go", async () => {
    const { host, id } = start();
    await id("create_sketch", { plane: "plane:front", name: "Screw holes", entities: [{ type: "circle", id: "a", center: [0, 35], diameter: 4.5 }, { type: "circle", id: "b", center: [0, 60], diameter: 4.5 }] });
    const ex = await id("add_extrude", { profiles: ["region:Screw holes"], depth: 5 });
    expect(refs(host.working, ex, "profiles")).toHaveLength(2);
  });

  it("faces, parts and points by the feature's name", async () => {
    const { host, id } = start();
    await id("create_sketch", ring);
    const box = await id("add_extrude", { profiles: "region:Ring: big", depth: 5, name: "Box v1.2" });
    const shell = await id("add_shell", { faces: ["face:Box v1.2.end"], thickness: 2 });
    expect(refs(host.working, shell, "faces")).toEqual([`face:${box}.end`]);
    const pts = await id("create_sketch", { plane: "face:Box v1.2.end", name: "Drill", entities: [{ type: "point", id: "h1", at: [1, 1] }, { type: "point", id: "h2", at: [9, 9] }, { type: "line", id: "l", from: [0, 0], to: [4, 0] }] });
    expect(refs(host.working, pts, "plane")).toEqual([`face:${box}.end`]);
    const all = await id("add_hole", { points: ["spoint:Drill"], diameter: 3 });
    expect(refs(host.working, all, "points")).toEqual([`spoint:${pts}:h1`, `spoint:${pts}:h2`]);
    const one = await id("add_hole", { points: ["spoint:Drill:h2"], diameter: 3 });
    expect(refs(host.working, one, "points")).toEqual([`spoint:${pts}:h2`]);
    const row = await id("add_linear_pattern", { targets: ["feature:Box v1.2"], direction: "x", count: 2, spacing: 100 });
    expect(refs(host.working, row, "targets")).toEqual([`feature:${box}`]);
    const moved = await id("add_transform", { bodies: ["body:Box v1.2"], dx: 5 });
    expect(refs(host.working, moved, "bodies")).toEqual([`body:${box}`]);
  });

  it("an exact ref stays as it is, and a name that fits two sketches is refused with the choices", async () => {
    const { host, engine, id } = start();
    const a = await id("create_sketch", ring);
    const first = await id("add_extrude", { profiles: ["region:Ring: big"], depth: 5 });
    const region = refs(host.working, first, "profiles")[0];
    const again = await id("add_extrude", { profiles: [region], depth: 5 });
    expect(refs(host.working, again, "profiles")).toEqual([region]);
    const b = await id("create_sketch", ring);
    const r = await engine.run("add_extrude", { profiles: ["region:Ring: big"], depth: 5 });
    expect(r.ok).toBe(false);
    expect(r.error).toContain(a);
    expect(r.error).toContain(b);
  });

  it("naming a sketch that was never made is an error here, not a trip to the kernel", async () => {
    const { host, engine } = start();
    const before = host.ops.length;
    const r = await engine.run("add_extrude", { profiles: ["region:Stand outline"], depth: 5 });
    expect(r).toMatchObject({ ok: false });
    expect(r.error).toMatch(/names no sketch here/);
    expect(host.ops).toHaveLength(before);
  });
});
