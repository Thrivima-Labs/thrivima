/**
 * Fix and Orient: the Transform's rotation order and its inverse, laying a
 * face flat, the fixed-part rules, and the Assistant's set_part / orient_part
 * writing undoable ops through the real gc-core.
 */
import { describe, expect, it } from "vitest";
import { createEngine } from "./engine";
import { applyM, arc, fixedParts, fromEuler, guardFixed, orientPose, poseOf, poseParams, refOwner, thenPose, toEuler, type M3 } from "./orient";
import { docApply, emptyDoc, wasmHost } from "./testing/wasmHost";
import type { Document, Op, ParamValue, PartStudio, RegenView } from "./types";

const close = (a: readonly number[], b: readonly number[], eps = 1e-9) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], -Math.log10(eps)));

describe("rotation order", () => {
  it("is X, then Y, then Z about the world axes", () => {
    // +X turned 90° about X stays; then 90° about Y goes to −Z; then 90° about Z stays −Z.
    close(applyM(fromEuler(90, 90, 90), [1, 0, 0]), [0, 0, -1]);
    // +Y: about X to +Z; about Y to +X; about Z to +Y.
    close(applyM(fromEuler(90, 90, 90), [0, 1, 0]), [0, 1, 0]);
  });

  it("decomposes and recomposes, including at the gimbal (ry = ±90°)", () => {
    const cases: [number, number, number][] = [[0, 0, 0], [30, -20, 145], [-170, 60, 10], [90, 0, -90], [12, 90, 0], [40, -90, 0], [33, 89.9999, -12], [180, 0, 0]];
    for (const [x, y, z] of cases) {
      const m = fromEuler(x, y, z);
      const back = toEuler(m);
      close(fromEuler(...back), m);
    }
    // At the gimbal the turn about Z is folded into X.
    expect(toEuler(fromEuler(20, 90, 30))[2]).toBe(0);
  });

  it("finds the shortest turn between directions, opposed ones too", () => {
    const pairs: [number[], number[]][] = [[[0, 0, 1], [0, 0, -1]], [[1, 0, 0], [0, 0, -1]], [[0, 0, -1], [0, 0, -1]], [[1, 2, 3], [-3, 1, 0.5]], [[1, 0, 0], [-1, 0, 0]]];
    for (const [a, b] of pairs) {
      const l = Math.hypot(b[0], b[1], b[2]);
      close(applyM(arc(a, b), a.map((v) => v / Math.hypot(a[0], a[1], a[2]))), b.map((v) => v / l));
    }
  });
});

describe("orientPose", () => {
  // A 10 × 20 × 30 box from (5, 5, 5).
  const box = { min: [5, 5, 5], max: [15, 25, 35] };
  const corners: number[] = [];
  for (let i = 0; i < 8; i++) corners.push(i & 1 ? 15 : 5, i & 2 ? 25 : 5, i & 4 ? 35 : 5);
  const moved = (r: M3, d: number[]) => {
    const out: number[][] = [];
    for (let k = 0; k < corners.length; k += 3) {
      const p = applyM(r, corners, k);
      out.push([p[0] + d[0], p[1] + d[1], p[2] + d[2]]);
    }
    return out;
  };

  it("turns about the part's own centre, so it stays in place", () => {
    const pose = orientPose({ turn: { axis: "x", deg: 90 } }, box);
    if (typeof pose === "string") throw new Error(pose);
    const pts = moved(pose.r, pose.d);
    const c = [0, 1, 2].map((k) => (Math.min(...pts.map((p) => p[k])) + Math.max(...pts.map((p) => p[k]))) / 2);
    close(c, [10, 15, 20]);
  });

  it("lays a face flat: it points down and the lowest point sits on Z = 0", () => {
    // The +X face, laid flat.
    const pose = orientPose({ normal: [1, 0, 0] }, box, corners);
    if (typeof pose === "string") throw new Error(pose);
    close(applyM(pose.r, [1, 0, 0]), [0, 0, -1]);
    const pts = moved(pose.r, pose.d);
    expect(Math.min(...pts.map((p) => p[2]))).toBeCloseTo(0, 9);
    // The face (x = 15) is the one at the bottom.
    for (let k = 0; k < 8; k++) if (corners[k * 3] === 15) expect(pts[k][2]).toBeCloseTo(0, 9);
    // A slanted face too: its normal ends straight down.
    const slant = orientPose({ normal: [1, 1, 1] }, box, corners);
    if (typeof slant === "string") throw new Error(slant);
    close(applyM(slant.r, [1, 1, 1].map((v) => v / Math.sqrt(3))), [0, 0, -1]);
  });

  it("writes Transform expressions that the kernel's order reproduces", () => {
    const pose = orientPose({ normal: [0, 1, 1], toward: "front" }, box);
    if (typeof pose === "string") throw new Error(pose);
    const p = poseParams(pose);
    const n = (s: string) => parseFloat(s);
    const again = poseOf({ dx: n(p.dx), dy: n(p.dy), dz: n(p.dz), rx: n(p.rx), ry: n(p.ry), rz: n(p.rz) });
    close(again.r, pose.r, 1e-6);
    close(again.d, pose.d, 1e-5);
    expect(p.rx).toMatch(/ deg$/);
    expect(p.dx).toMatch(/ mm$/);
  });

  it("merges two steps into one motion", () => {
    const a = orientPose({ turn: { axis: "z", deg: 90 } }, box) as ReturnType<typeof poseOf>;
    const b = orientPose({ turn: { axis: "x", deg: -90 } }, box) as ReturnType<typeof poseOf>;
    const both = thenPose(a, b);
    const p = [7, 8, 9];
    const step = applyM(a.r, p).map((v, k) => v + a.d[k]);
    close(applyM(both.r, p).map((v, k) => v + both.d[k]), applyM(b.r, step).map((v, k) => v + b.d[k]));
  });

  it("explains a bad request", () => {
    expect(orientPose({}, box)).toMatch(/turn or a face/);
    expect(orientPose({ normal: [0, 0, 1], toward: "sideways" }, box)).toMatch(/toward/);
  });
});

describe("fixed parts", () => {
  const refs = (v: string[]): ParamValue => ({ t: "refs", v });
  const owner = refOwner([{ id: "a", faces: [{ ref: "face:e1.top" }] }, { id: "b", faces: [{ ref: "face:e2.side" }] }]);
  const name = (id: string) => `Part ${id}`;

  it("reads fixed from the parts collection and finds a ref's part", () => {
    expect([...fixedParts({ a: { fixed: true }, b: { fixed: false }, c: null, d: { name: "x" } })]).toEqual(["a"]);
    expect(owner("face:e1.top")).toBe("a");
    expect(owner("edge:e2.side|e2.top#2")).toBe("b");
    expect(owner("vertex:e1.top|e1.x|e1.y")).toBe("a");
    expect(owner("body:z")).toBe("z");
    expect(owner("plane:top")).toBeUndefined();
  });

  it("refuses to move a fixed part, but lets it be copied", () => {
    const fixed = new Set(["a"]);
    expect(guardFixed("transform", { bodies: refs(["body:a", "body:b"]) }, fixed, owner, name)).toEqual({ error: expect.stringMatching(/Part a is fixed\. Unfix it first/) });
    expect(guardFixed("transform", { bodies: refs(["body:a"]), copy: { t: "bool", v: true } }, fixed, owner, name)).toBeNull();
    expect(guardFixed("transform", { bodies: refs(["body:b"]) }, fixed, owner, name)).toBeNull();
    expect(guardFixed("extrude", {}, fixed, owner, name)).toBeNull();
  });

  it("turns a Mate round so the fixed part stays, and says when it can't", () => {
    const params = { type: { t: "choice", v: "fastened" } as ParamValue, first: refs(["face:e2.side"]), second: refs(["face:e1.top"]) };
    expect(guardFixed("mate", params, new Set(["a"]), owner, name)).toEqual({ params: { ...params, first: refs(["face:e1.top"]), second: refs(["face:e2.side"]) } });
    // Already the right way round.
    expect(guardFixed("mate", params, new Set(["b"]), owner, name)).toBeNull();
    expect(guardFixed("mate", params, new Set(["a", "b"]), owner, name)).toEqual({ error: expect.stringMatching(/both fixed/) });
    expect(guardFixed("mate", { ...params, first: refs(["plane:top"]) }, new Set(["a"]), owner, name)).toEqual({ error: expect.stringMatching(/Part a is fixed/) });
    expect(guardFixed("mate", { ...params, type: { t: "choice", v: "width" } }, new Set(["a"]), owner, name)).toEqual({ error: expect.stringMatching(/fixed/) });
  });
});

describe("the Assistant's tools", () => {
  const psOf = (d: Document) => Object.values(d.tabs)[0].kind as PartStudio;
  // The test host has no solid kernel: a 10 mm cube from the origin, with its +X face, stands in for the rebuild.
  const regen = (): RegenView => ({
    bodies: [
      {
        id: "b1",
        name: "Part 1",
        bbox: { min: [0, 0, 0], max: [10, 10, 10] },
        faces: [{ ref: "face:ex1.px", type: "plane", normal: [1, 0, 0], origin: [10, 5, 5] }, { ref: "face:ex1.cyl", type: "cylinder" }],
        edges: [{ ref: "edge:ex1.px|ex1.top", points: [10, 0, 10, 10, 10, 10] }, { ref: "edge:ex1.nx|ex1.bot", points: [0, 0, 0, 0, 10, 0] }],
      },
    ],
    features: {},
  });

  it("set_part fixes and unfixes with one undoable op; list_bodies says so", async () => {
    const host = wasmHost(emptyDoc(), { regen });
    const e = createEngine(host);
    const before = host.working;
    expect(await e.run("set_part", { part: "Part 1", fixed: true })).toMatchObject({ ok: true, part: { id: "b1", fixed: true } });
    expect(host.ops[0]).toMatchObject({ op: "set_entry", collection: "parts", id: "b1", value: { fixed: true } });
    const r = JSON.parse((await import("@graphicad/wasm")).doc_apply(JSON.stringify(before), JSON.stringify(host.ops[0])));
    expect(docApply(r.doc as Document, r.inverse as Op).tabs).toEqual(before.tabs);
    expect(((await e.run("list_bodies", {})).parts as { fixed?: boolean }[])[0].fixed).toBe(true);

    // Fixed: orient and move are refused, nothing written.
    expect(await e.run("orient_part", { part: "b1", turn: { axis: "z", deg: 90 } })).toMatchObject({ ok: false, error: expect.stringMatching(/fixed/) });
    expect(await e.run("add_feature", { kind: "transform", params: { bodies: ["body:b1"], dx: "5 mm" } })).toMatchObject({ ok: false, error: expect.stringMatching(/Unfix it first/) });
    expect(host.ops).toHaveLength(1);

    await e.run("set_part", { part: "b1", fixed: false });
    expect(psOf(host.working).collections?.parts?.b1 ?? {}).not.toHaveProperty("fixed");
    expect(((await e.run("list_bodies", {})).parts as { fixed?: boolean }[])[0].fixed).toBeUndefined();
  });

  it("orient_part adds one Transform: a quarter turn in place, or a face laid flat", async () => {
    const host = wasmHost(emptyDoc(), { regen });
    const e = createEngine(host);
    const turned = await e.run("orient_part", { part: "Part 1", turn: { axis: "z", deg: 90 } });
    expect(turned.ok).toBe(true);
    const f1 = Object.values(psOf(host.working).features)[0];
    expect(f1.kind).toBe("transform");
    expect(f1.params).toMatchObject({ bodies: { t: "refs", v: ["body:b1"] }, rz: { t: "expr", v: "90 deg" }, dx: { t: "expr", v: "10 mm" }, dy: { t: "expr", v: "0 mm" } });

    expect(await e.run("orient_part", { part: "b1", face: "face:ex1.px" })).toMatchObject({ ok: true });
    const f2 = Object.values(psOf(host.working).features).find((f) => f.id !== f1.id)!;
    // +X down: a turn of 90° about Y; the lowest edge point (z = 10 at x = 10) lands on 0.
    expect(f2.params).toMatchObject({ ry: { t: "expr", v: "90 deg" }, dz: { t: "expr", v: "10 mm" } });

    expect(await e.run("orient_part", { part: "b1", face: "face:ex1.cyl" })).toMatchObject({ ok: false, error: expect.stringMatching(/not a planar face/) });
    expect(await e.run("orient_part", { part: "nope", turn: { axis: "x", deg: 90 } })).toMatchObject({ ok: false, error: expect.stringMatching(/No part/) });
  });
});
