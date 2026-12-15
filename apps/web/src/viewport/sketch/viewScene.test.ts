import { describe, expect, it } from "vitest";
import type { Sketch } from "../../partstudio/sketch/sketchModel";
import { definedEntities, PolylineCache, sceneOfView, type SketchView } from "./viewScene";

const TOP = { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1] } as SketchView extends never ? never : { origin: [number, number, number]; x: [number, number, number]; y: [number, number, number]; n: [number, number, number] };

const sketch: Sketch = {
  points: [
    { id: "a", x: 0, y: 0 },
    { id: "b", x: 10, y: 0 },
    { id: "o", x: 20, y: 0 },
    { id: "o2", x: 40, y: 0 },
  ],
  entities: [
    { type: "line", id: "l", p1: "a", p2: "b" },
    { type: "circle", id: "c", center: "o", r: 5 },
    { type: "circle", id: "c2", center: "o2", r: 5 },
  ],
  constraints: [{ type: "diameter", circle: "c2", d: 10 }],
};

const view = (extra: Partial<SketchView> = {}): SketchView => ({
  sketch,
  construction: new Set(),
  regions: [],
  selected: new Set(),
  selectedRegions: new Set(),
  hover: null,
  constrainedPoints: new Set(),
  preview: [],
  ...extra,
});

describe("SketchView as a C2 scene", () => {
  it("marks a passive sketch no feature uses yet as open, its curves ready", () => {
    const open = sceneOfView(view({ open: true }), TOP, false).scene;
    expect(open.open).toBe(true);
    expect(new Set(open.curves.map((c) => c.style))).toEqual(new Set(["ready"]));
    const used = sceneOfView(view(), TOP, false).scene;
    expect(used.open).toBeUndefined();
    expect(new Set(used.curves.map((c) => c.style))).toEqual(new Set(["passive"]));
    // The sketch being edited keeps its own styles.
    expect(sceneOfView(view({ open: true }), TOP, true).scene.open).toBeUndefined();
  });

  it("draws the snap marker and the origin axes as markers and overlays that are never hit", () => {
    const { scene, overlays, markers } = sceneOfView(view({ snap: { at: [3, 4], active: true }, origin: true }), TOP, true, undefined, 1);
    expect(markers.map((m) => [m.id, m.style, m.at])).toEqual([["origin", "reference", [0, 0]], ["snap", "snap-active", [3, 4]]]);
    expect(overlays.filter((o) => o.style === "axis").map((o) => o.pts)).toEqual([[[-2400, 0], [2400, 0]], [[0, -2400], [0, 2400]]]);
    expect(scene.points.some((p) => p.id === "snap" || p.id === "origin")).toBe(false);
    expect(sceneOfView(view({ snap: { at: [3, 4] } }), TOP, true).markers.map((m) => m.style)).toEqual(["snap-target"]);
    // A passive sketch shows neither.
    expect(sceneOfView(view({ snap: { at: [3, 4] }, origin: true }), TOP, false).markers).toEqual([]);
  });

  it("colours constraint state: under-defined blue, fully defined white (SK-19)", () => {
    expect([...definedEntities(sketch, new Set())]).toEqual([]);
    // Both ends determined: the line is defined; a circle also needs its size.
    expect([...definedEntities(sketch, new Set(["a", "b", "o", "o2"]))].sort()).toEqual(["c2", "l"]);
    expect([...definedEntities(sketch, new Set(), 0)].sort()).toEqual(["c", "c2", "l"]);
    const { scene } = sceneOfView(view({ constrainedPoints: new Set(["a", "b"]) }), TOP, true);
    expect(scene.curves.map((c) => [c.id, c.style])).toEqual([["l", "full"], ["c", "under"], ["c2", "under"]]);
    expect(scene.points.map((p) => p.style)).toEqual(["constrained", "constrained", "free", "free"]);
  });

  it("draws conflicts over-defined, construction dashed, and states", () => {
    const { scene } = sceneOfView(
      view({ conflicts: new Set(["l", "a"]), construction: new Set(["c"]), selected: new Set(["c2"]), hover: "b" }),
      TOP,
      true,
    );
    expect(scene.curves.map((c) => [c.id, c.style, c.state])).toEqual([
      ["l", "over", "normal"],
      ["c", "construction", "normal"],
      ["c2", "under", "selected"],
    ]);
    expect(scene.points.find((p) => p.id === "a")?.state).toBe("error");
    expect(scene.points.find((p) => p.id === "b")?.state).toBe("hover");
  });

  it("makes previews and guides overlays, and passes the plane for the sketch being edited only", () => {
    const v = view({ preview: [[[0, 0], [1, 1]]], guides: [[[0, 1], [1, 1]]], plane: { fill: true, grid: true } });
    const active = sceneOfView(v, TOP, true);
    expect(active.overlays.map((c) => c.style)).toEqual(["guide", "preview"]);
    expect(active.scene.plane).toEqual({ fill: true, grid: true });
    const passive = sceneOfView(v, TOP, false);
    expect(passive.scene.plane).toBeUndefined();
    expect(passive.scene.curves.every((c) => c.style === "passive")).toBe(true);
  });
});

describe("PolylineCache", () => {
  it("samples an entity again only when what it depends on moved", () => {
    const cache = new PolylineCache();
    const P = (cx: number) => new Map([["o", { id: "o", x: cx, y: 0 }], ["a", { id: "a", x: 0, y: 0 }], ["b", { id: "b", x: 1, y: 0 }]]);
    const circle = { type: "circle" as const, id: "c", center: "o", r: 2 };
    const line = { type: "line" as const, id: "l", p1: "a", p2: "b" };
    const c1 = cache.get(circle, P(0));
    const l1 = cache.get(line, P(0));
    cache.sweep();
    expect(cache.get(circle, P(0))).toBe(c1);
    expect(cache.get(line, P(5))).toBe(l1);
    const c2 = cache.get(circle, P(5));
    expect(c2).not.toBe(c1);
    expect(c2![0][0]).toBeCloseTo(7);
    expect(cache.get({ ...circle, r: 3 }, P(5))).not.toBe(c2);
    cache.sweep();
    // The line was not asked for in the last scene: forgotten.
    cache.sweep();
    expect(cache.size).toBe(0);
    expect(cache.get({ type: "line", id: "x", p1: "a", p2: "missing" }, P(0))).toBeNull();
  });
});
