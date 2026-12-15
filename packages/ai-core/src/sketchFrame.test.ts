/**
 * Sketches the tools make on faces and Plane features use the projected
 * world origin as (0, 0), like the sketcher's (arm report F4); older
 * sketches keep the face's centroid.
 */
import { describe, expect, it } from "vitest";
import { createEngine } from "./engine";
import { projectedOriginFrame, sketchFrameOn, toSketchXY, usesProjectedOrigin } from "./sketchFrame";
import { wasmHost } from "./testing/wasmHost";
import type { Document, Frame, PartStudio, RegenView, Vec3 } from "./types";

const psOf = (d: Document): PartStudio => {
  const t = Object.values(d.tabs)[0];
  if (t.kind.type !== "part_studio") throw new Error("not a component");
  return t.kind;
};

/** A side face (+X) of a box whose centroid is off the world origin. */
const SIDE: Frame = { origin: [10, 5, 7], x: [0, 1, 0], y: [0, 0, 1], n: [1, 0, 0] };
/** A top face (+Z) centred at (30, 20, 5). */
const TOP: Frame = { origin: [30, 20, 5], x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1] };

describe("frame helpers", () => {
  it("projects the world origin onto the plane and keeps the axes", () => {
    expect(projectedOriginFrame(SIDE)).toEqual({ ...SIDE, origin: [10, 0, 0] });
    expect(projectedOriginFrame(TOP).origin).toEqual([0, 0, 5]);
  });
  it("applies only to faces and Plane features that ask for it", () => {
    expect(sketchFrameOn("face:e1.end", TOP, true)?.origin).toEqual([0, 0, 5]);
    expect(sketchFrameOn("feature:pl1", TOP, true)?.origin).toEqual([0, 0, 5]);
    expect(sketchFrameOn("face:e1.end", TOP, false)).toBe(TOP);
    expect(sketchFrameOn("plane:top", TOP, true)).toBe(TOP);
    expect(sketchFrameOn("face:e1.end", undefined, true)).toBeUndefined();
  });
  it("reads a world point in sketch coordinates", () => {
    expect(toSketchXY(projectedOriginFrame(TOP), [30, 20, 5])).toEqual([30, 20]);
    expect(toSketchXY(projectedOriginFrame(SIDE), [10, 5, 7])).toEqual([5, 7]);
  });
  it("reads the stored origin rule", () => {
    expect(usesProjectedOrigin({ params: { origin: { t: "choice", v: "projected" } } })).toBe(true);
    expect(usesProjectedOrigin({ params: {} })).toBe(false);
  });
});

describe("create_sketch on a face", () => {
  const regen = (): RegenView => ({
    bodies: [
      {
        id: "b1",
        faces: [
          { ref: "face:e1.end", type: "plane", area: 400, normal: [0, 0, 1], origin: TOP.origin },
          { ref: "face:e1.side", type: "plane", area: 100, normal: [1, 0, 0], origin: SIDE.origin },
        ],
        edges: [],
      },
    ],
    features: {},
    planes: { "face:e1.end": TOP, "face:e1.side": SIDE },
  });

  it("stores origin: projected, and reports world positions from the projected origin", async () => {
    const host = wasmHost(undefined, { regen });
    const e = createEngine(host);
    const r = await e.run("create_sketch", { plane: "face:e1.side", name: "On side", entities: [{ type: "point", id: "p", at: [1, 2], fixed: true }] });
    expect(r.ok).toBe(true);
    const f = psOf(host.working).features[(r.sketch as { id: string }).id];
    expect(f.params.origin).toEqual({ t: "choice", v: "projected" });
    expect((r.sketch as { frame: { origin: Vec3 } }).frame.origin).toEqual([10, 0, 0]);
    expect((r.points as { world_mm?: number[] }[])[0].world_mm).toEqual([10, 1, 2]);
    const got = await e.run("get_feature", { feature: "On side" });
    expect(got.origin).toBe("projected world origin");
  });

  it("find_faces says where a face's centre lands in a sketch on it", async () => {
    const host = wasmHost(undefined, { regen });
    const e = createEngine(host);
    const r = await e.run("find_faces", { facing: "+Z" });
    expect((r.faces as { ref: string; sketch_center?: number[] }[]).find((f) => f.ref === "face:e1.end")?.sketch_center).toEqual([30, 20]);
  });

  it("keeps an older sketch's face-centre origin when it is edited", async () => {
    const host = wasmHost(undefined, { regen });
    // The face exists before the sketch: a stand-in for the extrude that made it.
    host.regenUpTo = async () => regen();
    const e = createEngine(host);
    expect((await e.run("create_sketch", { plane: "top", name: "Base", entities: [{ type: "point", id: "b", at: [0, 0], fixed: true }] })).ok).toBe(true);
    const r = await e.run("create_sketch", { plane: "face:e1.end", name: "Old", entities: [{ type: "point", id: "p", at: [1, 2], fixed: true }] });
    const id = (r.sketch as { id: string }).id;
    // As a sketch made before R5 stores it: no origin parameter.
    const ps = psOf(host.working);
    const { origin: _o, ...params } = ps.features[id].params;
    void _o;
    ps.features[id] = { ...ps.features[id], params };
    const ed = await e.run("edit_sketch", { sketch: "Old", add_entities: [{ type: "point", id: "q", at: [3, 4], fixed: true }] });
    expect(ed.ok).toBe(true);
    expect(psOf(host.working).features[id].params.origin).toBeUndefined();
    const q = (ed.points as { ref: string; world_mm?: number[] }[]).find((p) => p.ref.endsWith(":q"));
    expect(q?.world_mm).toEqual([33, 24, 5]);
    expect((await e.run("get_feature", { feature: "Old" })).origin).toBe("face centre");
  });
});
