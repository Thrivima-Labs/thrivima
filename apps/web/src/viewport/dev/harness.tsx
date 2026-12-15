/**
 * Dev-only viewport harness. Nothing in the app imports it, so it is never
 * bundled; e2e and visual scripts load it from the Vite dev server:
 *
 *   await page.evaluate(async (o) => {
 *     const h = await import("/src/viewport/dev/harness.tsx");
 *     await h.mount(document.body, o);
 *   }, { stlUrl, layout: "swatches", theme: "dark" });
 *
 * It mounts a real <Viewport> over the page, so what it shows is exactly
 * what the app draws: the material board (every preset on the sample
 * enclosure, like the rendering prototype's swatches), the enclosure in any
 * display mode, selection and hover, and a log of hover callbacks for the
 * C1 checks. With `edges: "brep"` the enclosure carries kernel-style edges
 * (refs, polylines) made from its creases, so edges can be picked and
 * highlighted without a server.
 */
import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import * as THREE from "three";
import { mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import { MATERIAL_PRESETS } from "../materials";
import { setGpuTierOverride } from "../renderer";
import { setAmbientOcclusionOverride } from "../aoState";
import { Viewport, type ViewportHandle, type ViewportHit } from "../Viewport";
import { depthAlong } from "../pickables";
import { MateTriadLayer, type MateTriadView } from "../mateTriads";
import type { DisplayMode, Highlight, MaterialPreset, PickHit, PickKind, ProjectionMode, Vec3, ViewBody } from "../types";

export interface HarnessOptions {
  /** URL of the enclosure STL (docs/design/rendering-prototype/box.stl through the dev server's /@fs/); empty for the plate and empty layouts. */
  stlUrl: string;
  /**
   * "plate": a 100 x 60 x 16 mm plate with a 24 mm hole, on the ground at the
   * origin, with kernel-style faces and edges (refs "face:plate:top",
   * "face:plate:front", "face:plate:hole", "edge:plate:<n>"...); "empty": no bodies.
   */
  layout?: "swatches" | "enclosure" | "plate" | "empty" | "stress";
  theme?: "dark" | "light";
  displayMode?: DisplayMode;
  projection?: ProjectionMode;
  /** Force the GPU tier (transmission on "high"); null detects. */
  tier?: "low" | "high" | null;
  /** Enclosure layout: draw both parts in this preset instead of the sample's colours. */
  preset?: MaterialPreset | null;
  /** Margin around the view, CSS px, so the pointer can leave it without leaving the page. */
  inset?: number;
  /** Enclosure layout: crease edges as plain mesh edges (default), or as kernel edges with refs. */
  edges?: "mesh" | "brep";
  /** Refs shown selected ("body:box", "box", an edge ref from `edgeLines()`). */
  selected?: string[];
  hover?: string | null;
  highlights?: Highlight[];
  originPlanes?: "auto" | "always" | "never";
  /** Kinds the view may pick; default face, edge and body. */
  pickFilter?: PickKind[] | "none";
  insets?: { top: number; right: number; bottom: number; left: number };
  /** Log double-clicks instead of the view's default (Normal to a face, fit on empty space). */
  logDoubleClicks?: boolean;
  /** Plate layout: its material (default CAD satin). */
  platePreset?: MaterialPreset;
  /** Plate layout: a colour (sRGB 0..1) on the preset, like a part colour or SCAD `color()`. */
  plateTint?: [number, number, number] | null;
  /** Connector triads to draw (UX-F), through the assembly's own layer (../mateTriads). */
  mateTriads?: MateTriadView[];
  /** Ambient occlusion forced on or off whatever the GPU; null (the default) decides as the app does. */
  ao?: boolean | null;
  /** The view cube, its Home button and the Views menu. */
  showViewControls?: boolean;
  /**
   * Plate layout: this many copies side by side (100 mm apart in X), drawn
   * as instances of one part (`geometryKey`, a placement matrix each).
   */
  plateCopies?: number;
  /**
   * A stand-in passive sketch point ("spoint:test:p1") registered as a
   * pickable source at this world position, to exercise the unified ray cast.
   */
  pickablePoint?: Vec3 | null;
  hidden?: string[];
}

/** One logged callback: the hit's ref and kind, or null. */
export interface LoggedHit {
  ref: string;
  kind: string;
  depth: number;
}

export interface Harness {
  handle(): ViewportHandle | null;
  /** Every onHover call so far: the hit's ref, or null. */
  hovers: (string | null)[];
  /** Every onPick call so far. */
  picks: (string | null)[];
  /** Every onPickCandidates call: the hits, nearest first. */
  candidates: LoggedHit[][];
  /** Every onContextMenu call: the hit and the client position. */
  contextMenus: { hit: LoggedHit | null; at: { x: number; y: number } }[];
  /** Every onDoubleClick call (with `logDoubleClicks`). */
  doubleClicks: (LoggedHit | null)[];
  /** Every onBoxSelect call. */
  boxSelects: { refs: string[]; mode: string }[];
  set(o: Partial<HarnessOptions>): void;
  /** The kernel-style edges of the enclosure bodies (`edges: "brep"`), with their bodies. */
  edgeLines(): { body: string; ref: string; points: number[] }[];
  unmount(): void;
}

let current: Harness | null = null;

/** The labels of the swatch board, preset id → shown name. */
const LABEL: Record<MaterialPreset, string> = {
  "cad-satin": "CAD satin (default)",
  "aluminium-6061": "Aluminium 6061",
  steel: "Steel",
  "stainless-steel-304": "Stainless steel 304",
  brass: "Brass",
  copper: "Copper",
  "titanium-ti6al4v": "Titanium Ti-6Al-4V",
  abs: "ABS",
  pla: "PLA",
  petg: "PETG",
  "nylon-pa12": "Nylon PA12",
  "acetal-pom": "Acetal (POM)",
  polycarbonate: "Polycarbonate",
  "wood-oak": "Wood (oak)",
  "tpu-95a": "TPU 95A",
  "anodised-aluminium": "Anodised aluminium",
  "pcb-fr4": "FR-4 (PCB)",
  "carbon-fibre": "Carbon fibre",
  "scad-color": "OpenSCAD color()",
};

// The sample's colours, sRGB: color("steelblue") and color("lightgray").
const STEELBLUE = [70 / 255, 130 / 255, 180 / 255, 1] as [number, number, number, number];
const LIGHTGRAY = [211 / 255, 211 / 255, 211 / 255, 1] as [number, number, number, number];

/**
 * Triangle positions of a binary STL. Parsed here rather than with
 * three's STLLoader: a dependency the dev server has not seen yet makes it
 * re-optimise and reload the page in the middle of a test.
 */
async function loadStl(url: string): Promise<Float32Array> {
  const buf = await (await fetch(url)).arrayBuffer();
  const v = new DataView(buf);
  const n = v.getUint32(80, true);
  if (84 + n * 50 !== buf.byteLength) throw new Error(`${url} is not a binary STL`);
  const out = new Float32Array(n * 9);
  for (let t = 0; t < n; t++) for (let k = 0; k < 9; k++) out[t * 9 + k] = v.getFloat32(84 + t * 50 + 12 + k * 4, true);
  return out;
}

async function loadEnclosure(url: string): Promise<{ box: THREE.BufferGeometry; lid: THREE.BufferGeometry }> {
  // The export holds the box (y < 50) and the lid; split by triangle centroid, as the prototype did.
  const p = await loadStl(url);
  const a: number[] = [];
  const b: number[] = [];
  for (let i = 0; i < p.length; i += 9) {
    const cy = (p[i + 1] + p[i + 4] + p[i + 7]) / 3;
    (cy < 50 ? a : b).push(...p.subarray(i, i + 9));
  }
  // Indexed, like the app's Manifold meshes.
  const mk = (arr: number[]) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(arr, 3));
    return mergeVertices(g, 1e-4);
  };
  return { box: mk(a), lid: mk(b) };
}

/**
 * Kernel-style edges from a mesh's creases: crease segments chained into
 * polylines through every vertex where exactly two of them meet, so a ring
 * is one closed polyline like an OCCT circle.
 */
function creaseEdges(body: string, positions: Float32Array, indices: Uint32Array): NonNullable<ViewBody["edges"]> {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  g.setIndex(new THREE.BufferAttribute(indices, 1));
  const eg = new THREE.EdgesGeometry(g, 25);
  const p = eg.getAttribute("position").array as Float32Array;
  eg.dispose();
  g.dispose();
  const n = p.length / 6;
  const key = (e: number) => `${Math.round(p[e * 3] * 1e4)},${Math.round(p[e * 3 + 1] * 1e4)},${Math.round(p[e * 3 + 2] * 1e4)}`;
  const at = new Map<string, number[]>();
  for (let e = 0; e < 2 * n; e++) {
    const k = key(e);
    (at.get(k) ?? (at.set(k, []), at.get(k)!)).push(e);
  }
  const used = new Uint8Array(n);
  const out: NonNullable<ViewBody["edges"]> = [];
  // Ends are 2s and 2s + 1 of segment s; walk from end `e` of an unused segment.
  const walk = (e: number) => {
    const pts: number[] = [p[e * 3], p[e * 3 + 1], p[e * 3 + 2]];
    for (;;) {
      used[e >> 1] = 1;
      const far = e ^ 1;
      pts.push(p[far * 3], p[far * 3 + 1], p[far * 3 + 2]);
      const ends = at.get(key(far))!;
      if (ends.length !== 2) break;
      const next = ends[0] === far ? ends[1] : ends[0];
      if (used[next >> 1]) break;
      e = next;
    }
    out.push({ ref: `edge:${body}:${out.length}`, points: new Float32Array(pts) });
  };
  for (let e = 0; e < 2 * n; e++) if (!used[e >> 1] && at.get(key(e))!.length !== 2) walk(e);
  for (let s = 0; s < n; s++) if (!used[s]) walk(2 * s);
  return out;
}

/**
 * A plate like the server sample (a box with a through hole), built as a
 * kernel body: one index range per face, flat or smooth normals, and edge
 * polylines with refs, so face and edge highlights, boundaries and picking
 * can be exercised without a server.
 */
/**
 * The plan §3.14 stress mesh: about a million triangles, a sphere 80 mm
 * across with ripples (so the shading changes over it), resting on the ground.
 */
function stressBody(): ViewBody {
  const g = new THREE.SphereGeometry(40, 1000, 500);
  const pos = g.getAttribute("position");
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const r = 1 + 0.04 * Math.sin(v.x * 0.6) * Math.sin(v.y * 0.6) * Math.sin(v.z * 0.6);
    pos.setXYZ(i, v.x * r, v.y * r, v.z * r + 40);
  }
  g.computeVertexNormals();
  const out: ViewBody = {
    id: "stress",
    name: "Stress mesh",
    positions: pos.array as Float32Array,
    indices: Uint32Array.from(g.getIndex()!.array),
    normals: g.getAttribute("normal").array as Float32Array,
    kind: "mesh",
  };
  return out;
}

function plateBody(): ViewBody {
  const W = 100, D = 60, H = 16, R = 12, HX = 22, HY = 0, SEG = 48;
  const pos: number[] = [];
  const nor: number[] = [];
  const idx: number[] = [];
  const faces: NonNullable<ViewBody["faces"]> = [];
  const vert = (p: number[], n: number[]) => {
    pos.push(...p);
    nor.push(...n);
    return pos.length / 3 - 1;
  };
  const face = (ref: string, tris: () => void) => {
    const start = idx.length;
    tris();
    faces.push({ ref, start, count: idx.length - start });
  };
  const circle = (z: number) => Array.from({ length: SEG }, (_, k) => [HX + R * Math.cos((2 * Math.PI * k) / SEG), HY + R * Math.sin((2 * Math.PI * k) / SEG), z]);
  const rect = (z: number) => [[-W / 2, -D / 2, z], [W / 2, -D / 2, z], [W / 2, D / 2, z], [-W / 2, D / 2, z]];
  // Top and bottom: the rectangle with the hole, triangulated in 2D.
  for (const [ref, z, nz] of [["face:plate:top", H, 1], ["face:plate:bottom", 0, -1]] as const) {
    face(ref, () => {
      const outer = rect(z);
      const hole = circle(z);
      const tris = THREE.ShapeUtils.triangulateShape(outer.map((p) => new THREE.Vector2(p[0], p[1])), [hole.map((p) => new THREE.Vector2(p[0], p[1]))]);
      const ids = [...outer, ...hole].map((p) => vert(p, [0, 0, nz]));
      for (const [a, b, c] of tris) {
        // Counter-clockwise seen from outside.
        if (nz > 0) idx.push(ids[a], ids[b], ids[c]);
        else idx.push(ids[a], ids[c], ids[b]);
      }
    });
  }
  // Four walls.
  const walls: [string, number[], number[], number[]][] = [
    ["face:plate:front", [-W / 2, -D / 2], [W / 2, -D / 2], [0, -1, 0]],
    ["face:plate:right", [W / 2, -D / 2], [W / 2, D / 2], [1, 0, 0]],
    ["face:plate:back", [W / 2, D / 2], [-W / 2, D / 2], [0, 1, 0]],
    ["face:plate:left", [-W / 2, D / 2], [-W / 2, -D / 2], [-1, 0, 0]],
  ];
  for (const [ref, a, b, n] of walls) {
    face(ref, () => {
      const v = [vert([a[0], a[1], 0], n), vert([b[0], b[1], 0], n), vert([b[0], b[1], H], n), vert([a[0], a[1], H], n)];
      idx.push(v[0], v[1], v[2], v[0], v[2], v[3]);
    });
  }
  // The hole's wall: smooth normals pointing into the hole.
  face("face:plate:hole", () => {
    const lo = circle(0), hi = circle(H);
    const ids = lo.map((p, k) => {
      const n = [-(p[0] - HX) / R, -(p[1] - HY) / R, 0];
      return [vert(p, n), vert(hi[k], n)];
    });
    for (let k = 0; k < SEG; k++) {
      const [a0, a1] = ids[k], [b0, b1] = ids[(k + 1) % SEG];
      idx.push(a0, a1, b1, a0, b1, b0);
    }
  });
  const edges: NonNullable<ViewBody["edges"]> = [];
  const line = (pts: number[][]) => edges.push({ ref: `edge:plate:${edges.length}`, points: new Float32Array(pts.flat()) });
  for (const z of [H, 0]) {
    const r = rect(z);
    for (let k = 0; k < 4; k++) line([r[k], r[(k + 1) % 4]]);
  }
  for (const p of rect(0)) line([p, [p[0], p[1], H]]);
  for (const z of [H, 0]) {
    const c = circle(z);
    line([...c, c[0]]);
  }
  return {
    id: "plate", name: "Plate", positions: new Float32Array(pos), normals: new Float32Array(nor), indices: new Uint32Array(idx),
    faces, edges, kind: "solid",
  };
}

function bodyOf(id: string, g: THREE.BufferGeometry, offset: THREE.Vector3, extra: Partial<ViewBody>): ViewBody {
  const pos = (g.getAttribute("position").array as Float32Array).slice();
  for (let i = 0; i < pos.length; i += 3) {
    pos[i] += offset.x;
    pos[i + 1] += offset.y;
    pos[i + 2] += offset.z;
  }
  return { id, name: id, positions: pos, indices: new Uint32Array(g.getIndex()!.array), ...extra };
}

interface Swatch {
  preset: MaterialPreset;
  /** World bounds of the swatch, for framing and its label. */
  box: THREE.Box3;
}

/**
 * Swatches in rows and columns along the iso view's screen axes (right is
 * world (1, 1, 0), down the screen is (1, -1, 0)), so in the orthographic
 * board every cell looks alike but for its material.
 */
function swatchBodies(box: THREE.BufferGeometry, lid: THREE.BufferGeometry): { bodies: ViewBody[]; swatches: Swatch[] } {
  const merged = mergeVertices(mergeGeometries(box, lid), 1e-4);
  merged.computeBoundingBox();
  const right = new THREE.Vector3(1, 1, 0).normalize();
  const down = new THREE.Vector3(1, -1, 0).normalize();
  const cols = 5;
  const bodies: ViewBody[] = [];
  const swatches: Swatch[] = [];
  MATERIAL_PRESETS.forEach((preset, i) => {
    const col = i % cols, row = Math.floor(i / cols);
    const at = right.clone().multiplyScalar(col * 175).addScaledVector(down, row * 245);
    // One body per swatch: two polycarbonate bodies would turn transmission off (plan §3.4).
    const tint = preset === "scad-color" ? STEELBLUE.slice(0, 3) as [number, number, number] : null;
    bodies.push(bodyOf(`swatch-${preset}`, merged, at, { appearance: { preset, tint }, kind: "mesh" }));
    swatches.push({ preset, box: merged.boundingBox!.clone().translate(at) });
  });
  return { bodies, swatches };
}

const corners = (b: THREE.Box3): [number, number, number][] => {
  const out: [number, number, number][] = [];
  for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) out.push([x, y, z]);
  return out;
};

function mergeGeometries(a: THREE.BufferGeometry, b: THREE.BufferGeometry): THREE.BufferGeometry {
  const pa = a.toNonIndexed().getAttribute("position").array as Float32Array;
  const pb = b.toNonIndexed().getAttribute("position").array as Float32Array;
  const out = new Float32Array(pa.length + pb.length);
  out.set(pa);
  out.set(pb, pa.length);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(out, 3));
  return g;
}

/** Mounts the harness over the page; a second call replaces the first. */
export async function mount(page: HTMLElement, opts: HarnessOptions): Promise<Harness> {
  current?.unmount();
  let o: HarnessOptions = { layout: "enclosure", theme: "dark", displayMode: "shaded-edges", tier: null, ...opts };
  setGpuTierOverride(o.tier ?? null);
  setAmbientOcclusionOverride(o.ao ?? null);
  // The enclosure and the swatches need the STL; the plate and the empty view do not.
  const { box, lid } = o.stlUrl ? await loadEnclosure(o.stlUrl) : { box: new THREE.BufferGeometry(), lid: new THREE.BufferGeometry() };
  const swatches = o.stlUrl ? swatchBodies(box, lid) : { bodies: [], swatches: [] };
  const sample: ViewBody[] = o.stlUrl
    ? [bodyOf("box", box, new THREE.Vector3(), { color: STEELBLUE, kind: "mesh" }), bodyOf("lid", lid, new THREE.Vector3(), { color: LIGHTGRAY, kind: "mesh" })]
    : [];
  let withEdges: ViewBody[] | null = null;
  const brepSample = () => (withEdges ??= sample.map((b) => ({ ...b, kind: "solid" as const, edges: creaseEdges(b.id, b.positions, b.indices) })));
  // Bodies keep their identity between renders unless an option changes them (the Viewport rebuilds on a new array).
  let cached: { key: string; bodies: ViewBody[] } | null = null;
  const enclosure = () => {
    const key = `${o.preset ?? ""}|${o.edges ?? "mesh"}`;
    if (cached?.key !== key) {
      const base = o.edges === "brep" ? brepSample() : sample;
      cached = { key, bodies: o.preset ? base.map((b) => ({ ...b, color: null, appearance: { preset: o.preset! } })) : base };
    }
    return cached.bodies;
  };

  const host = document.createElement("div");
  host.className = "vp-dev-harness";
  host.style.cssText = `position:fixed;inset:${o.inset ?? 0}px;z-index:9999;display:flex;flex-direction:column;background:var(--bg-app)`;
  page.appendChild(host);
  const labels = document.createElement("div");
  labels.style.cssText = "position:absolute;inset:0;pointer-events:none;z-index:1;font:500 12px/1 var(--font-ui);color:var(--text-secondary)";

  const ref: { current: ViewportHandle | null } = { current: null };
  const hovers: (string | null)[] = [];
  const picks: (string | null)[] = [];
  const candidates: LoggedHit[][] = [];
  const contextMenus: Harness["contextMenus"] = [];
  const doubleClicks: (LoggedHit | null)[] = [];
  const boxSelects: Harness["boxSelects"] = [];
  const logged = (h: ViewportHit | null): LoggedHit | null => (h ? { ref: h.ref, kind: h.kind, depth: h.depth } : null);
  let plate: { key: string; bodies: ViewBody[] } | null = null;
  const plateBodies = (): ViewBody[] => {
    const key = `${o.platePreset ?? ""}|${o.plateTint?.join(",") ?? ""}|${o.plateCopies ?? 1}`;
    if (!plate || plate.key !== key) {
      const appearance = o.platePreset || o.plateTint ? { preset: o.platePreset ?? ("scad-color" as const), tint: o.plateTint ?? null } : undefined;
      const one = { ...plateBody(), appearance };
      const n = o.plateCopies ?? 1;
      plate = {
        key,
        bodies: n <= 1 ? [one] : Array.from({ length: n }, (_, i) => ({
          ...one, id: `plate${i}`, geometryKey: "plate",
          matrix: new Float32Array(new THREE.Matrix4().makeTranslation(i * 110, 0, 0).elements),
        })),
      };
    }
    return plate.bodies;
  };
  const noBodies: ViewBody[] = [];
  let stress: ViewBody[] | null = null;
  let filter: { of: HarnessOptions["pickFilter"]; set: ReadonlySet<PickKind> | "none" } | null = null;
  const pickFilter = () => {
    if (!filter || filter.of !== o.pickFilter) {
      const f = o.pickFilter ?? ["face", "edge", "body"];
      filter = { of: o.pickFilter, set: f === "none" ? "none" : new Set(f) };
    }
    return filter.set;
  };
  const root: Root = createRoot(host);
  const empty = new Set<string>();
  let hiddenSet: { of: string[] | undefined; set: ReadonlySet<string> } = { of: undefined, set: empty };
  const hidden = () => {
    if (hiddenSet.of !== o.hidden) hiddenSet = { of: o.hidden, set: new Set(o.hidden ?? []) };
    return hiddenSet.set;
  };
  // The stand-in sketch point: hit within the query's tolerance on screen.
  let removePickable: (() => void) | null = null;
  const point = new THREE.Vector3();
  const registerPickable = () => {
    removePickable?.();
    removePickable = null;
    const at = o.pickablePoint;
    const ov = ref.current?.overlay();
    if (!at || !ov?.addPickable) return;
    removePickable = ov.addPickable({
      pickKinds: new Set<PickKind>(["sketch-point"]),
      pickEnabled: () => true,
      pick: (q) => {
        point.set(at[0], at[1], at[2]);
        const s = q.toScreen(point);
        if (!s.visible || Math.hypot(s.x - q.pointer.x, s.y - q.pointer.y) > q.tolerancePx) return [];
        const hit: PickHit = { ref: "spoint:test:p1", kind: "sketch-point", point: at, depth: depthAlong(q.ray, point), feature: "test" };
        return [hit];
      },
      boxSelect: (q) => {
        const s = q.toScreen(point.set(at[0], at[1], at[2]));
        const r = q.rect;
        return s.visible && s.x >= r.left && s.x <= r.right && s.y >= r.top && s.y <= r.bottom ? ["spoint:test:p1"] : [];
      },
    });
  };
  let selectedSet: { of: string[] | undefined; set: ReadonlySet<string> } = { of: undefined, set: empty };
  const selected = () => {
    if (selectedSet.of !== o.selected) selectedSet = { of: o.selected, set: new Set(o.selected ?? []) };
    return selectedSet.set;
  };

  const placeLabels = () => {
    const ov = ref.current?.overlay();
    if (!ov || o.layout !== "swatches") {
      labels.replaceChildren();
      return;
    }
    labels.replaceChildren(
      ...swatches.swatches.map(({ preset, box }) => {
        // Centred under the swatch's outline on screen.
        const pts = corners(box).map((c) => ov.project(c));
        const x = (Math.min(...pts.map((p) => p.x)) + Math.max(...pts.map((p) => p.x))) / 2;
        const y = Math.max(...pts.map((p) => p.y));
        const s = document.createElement("span");
        s.textContent = LABEL[preset];
        s.style.cssText = `position:absolute;left:${x}px;top:${y + 6}px;transform:translateX(-50%);white-space:nowrap`;
        return s;
      }),
    );
  };

  /** The world grid: hidden under the material board, shown with the enclosure. */
  const showGrid = (visible: boolean) => {
    const ov = ref.current?.overlay();
    ov?.scene.traverse((x) => {
      if (x.userData.vpGrid) x.visible = visible;
    });
    ov?.render();
  };

  /** Frames the swatch board from its projected outline (its world bounding sphere is far larger). */
  const frameBoard = () => {
    const h = ref.current;
    const ov = h?.overlay();
    if (!h || !ov || o.layout !== "swatches") return;
    showGrid(false);
    const all = new THREE.Box3();
    for (const sw of swatches.swatches) all.union(sw.box);
    const c = all.getCenter(new THREE.Vector3());
    const [, , , r0, theta, phi] = h.getCamera();
    h.setCamera([c.x, c.y, c.z, r0, theta, phi], false);
    const mid = ov.project([c.x, c.y, c.z]);
    let dx = 0, dy = 0;
    for (const sw of swatches.swatches) for (const p of corners(sw.box).map((q) => ov.project(q))) {
      dx = Math.max(dx, Math.abs(p.x - mid.x));
      dy = Math.max(dy, Math.abs(p.y - mid.y));
    }
    const W = ov.dom.clientWidth, H = ov.dom.clientHeight;
    // Orthographic: the picture scales with the orbit radius. Room below for the labels.
    const scale = Math.max(dx / (0.44 * W), (dy + 24) / (0.4 * H));
    h.setCamera([c.x, c.y, c.z, r0 * scale, theta, phi], false);
    ov.render();
  };

  const render = () => {
    const bodies = o.layout === "swatches" ? swatches.bodies : o.layout === "plate" ? plateBodies() : o.layout === "empty" ? noBodies : o.layout === "stress" ? (stress ??= [stressBody()]) : enclosure();
    flushSync(() =>
      root.render(
        <StrictMode>
          <Viewport
            ref={(h) => {
              ref.current = h;
            }}
            bodies={bodies}
            hidden={hidden()}
            showViewControls={o.showViewControls}
            selected={selected()}
            hover={o.hover ?? null}
            highlights={o.highlights}
            originPlanes={o.originPlanes}
            insets={o.insets}
            pickFilter={pickFilter()}
            onPick={(h: ViewportHit | null) => picks.push(h?.ref ?? null)}
            onHover={(h: ViewportHit | null) => hovers.push(h?.ref ?? null)}
            onPickCandidates={(hs: ViewportHit[]) => candidates.push(hs.map((h) => logged(h)!))}
            onContextMenu={(h: ViewportHit | null, at: { x: number; y: number }) => contextMenus.push({ hit: logged(h), at })}
            onDoubleClick={o.logDoubleClicks ? (h: ViewportHit | null) => { doubleClicks.push(logged(h)); return true; } : undefined}
            onBoxSelect={(refs: string[], mode: string) => boxSelects.push({ refs, mode })}
            navPreset="graphicad"
            theme={o.theme ?? "dark"}
            displayMode={o.displayMode}
            projection={o.projection ?? (o.layout === "swatches" ? "orthographic" : o.showViewControls ? undefined : "perspective")}
          />
        </StrictMode>,
      ),
    );
  };
  // The assembly's triads, drawn on the view's overlay.
  let triads: MateTriadLayer | null = null;
  const drawTriads = () => {
    const ov = ref.current?.overlay();
    if (!ov || (!triads && !o.mateTriads?.length)) return;
    triads ??= new MateTriadLayer(ov);
    triads.set(o.mateTriads ?? [], o.theme ?? "dark");
  };
  render();
  drawTriads();
  host.appendChild(labels);
  registerPickable();
  // Two frames: the first fit and the first draw.
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  frameBoard();
  placeLabels();
  ref.current?.overlay()?.onCameraChange(placeLabels);

  const h: Harness = {
    handle: () => ref.current,
    hovers,
    picks,
    candidates,
    contextMenus,
    doubleClicks,
    boxSelects,
    set: (patch) => {
      const layoutChanged = patch.layout !== undefined && patch.layout !== o.layout;
      o = { ...o, ...patch };
      if (patch.tier !== undefined) setGpuTierOverride(patch.tier);
      if (patch.ao !== undefined) setAmbientOcclusionOverride(patch.ao);
      render();
      if (patch.mateTriads !== undefined || patch.theme !== undefined) drawTriads();
      if (patch.pickablePoint !== undefined) registerPickable();
      if (layoutChanged) {
        if (o.layout === "swatches") frameBoard();
        else {
          showGrid(true);
          ref.current?.fit();
        }
      }
      placeLabels();
    },
    edgeLines: () =>
      (o.layout === "swatches" || o.layout === "empty" ? [] : o.layout === "plate" ? plateBodies() : enclosure()).flatMap((b) => (b.edges ?? []).map((e) => ({ body: b.id, ref: e.ref, points: [...e.points] }))),
    unmount: () => {
      removePickable?.();
      triads?.dispose();
      root.unmount();
      host.remove();
      setGpuTierOverride(null);
      setAmbientOcclusionOverride(null);
      if (current === h) current = null;
    },
  };
  current = h;
  return h;
}

/** The mounted harness, for later page.evaluate calls. */
export const harness = () => current;
