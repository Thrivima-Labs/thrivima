import * as THREE from "three";
import type { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CadNavigation } from "../navigation";
import type { PickableSource, PickQuery } from "../pickables";
import { useFileTokens } from "../testing";
import { setTokenBlocks } from "../theme";
import type { OverlayContext, PickKind } from "../types";
import { ACTIVE_GROUP_ORDER, PASSIVE_GROUP_ORDER, SketchLayer } from "./SketchLayer";
import type { SketchScene } from "./types";
import type { SketchView } from "./viewScene";

// Colours come from the token stylesheets, as in the app.
beforeAll(useFileTokens);
afterAll(() => setTokenBlocks(null));

const TOP = { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1] } as SketchScene["frame"];

function fakeContext(extra: Partial<OverlayContext> = {}): OverlayContext & { renders: number } {
  const ctx = {
    renders: 0,
    scene: new THREE.Scene(),
    camera: () => new THREE.PerspectiveCamera(),
    dom: {} as HTMLElement,
    render: () => {
      ctx.renders++;
    },
    worldPerPixel: () => 0.1,
    nav: { radius: 100 } as CadNavigation,
    project: () => ({ x: 0, y: 0, visible: true }),
    onCameraChange: () => () => undefined,
    createSketchLayer: () => {
      throw new Error("not used");
    },
    ...extra,
  };
  return ctx;
}

const square = (s: number): [number, number][] => [[-s, -s], [s, -s], [s, s], [-s, s], [-s, -s]];

const scene = (extra: Partial<SketchScene> = {}): SketchScene => ({
  frame: TOP,
  active: true,
  curves: [
    { id: "l1", pts: [[0, 0], [10, 0]], style: "full" },
    { id: "l2", pts: [[10, 0], [10, 10]], style: "full" },
    { id: "c1", pts: [[0, 0], [0, 10]], style: "construction" },
    { id: "l3", pts: [[0, 10], [10, 10]], style: "under", state: "selected" },
  ],
  points: [
    { id: "p1", at: [0, 0], style: "constrained" },
    { id: "p2", at: [10, 0], style: "free" },
    { id: "snap", at: [5, 5], style: "snap-target" },
  ],
  regions: [
    { id: "outer", outer: square(20), holes: [square(2)] },
    { id: "inner", outer: [[5, 5], [15, 5], [15, 15], [5, 15], [5, 5]], holes: [], state: "hover" },
  ],
  ...extra,
});

const lines = (layer: SketchLayer) => layer.group.children.filter((o): o is LineSegments2 => (o as LineSegments2).isLineSegments2 === true);
const shown = (layer: SketchLayer) => lines(layer).filter((l) => l.visible);
const hex = (c: THREE.Color) => c.getHexString(THREE.SRGBColorSpace);
const byColor = (layer: SketchLayer, h: string) => shown(layer).filter((l) => hex(l.material.color) === h && l.renderOrder >= 10);

describe("SketchLayer.render", () => {
  it("draws one batch per look, with halos under the sketch being edited", () => {
    const layer = new SketchLayer(fakeContext(), TOP, "dark");
    layer.render(scene());
    const st = layer.stats();
    // The two "full" curves share a batch; construction (dashed) and the selected curve get their own.
    expect(st.batches).toBe(3);
    expect(st.segments).toBe(4);
    const full = byColor(layer, "e6eaf0");
    expect(full).toHaveLength(1);
    expect(full[0].material.linewidth).toBe(2);
    expect(full[0].geometry.instanceCount).toBe(2);
    const dashed = shown(layer).filter((l) => l.material.dashed && l.renderOrder >= 10);
    expect(dashed).toHaveLength(1);
    expect(hex(dashed[0].material.color)).toBe("8b95a5");
    // Each batch has a halo 2 px wider, under every line (renderOrder 3 < 10); the selected one glows 8 px wider.
    const halos = shown(layer).filter((l) => l.renderOrder === 3);
    expect(halos).toHaveLength(3);
    expect(halos.map((h) => h.material.linewidth).sort((a, b) => a - b)).toEqual([3.25, 4, 11]);
    // One draw for all points (the snap ring included) and one for all regions.
    expect(st.points).toBe(3);
    expect(st.regionTriangles).toBeGreaterThan(0);
    expect(layer.group.renderOrder).toBe(ACTIVE_GROUP_ORDER);
  });

  it("answers hit tests from the scene: points, then curves, then the smallest region", () => {
    const layer = new SketchLayer(fakeContext(), TOP, "dark");
    layer.render(scene());
    expect(layer.hitTest([10.3, 0.2])).toEqual({ kind: "point", id: "p2" });
    expect(layer.hitTest([5, 0.3])).toEqual({ kind: "entity", id: "l1" });
    expect(layer.hitTest([12, 12], { regions: true })).toEqual({ kind: "region", id: "inner" });
    expect(layer.hitTest([15, -15], { regions: true })).toEqual({ kind: "region", id: "outer" });
    // A hole is not part of its region (1.5 from l1: past the 12 px curve reach at 0.1 mm/px).
    expect(layer.hitTest([0.5, -1.5], { regions: true })).toBeNull();
    // Curves reach 12 px, the whole way (no 0.8 factor): 1.1 mm at 0.1 mm/px is a hit, 1.3 is not.
    expect(layer.hitTest([5, 1.1])).toEqual({ kind: "entity", id: "l1" });
    expect(layer.hitTest([5, 1.3])).toBeNull();
    expect(layer.hitTest([30, 30], { regions: true })).toBeNull();
    expect(layer.hitTest([15, -15])).toBeNull();
    expect(layer.polyline("l2")).toEqual([[10, 0], [10, 10]]);
  });

  it("never hits previews, guides or snap markers", () => {
    const layer = new SketchLayer(fakeContext(), TOP, "dark");
    layer.render(
      scene({
        curves: [
          { id: "preview:0", pts: [[0, 0], [10, 0]], style: "preview" },
          { id: "guide:0", pts: [[0, 5], [10, 5]], style: "guide" },
        ],
        points: [{ id: "snap", at: [5, 5], style: "snap-target" }],
        regions: [],
      }),
    );
    expect(layer.hitTest([5, 0])).toBeNull();
    expect(layer.hitTest([5, 5])).toBeNull();
    expect(layer.polyline("preview:0")).toBeUndefined();
  });

  it("recolours from the theme getter without touching geometry", () => {
    let theme: "dark" | "light" = "dark";
    const layer = new SketchLayer(fakeContext(), TOP, () => theme);
    layer.render(scene({ curves: [{ id: "l1", pts: [[0, 0], [1, 0]], style: "full" }], points: [], regions: [] }));
    const line = byColor(layer, "e6eaf0")[0];
    const geometry = line.geometry;
    theme = "light";
    layer.refresh();
    // --sk-full in each theme, on the same batch and buffer.
    expect(hex(line.material.color)).toBe("111827");
    expect(line.geometry).toBe(geometry);
  });

  it("draws selection in the amber selection token and keeps sketch colours out of tone mapping", () => {
    const layer = new SketchLayer(fakeContext(), TOP, "dark");
    layer.render(scene());
    const selected = byColor(layer, "ff9f1a");
    expect(selected).toHaveLength(1);
    expect(selected[0].material.linewidth).toBe(3);
    layer.group.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | undefined;
      if (m) expect(m.toneMapped).toBe(false);
    });
  });

  it("keeps a preview apart from committed and selected geometry", () => {
    const layer = new SketchLayer(fakeContext(), TOP, "dark");
    layer.render(
      scene({
        curves: [
          { id: "l1", pts: [[0, 0], [10, 0]], style: "under" },
          { id: "l2", pts: [[0, 5], [10, 5]], style: "under", state: "selected" },
          { id: "preview:0", pts: [[0, 9], [10, 9]], style: "preview" },
        ],
        points: [],
        regions: [],
      }),
    );
    const blue = byColor(layer, "6ea8ff");
    expect(blue).toHaveLength(2);
    const [committed, preview] = [...blue].sort((a, b) => b.material.linewidth - a.material.linewidth);
    expect(committed.material.linewidth).toBe(2);
    expect(committed.material.opacity).toBe(1);
    expect(preview.material.linewidth).toBe(1.5);
    expect(preview.material.opacity).toBe(0.85);
    // No halo under the preview: it never looks committed.
    expect(shown(layer).filter((l) => l.renderOrder === 3).map((l) => l.material.linewidth).sort((a, b) => a - b)).toEqual([4, 11]);
  });

  it("keeps its buffers while the topology stays the same (a drag)", () => {
    const layer = new SketchLayer(fakeContext(), TOP, "dark");
    const at = (x: number): SketchScene => scene({ curves: [{ id: "c", pts: Array.from({ length: 97 }, (_, k) => [x + Math.cos(k / 15), Math.sin(k / 15)] as [number, number]), style: "under" }], points: [], regions: [] });
    layer.render(at(0));
    const line = byColor(layer, "6ea8ff")[0];
    const geometry = line.geometry;
    const children = layer.group.children.length;
    for (let i = 1; i < 20; i++) layer.render(at(i));
    expect(line.geometry).toBe(geometry);
    expect(layer.group.children.length).toBe(children);
    expect(line.geometry.instanceCount).toBe(96);
  });

  it("moves to the scene's frame", () => {
    const layer = new SketchLayer(fakeContext(), TOP, "dark");
    const front = { origin: [0, 0, 5], x: [1, 0, 0], y: [0, 0, 1], n: [0, -1, 0] } as SketchScene["frame"];
    layer.render(scene({ frame: front }));
    expect(layer.frame).toBe(front);
    expect(new THREE.Vector3().setFromMatrixPosition(layer.group.matrix).toArray()).toEqual([0, 0, 5]);
  });

  it("draws the plane, its grid and the veil for the sketch being edited only", () => {
    const layer = new SketchLayer(fakeContext(), TOP, "dark");
    layer.render(scene());
    expect(layer.stats().plane).toBeNull();
    expect(layer.gridSpacing()).toBeNull();
    layer.render(scene({ plane: { fill: true, grid: true } }));
    expect(layer.stats().plane).toEqual({ grid: true, veil: true, fill: true, axes: { x: true, y: true } });
    // 0.1 mm per px: 1 mm cells are 10 px but only fading in; the 10 mm lines are the ones drawn.
    expect(layer.gridSpacing()).toBe(10);
    layer.render(scene({ plane: { fill: false, grid: false, dimModel: false } }));
    expect(layer.stats().plane).toMatchObject({ grid: false, veil: false, fill: false });
    // A passive scene never draws the plane.
    layer.render(scene({ active: false, plane: { fill: true, grid: true } }));
    expect(layer.stats().plane).toMatchObject({ grid: false, veil: false, fill: false });
  });

  it("leaves out an axis the sketcher highlights itself, and draws it again after", () => {
    const layer = new SketchLayer(fakeContext(), TOP, "dark");
    layer.render(scene({ plane: { fill: true, grid: true, axes: { x: false, y: true } } }));
    expect(layer.stats().plane?.axes).toEqual({ x: false, y: true });
    layer.render(scene({ plane: { fill: true, grid: true } }));
    expect(layer.stats().plane?.axes).toEqual({ x: true, y: true });
  });

  it("honours a fixed grid spacing and a line weight", () => {
    const layer = new SketchLayer(fakeContext(), TOP, "dark");
    layer.render(scene({ plane: { fill: true, grid: true }, gridSpacing: 2.5 }));
    // 0.1 mm per px: 2.5 mm cells are 25 px, drawn as set.
    expect(layer.gridSpacing()).toBe(2.5);
    layer.render(scene({ plane: { fill: true, grid: true }, lineWeight: 2 }));
    expect(layer.gridSpacing()).toBe(10);
    const full = byColor(layer, "e6eaf0");
    expect(full[0].material.linewidth).toBe(4);
    layer.render(scene({ plane: { fill: true, grid: true } }));
    expect(byColor(layer, "e6eaf0")[0].material.linewidth).toBe(2);
  });

  it("leaves the scene and reports disposal", () => {
    const ctx = fakeContext();
    const layer = new SketchLayer(ctx, TOP, "dark");
    layer.render(scene({ plane: { fill: true, grid: true } }));
    expect(ctx.scene.children).toContain(layer.group);
    layer.dispose();
    expect(layer.disposed).toBe(true);
    expect(ctx.scene.children).not.toContain(layer.group);
    expect(layer.group.children).toHaveLength(0);
  });
});

describe("passive sketches", () => {
  it("are depth-tested, thin, dimmed, with a faint dashed hidden part, and no corner points", () => {
    const layer = new SketchLayer(fakeContext(), TOP, "dark", "f1");
    layer.render(scene({ active: false }));
    expect(layer.group.renderOrder).toBe(PASSIVE_GROUP_ORDER);
    const visible = shown(layer).filter((l) => l.material.depthFunc !== THREE.GreaterDepth);
    for (const l of visible) {
      expect(l.material.depthTest).toBe(true);
      expect(l.material.polygonOffset).toBe(true);
      expect(l.material.polygonOffsetFactor).toBeLessThan(0);
    }
    const full = byColor(layer, "e6eaf0").filter((l) => l.material.depthFunc !== THREE.GreaterDepth);
    expect(full[0].material.linewidth).toBe(1.25);
    expect(full[0].material.opacity).toBeCloseTo(0.6);
    // The hidden pass: where a solid is in front, dashed and faint.
    const hidden = shown(layer).filter((l) => l.material.depthFunc === THREE.GreaterDepth);
    expect(hidden.length).toBeGreaterThan(0);
    for (const h of hidden) {
      const twin = visible.find((l) => l.geometry === h.geometry && l.renderOrder >= 10)!;
      expect(h.material.dashed).toBe(true);
      expect(h.material.opacity).toBeCloseTo(twin.material.opacity * 0.2);
    }
    // Halos, dimmed with their curves.
    const halos = shown(layer).filter((l) => l.renderOrder === 3);
    expect(halos.length).toBeGreaterThan(0);
    for (const h of halos) {
      const twin = visible.find((l) => l.geometry === h.geometry && l.renderOrder >= 10)!;
      // --select-halo is 60 % in Graphite; a selected curve's halo is its own colour's glow, at 30 %.
      const glow = hex(h.material.color) === hex(twin.material.color);
      expect(h.material.opacity).toBeCloseTo((glow ? 0.3 : 0.6) * twin.material.opacity);
    }
    // Corners (curve ends) are not marked; the hovered region is the only fill.
    const st = layer.stats();
    expect(st.points).toBe(1);
    expect(st.regionTriangles).toBe(2);
  });

  it("fill every closed region of a sketch no feature uses yet (open)", () => {
    const layer = new SketchLayer(fakeContext(), TOP, "dark", "f1");
    layer.render(scene({ active: false }));
    const usedFill = layer.stats().regionTriangles;
    layer.render(scene({ active: false, open: true }));
    // The hovered region as before, plus the outer one (a square with a square hole: 8 triangles).
    expect(layer.stats().regionTriangles).toBe(usedFill + 8);
  });

  it("show standalone and highlighted points", () => {
    const layer = new SketchLayer(fakeContext(), TOP, "dark", "f1");
    layer.render({
      frame: TOP,
      active: false,
      curves: [{ id: "l", pts: [[0, 0], [10, 0]], style: "passive" }],
      points: [
        { id: "a", at: [0, 0], style: "constrained" },
        { id: "b", at: [10, 0], style: "constrained", state: "hover" },
        { id: "centre", at: [5, 5], style: "constrained" },
      ],
      regions: [],
    });
    expect(layer.stats().points).toBe(2);
  });

  it("from update(): a feature id makes a layer passive", () => {
    const view: SketchView = {
      sketch: {
        points: [{ id: "a", x: 0, y: 0 }, { id: "b", x: 10, y: 0 }, { id: "c", x: 10, y: 10 }],
        entities: [{ type: "line", id: "l1", p1: "a", p2: "b" }, { type: "line", id: "l2", p1: "b", p2: "c" }],
        constraints: [],
      },
      construction: new Set(),
      regions: [],
      selected: new Set(),
      selectedRegions: new Set(),
      hover: null,
      constrainedPoints: new Set(["a", "b", "c"]),
      preview: [],
      plane: { fill: true, grid: true },
    };
    const passive = new SketchLayer(fakeContext(), TOP, "dark", "f1");
    passive.update(view);
    expect(passive.stats().passive).toBe(true);
    expect(passive.stats().points).toBe(0);
    expect(passive.stats().plane).toBeNull();
    const active = new SketchLayer(fakeContext(), TOP, "dark");
    active.update(view);
    expect(active.stats().passive).toBe(false);
    expect(active.stats().points).toBe(3);
    expect(active.stats().plane).toMatchObject({ grid: true, veil: true, fill: true });
  });

  it("register with the view's ray cast and answer picks with sketch refs", () => {
    const sources: PickableSource[] = [];
    const ctx = fakeContext({
      addPickable: (s) => {
        sources.push(s);
        return () => sources.splice(sources.indexOf(s), 1);
      },
    });
    const layer = new SketchLayer(ctx, TOP, "dark", "f1");
    expect(sources).toEqual([layer]);
    expect(layer.pickEnabled()).toBe(false);
    layer.render(scene({ active: false }));
    expect(layer.pickEnabled()).toBe(true);

    // Looking straight down at Top from z = 100; screen = plane coordinates × 10 px, origin at (500, 500).
    const query = (x: number, y: number, kinds: PickKind[] = ["sketch-point", "sketch-curve", "sketch-region"]): PickQuery => ({
      ray: new THREE.Ray(new THREE.Vector3(x, y, 100), new THREE.Vector3(0, 0, -1)),
      camera: new THREE.PerspectiveCamera(),
      pointer: { x: 500 + x * 10, y: 500 - y * 10 },
      tolerancePx: 6,
      kinds: new Set(kinds),
      toScreen: (p) => ({ x: 500 + p.x * 10, y: 500 - p.y * 10, visible: true }),
    });
    const refs = (x: number, y: number, kinds?: PickKind[]) => layer.pick(query(x, y, kinds)).map((h) => h.ref).sort();
    expect(refs(10, 0.2)).toEqual(["region:f1:outer", "sline:f1:l1", "sline:f1:l2", "spoint:f1:p2"]);
    expect(refs(12, 12)).toEqual(["region:f1:inner"]);
    expect(refs(10, 0.2, ["sketch-curve"])).toEqual(["sline:f1:l1", "sline:f1:l2"]);
    const region = layer.pick(query(12, 12))[0];
    expect(region.kind).toBe("sketch-region");
    expect(region.depth).toBeCloseTo(100);
    expect(region.feature).toBe("f1");
    expect(region.normal).toEqual([0, 0, 1]);
    // Box selection in screen space: the window holds l1 (y = 500) and both its points.
    const box = layer.boxSelect({
      rect: { left: 490, top: 495, right: 610, bottom: 505 },
      mode: "window",
      camera: new THREE.PerspectiveCamera(),
      kinds: new Set(["sketch-point", "sketch-curve", "sketch-region"]),
      toScreen: (p) => ({ x: 500 + p.x * 10, y: 500 - p.y * 10, visible: true }),
    });
    expect(box.sort()).toEqual(["sline:f1:l1", "spoint:f1:p1", "spoint:f1:p2"]);

    // Thin sketched curves take the wider sketch reach when the view gives one (12 px against 6 for edges).
    const wide = (x: number, y: number) => layer.pick({ ...query(x, y, ["sketch-curve", "sketch-point"]), sketchTolerancePx: 12 }).map((h) => h.ref).sort();
    expect(refs(5, 0.9, ["sketch-curve"])).toEqual([]);
    expect(wide(5, 0.9)).toEqual(["sline:f1:l1"]);
    expect(wide(5, 1.3)).toEqual([]);
    // Points keep a little less (10 px of the 12): 1.1 mm from p2 is the line l2's, not the point's.
    expect(wide(11.1, 0.2)).not.toContain("spoint:f1:p2");
    expect(wide(10.9, 0.2)).toContain("spoint:f1:p2");

    layer.dispose();
    expect(sources).toEqual([]);
  });

  it("ghosts on demand: what a solid hides reads clearly, and back to faint after", () => {
    const layer = new SketchLayer(fakeContext(), TOP, "dark", "f1");
    layer.render(scene({ active: false }));
    const hiddenPasses = () => layer.group.children.filter((o) => (o as LineSegments2).isLineSegments2 && (o as LineSegments2).material.dashed && (o as LineSegments2).material.depthFunc === THREE.GreaterDepth) as LineSegments2[];
    const faint = hiddenPasses().map((l) => l.material.opacity);
    expect(faint.length).toBeGreaterThan(0);
    layer.setGhost(true);
    expect(layer.ghost).toBe(true);
    const ghosted = hiddenPasses().map((l) => l.material.opacity);
    ghosted.forEach((o, i) => expect(o).toBeGreaterThan(faint[i] * 3));
    layer.setGhost(false);
    expect(hiddenPasses().map((l) => l.material.opacity)).toEqual(faint);
    layer.dispose();
  });
});

describe("the world grid", () => {
  it("is told when a sketch being edited draws its own grid", async () => {
    const { sketchGridShown } = await import("./SketchLayer");
    const ctx = fakeContext();
    const layer = new SketchLayer(ctx, TOP, "dark");
    layer.render(scene());
    expect(sketchGridShown(ctx.scene)).toBe(false);
    layer.render(scene({ plane: { fill: true, grid: true } }));
    expect(sketchGridShown(ctx.scene)).toBe(true);
    layer.dispose();
    expect(sketchGridShown(ctx.scene)).toBe(false);
  });

  it("is told while a sketch is being edited, so its axis lines step aside", async () => {
    const { sketchEditedIn } = await import("./SketchLayer");
    const ctx = fakeContext();
    const passive = new SketchLayer(ctx, TOP, "dark", "sk1");
    passive.render(scene({ active: false }));
    expect(sketchEditedIn(ctx.scene)).toBe(false);
    const layer = new SketchLayer(ctx, TOP, "dark");
    expect(sketchEditedIn(ctx.scene)).toBe(false);
    // With its own grid off, the sketch still draws its axes.
    layer.render(scene({ plane: { fill: true, grid: false } }));
    expect(sketchEditedIn(ctx.scene)).toBe(true);
    layer.dispose();
    expect(sketchEditedIn(ctx.scene)).toBe(false);
  });
});
