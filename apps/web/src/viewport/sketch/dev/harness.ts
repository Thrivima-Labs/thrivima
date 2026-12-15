/**
 * Dev-only sketch-rendering harness (S1b, plan §3.11). Nothing in the app
 * imports it, so it is never bundled; e2e and visual scripts load it from
 * the Vite dev server:
 *
 *   await page.evaluate(async (o) => {
 *     const h = await import("/src/viewport/sketch/dev/harness.ts");
 *     await h.mount(document.body, o);
 *   }, { setup: "face", theme: "dark" });
 *
 * It mounts S1's viewport harness (a real <Viewport>, so what it shows is
 * what the app draws) with the plate (100 x 60 x 16 mm, a 24 mm hole) or no
 * model, and draws sketches through the same API the Sketcher and the Part
 * Component use: `createSketchLayer` + `update(view)` or `render(scene)`.
 *
 * Setups:
 * - "face": the sketch being edited on the plate's top face, seen head-on;
 * - "top": the same sketch on Top with no model;
 * - "front": a sketch on the Front plane through the plate;
 * - "passive": the plate in Iso with three finished sketches (top face,
 *   Front plane through the plate, Top under it);
 * - "states": every curve, point and region look side by side on Top.
 */
import * as THREE from "three";
import { mount as mountViewport } from "../../dev/harness";
import { rendererOf } from "../../renderer";
import type { PickQuery } from "../../pickables";
import type { OverlayContext, PickKind, Vec3 } from "../../types";
import type { Region, Sketch } from "../../../partstudio/sketch/sketchModel";
import { SketchLayer, sketchLayerOf } from "../SketchLayer";
import type { Frame, SketchCurve, SketchPoint, SketchRegion, SketchScene } from "../types";
import type { SketchView } from "../viewScene";

export type Setup = "face" | "top" | "front" | "passive" | "states" | "empty";

export interface SketchHarnessOptions {
  setup: Setup;
  theme?: "dark" | "light";
  /** Margin around the view, CSS px. */
  inset?: number;
  /** Draw the active sketch through `render(scene)` (C2) instead of `update(view)`. */
  c2?: boolean;
  /** Draw the plane, grid and veil for the sketch being edited (default true). */
  plane?: boolean;
}

const v3 = (x: number, y: number, z: number): [number, number, number] => [x, y, z];
export const FRAMES: Record<"face" | "top" | "front", Frame> = {
  face: { origin: v3(0, 0, 16), x: v3(1, 0, 0), y: v3(0, 1, 0), n: v3(0, 0, 1) },
  top: { origin: v3(0, 0, 0), x: v3(1, 0, 0), y: v3(0, 1, 0), n: v3(0, 0, 1) },
  front: { origin: v3(0, 0, 0), x: v3(1, 0, 0), y: v3(0, 0, 1), n: v3(0, -1, 0) },
};

// ------------------------------------------------------------------ sketches

/** A rectangle with a circle in it, half dimensioned: bottom and left defined, the rest free. */
export function demoSketch(): { sketch: Sketch; constrained: Set<string>; regions: Region[] } {
  const P = (id: string, x: number, y: number) => ({ id, x, y });
  const sketch: Sketch = {
    points: [P("a", -40, -20), P("b", 20, -20), P("c", 20, 20), P("d", -40, 20), P("o", -18, 0), P("e", -40, 20), P("f", 20, -20), P("pt", 32, 10)],
    entities: [
      { type: "line", id: "bottom", p1: "a", p2: "b" },
      { type: "line", id: "right", p1: "b", p2: "c" },
      { type: "line", id: "top", p1: "c", p2: "d" },
      { type: "line", id: "left", p1: "d", p2: "a" },
      { type: "circle", id: "hole", center: "o", r: 9 },
      { type: "line", id: "diag", p1: "e", p2: "f" },
    ],
    constraints: [],
  };
  const rect: Region["outer"]["segs"] = [
    { type: "line", a: [-40, -20], b: [20, -20], entity: "bottom" },
    { type: "line", a: [20, -20], b: [20, 20], entity: "right" },
    { type: "line", a: [20, 20], b: [-40, 20], entity: "top" },
    { type: "line", a: [-40, 20], b: [-40, -20], entity: "left" },
  ];
  const circle: Region["outer"]["segs"] = [{ type: "arc", a: [-9, 0], b: [-9, 0], center: [-18, 0], r: 9, ccw: true, entity: "hole" }];
  const regions: Region[] = [
    { id: "r1", outer: { segs: rect }, holes: [{ segs: circle }], area: 60 * 40 - Math.PI * 81, inside: [10, 10] },
    { id: "r2", outer: { segs: circle }, holes: [], area: Math.PI * 81, inside: [-18, 0] },
  ];
  return { sketch, constrained: new Set(["a", "b", "d", "e", "f"]), regions };
}

/** The demo sketch as the Sketcher would pass it while a line is being drawn from the top-right corner. */
function demoView(extra: Partial<SketchView> = {}): SketchView {
  const { sketch, constrained, regions } = demoSketch();
  return {
    sketch,
    construction: new Set(["diag"]),
    regions,
    selected: new Set(["right"]),
    selectedRegions: new Set(),
    hover: "c",
    constrainedPoints: constrained,
    preview: [[[20, 20], [38, 30]]],
    guides: [[[38, -26], [38, 30]]],
    plane: { fill: true, grid: true },
    ...extra,
  };
}

const sq = (cx: number, cy: number, w: number, h: number): [number, number][] => [[cx - w, cy - h], [cx + w, cy - h], [cx + w, cy + h], [cx - w, cy + h], [cx - w, cy - h]];
const ring = (cx: number, cy: number, r: number, n = 96): [number, number][] => Array.from({ length: n + 1 }, (_, k) => [cx + r * Math.cos((k / n) * 2 * Math.PI), cy + r * Math.sin((k / n) * 2 * Math.PI)]);

/** Every look side by side (C2), for the visual review. */
function statesScene(): SketchScene {
  const curves: SketchCurve[] = [];
  const points: SketchPoint[] = [];
  const rows: [string, SketchCurve["style"], SketchCurve["state"]][] = [
    ["under", "under", "normal"], ["full", "full", "normal"], ["over", "over", "normal"], ["construction", "construction", "normal"],
    ["reference", "reference", "normal"], ["preview", "preview", "normal"], ["guide", "guide", "normal"], ["trim", "trim-remove", "normal"],
    ["hover", "under", "hover"], ["selected", "full", "selected"], ["error", "construction", "error"],
  ];
  rows.forEach(([id, style, state], i) => {
    const y = 40 - i * 7;
    curves.push({ id, pts: [[-45, y], [-5, y]], style, state });
  });
  const pointStyles: [SketchPoint["style"], SketchPoint["state"]][] = [
    ["free", "normal"], ["constrained", "normal"], ["reference", "normal"], ["snap-target", "normal"], ["snap-active", "normal"], ["free", "hover"], ["constrained", "selected"], ["free", "error"],
  ];
  pointStyles.forEach(([style, state], i) => points.push({ id: `p${i}`, at: [5 + i * 6, 40], style, state }));
  // Arcs and circles: mitred joins on a translucent preview, a dashed construction circle.
  curves.push({ id: "c1", pts: ring(14, 18, 9), style: "under" });
  curves.push({ id: "c2", pts: ring(38, 18, 9), style: "construction" });
  curves.push({ id: "c3", pts: ring(14, -6, 9), style: "preview" });
  curves.push({ id: "c4", pts: ring(38, -6, 9), style: "full", state: "hover" });
  const regions: SketchRegion[] = [
    { id: "normal", outer: sq(6, -28, 5, 5), holes: [], state: "normal" },
    { id: "hover", outer: sq(19, -28, 5, 5), holes: [], state: "hover" },
    { id: "candidate", outer: sq(32, -28, 5, 5), holes: [], state: "candidate" },
    { id: "selected", outer: sq(45, -28, 5, 5), holes: [], state: "selected" },
  ];
  for (const r of regions) curves.push({ id: `${r.id}-edge`, pts: r.outer, style: "full" });
  return { frame: FRAMES.top, active: true, curves, points, regions, plane: { fill: true, grid: true } };
}

/** A sketch of `n` entities (rectangles, circles and arcs on a grid), for the drag budget. */
export function bigSketch(n: number, dx = 0): SketchView {
  const points: Sketch["points"] = [];
  const entities: Sketch["entities"] = [];
  const regions: Region[] = [];
  let k = 0;
  const pid = () => `p${points.length}`;
  for (let cell = 0; entities.length < n; cell++) {
    const cx = (cell % 8) * 30 - 105 + (cell === 0 ? dx : 0);
    const cy = Math.floor(cell / 8) * 30 - 60;
    const kind = cell % 3;
    if (kind === 0 && entities.length + 4 <= n) {
      const ids = [[cx - 10, cy - 8], [cx + 10, cy - 8], [cx + 10, cy + 8], [cx - 10, cy + 8]].map(([x, y]) => {
        const id = pid();
        points.push({ id, x, y });
        return id;
      });
      const segs: Region["outer"]["segs"] = [];
      for (let i = 0; i < 4; i++) {
        const id = `e${k++}`;
        entities.push({ type: "line", id, p1: ids[i], p2: ids[(i + 1) % 4] });
        const a = points.find((p) => p.id === ids[i])!, b = points.find((p) => p.id === ids[(i + 1) % 4])!;
        segs.push({ type: "line", a: [a.x, a.y], b: [b.x, b.y], entity: id });
      }
      regions.push({ id: `r${cell}`, outer: { segs }, holes: [], area: 320, inside: [cx, cy] });
    } else if (kind === 1) {
      const c = pid();
      points.push({ id: c, x: cx, y: cy });
      entities.push({ type: "circle", id: `e${k++}`, center: c, r: 9 });
    } else {
      const c = pid(), s = `p${points.length + 1}`, e = `p${points.length + 2}`;
      points.push({ id: c, x: cx, y: cy }, { id: s, x: cx + 9, y: cy }, { id: e, x: cx, y: cy + 9 });
      entities.push({ type: "arc", id: `e${k++}`, center: c, start: s, end: e });
    }
  }
  return {
    sketch: { points, entities: entities.slice(0, n), constraints: [] },
    construction: new Set(),
    regions,
    selected: new Set(),
    selectedRegions: new Set(),
    hover: null,
    constrainedPoints: new Set(points.filter((_, i) => i % 2 === 0).map((p) => p.id)),
    preview: [],
    plane: { fill: true, grid: true },
  };
}

// ------------------------------------------------------------------ harness

interface Mounted {
  opts: SketchHarnessOptions;
  ov: OverlayContext;
  /** S1's viewport harness underneath: its logs of picks, hovers and context menus. */
  viewport: Awaited<ReturnType<typeof mountViewport>>;
  layers: { id: string; layer: SketchLayer }[];
  unmount(): void;
}

let current: Mounted | null = null;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const frames = (n = 2) => new Promise<void>((r) => {
  const step = (k: number) => (k <= 0 ? r() : requestAnimationFrame(() => step(k - 1)));
  step(n);
});

function makeLayer(ov: OverlayContext, featureId: string | null, frame: Frame): SketchLayer {
  // The viewport's own factory, so the layer follows the theme like the app's.
  return ov.createSketchLayer(featureId, frame) as SketchLayer;
}

export async function mount(page: HTMLElement, opts: SketchHarnessOptions): Promise<Mounted> {
  current?.unmount();
  const theme = opts.theme ?? "dark";
  document.documentElement.dataset.theme = theme;
  const withModel = opts.setup !== "top" && opts.setup !== "states" && opts.setup !== "empty";
  const vh = await mountViewport(page, { stlUrl: "", layout: withModel ? "plate" : "empty", theme, inset: opts.inset ?? 0, pickFilter: ["face", "edge", "body", "sketch-region", "sketch-point", "sketch-curve"] });
  const handle = vh.handle()!;
  const ov = handle.overlay()!;
  const layers: Mounted["layers"] = [];
  const plane = opts.plane ?? true;

  const active = (frame: Frame) => {
    const layer = makeLayer(ov, null, frame);
    if (opts.c2) layer.render({ ...cToScene(demoView(), frame), plane: plane ? { fill: true, grid: true } : undefined });
    else layer.update(demoView(plane ? {} : { plane: undefined }));
    layers.push({ id: "active", layer });
  };

  switch (opts.setup) {
    case "face":
      active(FRAMES.face);
      handle.lookAtPlane([0, 0, 16], [0, 0, 1], [0, 1, 0]);
      break;
    case "top":
      active(FRAMES.top);
      handle.lookAtPlane([0, 0, 0], [0, 0, 1], [0, 1, 0]);
      break;
    case "front": {
      const layer = makeLayer(ov, null, FRAMES.front);
      // A profile on Front through the plate: an L standing on the ground, half inside the plate.
      const L: [number, number][] = [[-30, 0], [10, 0], [10, 10], [-10, 10], [-10, 34], [-30, 34], [-30, 0]];
      const pts = L.slice(0, -1).map(([x, y], i) => ({ id: `q${i}`, x, y }));
      const sketch: Sketch = {
        points: pts,
        entities: pts.map((p, i) => ({ type: "line" as const, id: `s${i}`, p1: p.id, p2: pts[(i + 1) % pts.length].id })),
        constraints: [],
      };
      layer.update({
        sketch, construction: new Set(), regions: [], selected: new Set(), selectedRegions: new Set(), hover: null,
        constrainedPoints: new Set(["q0", "q1", "q5"]), preview: [], plane: plane ? { fill: true, grid: true } : undefined,
      });
      layers.push({ id: "active", layer });
      handle.lookAtPlane([0, 0, 0], [0, -1, 0], [0, 0, 1]);
      break;
    }
    case "passive": {
      const { sketch, regions } = demoSketch();
      const base: Omit<SketchView, "sketch" | "regions"> = {
        construction: new Set(["diag"]), selected: new Set(), selectedRegions: new Set(), hover: null,
        constrainedPoints: new Set(sketch.points.map((p) => p.id)), preview: [],
      };
      const onFace = makeLayer(ov, "sk-face", FRAMES.face);
      onFace.update({ ...base, sketch, regions, hover: "r1" });
      // On Front through the plate: the part inside the solid is hidden.
      const front = makeLayer(ov, "sk-front", FRAMES.front);
      front.update({ ...base, sketch: shift(sketch, 0, 26), regions: [] });
      const under = makeLayer(ov, "sk-under", FRAMES.top);
      under.update({ ...base, sketch: shift(sketch, 30, 0), regions: [] });
      layers.push({ id: "sk-face", layer: onFace }, { id: "sk-front", layer: front }, { id: "sk-under", layer: under });
      handle.setCamera([0, 0, 8, 260, -Math.PI / 4, Math.atan(Math.SQRT2)], false);
      break;
    }
    case "states": {
      const layer = makeLayer(ov, null, FRAMES.top);
      layer.render(statesScene());
      layers.push({ id: "active", layer });
      handle.lookAtPlane([0, 0, 0], [0, 0, 1], [0, 1, 0]);
      break;
    }
    case "empty":
      break;
  }
  // The camera turns to the plane in about 300 ms.
  await wait(450);
  await frames(3);

  const m: Mounted = {
    opts,
    ov,
    viewport: vh,
    layers,
    unmount: () => {
      for (const l of layers) l.layer.dispose();
      vh.unmount();
      if (current === m) current = null;
    },
  };
  current = m;
  return m;
}

/** A demo view as a C2 scene (what S3's scene.ts produces). */
function cToScene(v: SketchView, frame: Frame): SketchScene {
  const curves: SketchCurve[] = [];
  const P = new Map(v.sketch.points.map((p) => [p.id, p]));
  for (const e of v.sketch.entities) {
    const pts: [number, number][] =
      e.type === "line" ? [[P.get(e.p1)!.x, P.get(e.p1)!.y], [P.get(e.p2)!.x, P.get(e.p2)!.y]]
      : e.type === "circle" ? ring(P.get(e.center)!.x, P.get(e.center)!.y, e.r)
      : [];
    const style = v.construction.has(e.id) ? "construction" : ["bottom", "left"].includes(e.id) ? "full" : "under";
    curves.push({ id: e.id, pts, style, state: v.selected.has(e.id) ? "selected" : v.hover === e.id ? "hover" : "normal" });
  }
  for (const [i, pts] of v.preview.entries()) curves.push({ id: `preview:${i}`, pts, style: "preview" });
  for (const [i, pts] of (v.guides ?? []).entries()) curves.push({ id: `guide:${i}`, pts, style: "guide" });
  return {
    frame,
    active: true,
    curves,
    points: v.sketch.points.map((p) => ({ id: p.id, at: [p.x, p.y], style: v.constrainedPoints.has(p.id) ? "constrained" : "free", state: v.hover === p.id ? "hover" : "normal" })),
    regions: [],
  };
}

function shift(s: Sketch, dx: number, dy: number): Sketch {
  return { ...s, points: s.points.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })) };
}

function need(): Mounted {
  if (!current) throw new Error("the sketch harness is not mounted");
  return current;
}

export const harness = () => current;

/** What the view's own picking reported so far: right-clicks (onContextMenu) and clicks (onPick). */
export function viewportLog() {
  const v = need().viewport;
  return { contextMenus: v.contextMenus.map((c) => c.hit), picks: [...v.picks] };
}

/** Layer statistics, by layer id. */
export function stats() {
  return Object.fromEntries(need().layers.map((l) => [l.id, l.layer.stats()]));
}

/** Switches the theme of the page and the view. */
export async function setTheme(theme: "dark" | "light") {
  document.documentElement.dataset.theme = theme;
  const { harness: viewport } = await import("../../dev/harness");
  viewport()?.set({ theme });
  await frames(3);
}

/** Turns the camera to look at a plane head-on (the Sketcher does this on entry). */
export async function lookAtPlane(origin: Vec3, normal: Vec3, up: Vec3) {
  const { harness: viewport } = await import("../../dev/harness");
  viewport()!.handle()!.lookAtPlane(origin, normal, up);
  await wait(450);
  await frames(2);
}

/** Sets the camera ([target x, y, z, radius, theta, phi]) at once. */
export async function setCamera(cam: [number, number, number, number, number, number]) {
  const { harness: viewport } = await import("../../dev/harness");
  viewport()!.handle()!.setCamera(cam, false);
  await frames(3);
}

/** The camera's orbit radius scaled by `k` (zoom), keeping the target. */
export async function zoom(k: number) {
  const { harness: viewport } = await import("../../dev/harness");
  const h = viewport()!.handle()!;
  const [x, y, z, r, theta, phi] = h.getCamera();
  h.setCamera([x, y, z, r * k, theta, phi], false);
  await frames(3);
}

/** World points to CSS px relative to the page (the canvas's client rect added). */
export function toClient(points: Vec3[]): { x: number; y: number; visible: boolean }[] {
  const { ov } = need();
  const r = ov.dom.getBoundingClientRect();
  return points.map((p) => {
    const s = ov.project(p);
    return { x: s.x + r.left, y: s.y + r.top, visible: s.visible };
  });
}

/** Plane point of a layer to client px. */
export function planeToClient(layerId: string, pts: [number, number][]) {
  const l = need().layers.find((x) => x.id === layerId)!.layer;
  const f = l.frame;
  return toClient(pts.map(([x, y]) => [f.origin[0] + f.x[0] * x + f.y[0] * y, f.origin[1] + f.x[1] * x + f.y[1] * y, f.origin[2] + f.x[2] * x + f.y[2] * y]));
}

/** The Sketcher's picking at a client point: plane point, then the layer's hit test (UX-B: what a right-click reaches). */
export function sketcherPick(clientX: number, clientY: number, regions = false) {
  const l = need().layers.find((x) => x.id === "active")!.layer;
  const pt = l.planePoint({ clientX, clientY });
  return pt ? l.hitTest(pt, { regions }) : null;
}

/** What the view's single ray cast gets from the passive sketches at a client point (C1 pickable sources). */
export function passivePick(clientX: number, clientY: number, kinds: PickKind[] = ["sketch-point", "sketch-curve", "sketch-region"]) {
  const { ov, layers } = need();
  const r = ov.dom.getBoundingClientRect();
  const ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1), ov.camera());
  const q: PickQuery = {
    ray: ray.ray,
    camera: ov.camera(),
    pointer: { x: clientX - r.left, y: clientY - r.top },
    tolerancePx: 6,
    kinds: new Set(kinds),
    toScreen: (p) => ov.project([p.x, p.y, p.z]),
  };
  return layers
    .filter((l) => l.layer.pickEnabled())
    .flatMap((l) => l.layer.pick(q))
    .sort((a, b) => a.depth - b.depth)
    .map((h) => ({ ref: h.ref, kind: h.kind, depth: Math.round(h.depth * 100) / 100 }));
}

/** RGBA bytes of a CSS-px rectangle of the view, drawn now (top-left origin, row by row). */
export function readPixels(x: number, y: number, w: number, h: number): number[] {
  const { ov } = need();
  const canvas = ov.dom as HTMLCanvasElement;
  const renderer = rendererOf(canvas)!;
  renderer.render(ov.scene, ov.camera());
  const gl = renderer.getContext();
  const dpr = renderer.getPixelRatio();
  const W = Math.max(1, Math.round(w * dpr)), H = Math.max(1, Math.round(h * dpr));
  const px = new Uint8Array(W * H * 4);
  gl.readPixels(Math.round(x * dpr), gl.drawingBufferHeight - Math.round(y * dpr) - H, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
  // GL rows run bottom-up.
  const out: number[] = [];
  for (let row = H - 1; row >= 0; row--) for (let i = 0; i < W * 4; i++) out.push(px[row * W * 4 + i]);
  ov.render();
  return out;
}

/** Timings of the JS update path for a drag (performance.now() around each call), ms. */
export async function dragBudget(entities: number, steps = 60, path: "update" | "render" = "update") {
  const { ov } = need();
  const layer = makeLayer(ov, null, FRAMES.top);
  const times: number[] = [];
  const scenes = path === "render" ? Array.from({ length: steps }, (_, i) => sceneOf(bigSketch(entities, i * 0.25))) : [];
  for (let i = 0; i < steps; i++) {
    const v = bigSketch(entities, i * 0.25);
    const t0 = performance.now();
    if (path === "update") layer.update(v);
    else layer.render(scenes[i]);
    times.push(performance.now() - t0);
    // A real drag draws between updates.
    if (i % 10 === 0) await frames(1);
  }
  const st = layer.stats();
  layer.dispose();
  const sorted = [...times].sort((a, b) => a - b);
  const q = (f: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(f * sorted.length))] * 1000) / 1000;
  return { entities, steps, path, median: q(0.5), p95: q(0.95), max: q(1), segments: st.segments, batches: st.batches };
}

/** `bigSketch` as the C2 scene a producer would build. */
function sceneOf(v: SketchView): SketchScene {
  const tmp = new SketchLayer(need().ov, FRAMES.top, "dark");
  tmp.update(v);
  const s = (tmp as unknown as { scene: SketchScene }).scene;
  tmp.dispose();
  return s;
}

// ------------------------------------------------------------------ probes

/** WCAG relative luminance of sRGB bytes. */
export function luminance(px: readonly number[]): number {
  const [r, g, b] = [px[0], px[1], px[2]].map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export const contrast = (a: readonly number[], b: readonly number[]) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

/**
 * Pixels across a curve of the active layer at plane point `at`, along the
 * plane direction `across` (unit), from -`reach` to +`reach` CSS px: the
 * colour at the curve, at its halo, and of the face beyond the halo.
 */
export function profileAcross(layerId: string, at: [number, number], across: [number, number], reach = 10) {
  const [c, d] = planeToClient(layerId, [at, [at[0] + across[0], at[1] + across[1]]]);
  const len = Math.hypot(d.x - c.x, d.y - c.y) || 1;
  const ux = (d.x - c.x) / len, uy = (d.y - c.y) / len;
  const { ov } = need();
  const r = ov.dom.getBoundingClientRect();
  const samples: { t: number; px: number[] }[] = [];
  // One readback of the box around the profile.
  const x0 = Math.floor(Math.min(c.x - ux * reach, c.x + ux * reach) - r.left) - 1;
  const y0 = Math.floor(Math.min(c.y - uy * reach, c.y + uy * reach) - r.top) - 1;
  const x1 = Math.ceil(Math.max(c.x - ux * reach, c.x + ux * reach) - r.left) + 1;
  const y1 = Math.ceil(Math.max(c.y - uy * reach, c.y + uy * reach) - r.top) + 1;
  const dpr = rendererOf(ov.dom as HTMLCanvasElement)!.getPixelRatio();
  const W = Math.round((x1 - x0) * dpr), H = Math.round((y1 - y0) * dpr);
  const box = readPixels(x0, y0, x1 - x0, y1 - y0);
  for (let t = -reach; t <= reach; t += 0.5 / dpr) {
    const px = Math.round((c.x - r.left + ux * t - x0) * dpr - 0.5), py = Math.round((c.y - r.top + uy * t - y0) * dpr - 0.5);
    if (px < 0 || py < 0 || px >= W || py >= H) continue;
    const i = (py * W + px) * 4;
    samples.push({ t, px: box.slice(i, i + 4) });
  }
  return samples;
}

/**
 * Contrast of a curve against what lies beside it (SK-6): the curve's core
 * (the sample farthest in luminance from the face), the face 7 to 9 px out
 * on `side` (+1 or -1 along `across`), and the darkest or lightest halo
 * sample between them.
 */
export function curveContrast(layerId: string, at: [number, number], across: [number, number], side: 1 | -1 = 1, token?: string) {
  const s = profileAcross(layerId, at, across, 10);
  const face = s.filter((x) => x.t * side >= 7 && x.t * side <= 9).map((x) => x.px);
  const avg = (list: number[][]) => [0, 1, 2].map((k) => Math.round(list.reduce((a, p) => a + p[k], 0) / Math.max(1, list.length)));
  const faceColor = avg(face);
  const Lf = luminance(faceColor);
  const near = s.filter((x) => Math.abs(x.t) <= 1.5);
  // The core: the sample nearest the curve's own colour when the token is given, else the one farthest from the face.
  const want = token ? tokenRgb(token) : null;
  const dist = (px: number[]) => (want ? Math.hypot(px[0] - want[0], px[1] - want[1], px[2] - want[2]) : -Math.abs(luminance(px) - Lf));
  const core = near.reduce((best, x) => (dist(x.px) < dist(best.px) ? x : best), near[0]);
  const ring = s.filter((x) => x.t * side > 0.8 && x.t * side < 3.5);
  const Lc = luminance(core.px);
  // The halo sample farthest from the core's luminance: what the eye sees beside the line.
  const halo = ring.reduce((best, x) => (Math.abs(luminance(x.px) - Lc) > Math.abs(luminance(best.px) - Lc) ? x : best), ring[0]);
  return {
    core: core.px.slice(0, 3),
    halo: halo.px.slice(0, 3),
    face: faceColor,
    vsFace: Math.round(contrast(core.px, faceColor) * 100) / 100,
    vsHalo: Math.round(contrast(core.px, halo.px) * 100) / 100,
  };
}

interface Box {
  data: number[];
  W: number;
  H: number;
  dpr: number;
  /** Client px of the box's top-left corner. */
  left: number;
  top: number;
}

/** One readback of a client-px rectangle of the view, drawn now. */
export function readBox(clientX: number, clientY: number, w: number, h: number): Box {
  const { ov } = need();
  const r = ov.dom.getBoundingClientRect();
  const dpr = rendererOf(ov.dom as HTMLCanvasElement)!.getPixelRatio();
  const x = Math.floor(clientX - r.left), y = Math.floor(clientY - r.top);
  const W = Math.round(Math.ceil(w) * dpr), H = Math.round(Math.ceil(h) * dpr);
  return { data: readPixels(x, y, Math.ceil(w), Math.ceil(h)), W, H, dpr, left: x + r.left, top: y + r.top };
}

/** The device pixel of `box` under a client point (background black outside). */
export function sampleBox(box: Box, clientX: number, clientY: number): number[] {
  const px = Math.floor((clientX - box.left) * box.dpr), py = Math.floor((clientY - box.top) * box.dpr);
  if (px < 0 || py < 0 || px >= box.W || py >= box.H) return [0, 0, 0, 255];
  const i = (py * box.W + px) * 4;
  return box.data.slice(i, i + 4);
}

/** A token's sRGB bytes in the harness's theme. */
function tokenRgb(token: string): number[] {
  const l = need().layers[0]?.layer as unknown as { palette(): { tone(t: string): { color: THREE.Color } } } | undefined;
  const c = l ? l.palette().tone(token).color : new THREE.Color();
  const o = c.getRGB({ r: 0, g: 0, b: 0 }, THREE.SRGBColorSpace);
  return [o.r * 255, o.g * 255, o.b * 255];
}

/** The colour of one CSS px of the view, drawn now. */
export function pixelAt(clientX: number, clientY: number): number[] {
  const { ov } = need();
  const r = ov.dom.getBoundingClientRect();
  return readPixels(Math.floor(clientX - r.left), Math.floor(clientY - r.top), 1, 1).slice(0, 4);
}

/**
 * Beads (the S1 M1 critic's finding): a translucent ring drawn by a sketch
 * batch and the same ring as plain LineSegments2 with round caps. Returns,
 * per ring, how far the brightest pixel across the ring varies around it:
 * caps that overlap blend twice and stand out as beads.
 */
export async function beadProbe() {
  const { ov } = need();
  const layer = makeLayer(ov, null, FRAMES.top);
  const R = 30;
  const pts = ring(-40, 0, R, 96);
  layer.render({ frame: FRAMES.top, active: true, curves: [{ id: "a", pts, style: "preview" }], points: [], regions: [] });
  const { LineSegments2 } = await import("three/addons/lines/LineSegments2.js");
  const { LineSegmentsGeometry } = await import("three/addons/lines/LineSegmentsGeometry.js");
  const { LineMaterial } = await import("three/addons/lines/LineMaterial.js");
  const seg: number[] = [];
  const other = ring(40, 0, R, 96);
  for (let i = 0; i + 1 < other.length; i++) seg.push(other[i][0], other[i][1], 0, other[i + 1][0], other[i + 1][1], 0);
  const plainMaterial = new LineMaterial({ linewidth: 1.5, worldUnits: false, transparent: true, opacity: 0.85, depthTest: false, depthWrite: false, toneMapped: false });
  plainMaterial.color.copy((layer as unknown as { palette(): { tone(t: string): { color: THREE.Color } } }).palette().tone("--sk-under").color);
  const plain = new LineSegments2(new LineSegmentsGeometry().setPositions(seg), plainMaterial);
  plain.renderOrder = 99;
  ov.scene.add(plain);
  // The world grid's lines would cross the rings: hidden while measuring.
  const hidden: THREE.Object3D[] = [];
  ov.scene.traverse((o) => {
    if (o.visible && o.userData.noAO && !sketchLayerOf(o) && !(o.parent && sketchLayerOf(o.parent)) && o !== plain) hidden.push(o);
  });
  for (const o of hidden) o.visible = false;
  await wait(300);
  await frames(3);
  const measure = (cx: number) => {
    // One readback around the ring, then samples from it.
    const [o, e] = toClient([[cx, 0, 0], [cx + R, 0, 0]]);
    const rad = Math.hypot(e.x - o.x, e.y - o.y) + 6;
    const box = readBox(o.x - rad, o.y - rad, 2 * rad, 2 * rad);
    const peaks: number[] = [];
    for (let k = 0; k < 360; k++) {
      const a = (k / 360) * 2 * Math.PI;
      const [p] = toClient([[cx + R * Math.cos(a), R * Math.sin(a), 0]]);
      const ux = (p.x - o.x) / Math.hypot(p.x - o.x, p.y - o.y), uy = (p.y - o.y) / Math.hypot(p.x - o.x, p.y - o.y);
      let best = 0;
      for (let t = -3; t <= 3; t += 0.25) best = Math.max(best, luminance(sampleBox(box, p.x + ux * t, p.y + uy * t)));
      peaks.push(best);
    }
    const max = Math.max(...peaks), min = Math.min(...peaks);
    const mean = peaks.reduce((a, b) => a + b, 0) / peaks.length;
    return { min: Math.round(min * 1000) / 1000, max: Math.round(max * 1000) / 1000, spread: Math.round(((max - min) / mean) * 1000) / 1000 };
  };
  const out = { mitred: measure(-40), roundCaps: measure(40) };
  for (const o of hidden) o.visible = true;
  ov.scene.remove(plain);
  plain.geometry.dispose();
  plainMaterial.dispose();
  layer.dispose();
  return out;
}

/**
 * Screen length of one dash period (dash + gap) of a dashed horizontal
 * construction line at plane y = `y` of the active layer, CSS px, measured
 * from the pixels: the mean distance between dash starts.
 */
export function dashPeriod(y: number, x0: number, x1: number) {
  const [a, b] = planeToClient("active", [[x0, y], [x1, y]]);
  const { ov } = need();
  const r = ov.dom.getBoundingClientRect();
  const left = Math.round(Math.min(a.x, b.x) - r.left), width = Math.round(Math.abs(b.x - a.x));
  const row = readPixels(left, Math.round(a.y - r.top - 0.5), width, 1);
  const dpr = rendererOf(ov.dom as HTMLCanvasElement)!.getPixelRatio();
  const bg = row.slice(0, 4);
  const lum = (i: number) => luminance(row.slice(i * 4, i * 4 + 4));
  // Threshold halfway between the background and the brightest pixel of the row.
  let hi = 0;
  for (let i = 0; i < row.length / 4; i++) hi = Math.max(hi, Math.abs(lum(i) - luminance(bg)));
  const on = (i: number) => Math.abs(lum(i) - luminance(bg)) > hi / 2;
  const starts: number[] = [];
  for (let i = 1; i < row.length / 4; i++) if (on(i) && !on(i - 1)) starts.push(i / dpr);
  const gaps = starts.slice(1).map((s, i) => s - starts[i]);
  const mean = gaps.reduce((p, q) => p + q, 0) / Math.max(1, gaps.length);
  return { period: Math.round(mean * 100) / 100, dashes: starts.length };
}

// ------------------------------------------------------- the app's own view

/**
 * The sketch layers the app's active viewport draws (the Sketcher's and the
 * Component's), through this module's imports, which Vite keeps on the
 * same module instances as the app's after hot updates.
 */
export async function appLayers(): Promise<SketchLayer[]> {
  const { getActiveViewport } = await import("../../active");
  const ov = getActiveViewport()?.overlay();
  return ov ? ov.scene.children.map((o) => sketchLayerOf(o)).filter((l): l is SketchLayer => !!l) : [];
}

/** Stats of the app's sketch layers. */
export async function appStats() {
  return (await appLayers()).map((l) => ({ featureId: l.featureId, ...l.stats() }));
}

/** The app's layer for the sketch being edited (no feature id, with points). */
async function appActive(): Promise<SketchLayer | null> {
  const all = await appLayers();
  return all.find((l) => l.featureId === null && l.stats().points > 0) ?? all.find((l) => l.featureId === null) ?? null;
}

/** What the Sketcher's own picking finds at a client point (UX-B: a right-click reaches the same). */
export async function appPick(clientX: number, clientY: number, regions = false) {
  const l = await appActive();
  const pt = l?.planePoint({ clientX, clientY });
  return l && pt ? l.hitTest(pt, { regions }) : null;
}

/** Client px of plane points of the app's sketch being edited. */
export async function appPlaneToClient(pts: [number, number][]) {
  const l = await appActive();
  const { getActiveViewport } = await import("../../active");
  const ov = getActiveViewport()?.overlay();
  if (!l || !ov) return [];
  const r = ov.dom.getBoundingClientRect();
  const f = l.frame;
  return pts.map(([x, y]) => {
    const s = ov.project([f.origin[0] + f.x[0] * x + f.y[0] * y, f.origin[1] + f.x[1] * x + f.y[1] * y, f.origin[2] + f.x[2] * x + f.y[2] * y]);
    return { x: s.x + r.left, y: s.y + r.top, visible: s.visible };
  });
}

/** An entity's polyline in the app's sketch being edited (plane coordinates). */
export async function appPolyline(id: string) {
  return (await appActive())?.polyline(id) ?? null;
}

/** RGBA of client pixel (x, y) of the app's view, drawn now. */
export async function appPixel(clientX: number, clientY: number): Promise<number[]> {
  const { getActiveViewport } = await import("../../active");
  const ov = getActiveViewport()?.overlay();
  if (!ov) return [];
  const canvas = ov.dom as HTMLCanvasElement;
  const renderer = rendererOf(canvas)!;
  renderer.render(ov.scene, ov.camera());
  const r = canvas.getBoundingClientRect();
  const dpr = renderer.getPixelRatio();
  const gl = renderer.getContext();
  const px = new Uint8Array(4);
  gl.readPixels(Math.floor((clientX - r.left) * dpr), gl.drawingBufferHeight - 1 - Math.floor((clientY - r.top) * dpr), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  ov.render();
  return [...px];
}

/** Starts timing every SketchLayer update/render call (ms), for the drag budget in the app. */
export function timeLayerCalls(): () => number[] {
  const times: number[] = [];
  const proto = SketchLayer.prototype as unknown as Record<"update" | "render", (...a: unknown[]) => unknown>;
  const originals = { update: proto.update, render: proto.render };
  for (const m of ["update", "render"] as const) {
    const orig = originals[m];
    proto[m] = function (this: unknown, ...a: unknown[]) {
      const t = performance.now();
      const r = orig.apply(this, a);
      times.push(performance.now() - t);
      return r;
    };
  }
  return () => {
    proto.update = originals.update;
    proto.render = originals.render;
    return times;
  };
}

let stopTiming: (() => number[]) | null = null;
export function startTiming() {
  stopTiming?.();
  stopTiming = timeLayerCalls();
}
export function stopTimingCalls(): { calls: number; median: number; p95: number; max: number } {
  const times = stopTiming ? stopTiming() : [];
  stopTiming = null;
  const s = [...times].sort((a, b) => a - b);
  const q = (f: number) => (s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(f * s.length))] * 1000) / 1000 : NaN);
  return { calls: times.length, median: q(0.5), p95: q(0.95), max: q(1) };
}
