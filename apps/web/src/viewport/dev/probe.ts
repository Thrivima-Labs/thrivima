/**
 * Dev-only probes for e2e/viewport.mjs (never imported by the app, never
 * bundled). They read what the user's viewport draws through the C1 handle
 * of the active viewport (C11) and the renderer behind its canvas.
 */
import * as THREE from "three";
import { getActiveViewport } from "../active";
import { viewDebug, type ViewDebugState } from "../debug";
import { thumbnailCaptures } from "../thumbnail";
import { rendererOf } from "../renderer";
import { viewportPalette, type ThemeName } from "../theme";
import type { Vec3 } from "../types";

function active() {
  const h = getActiveViewport();
  const ov = h?.overlay();
  if (!h || !ov) throw new Error("no viewport is mounted");
  const canvas = ov.dom as HTMLCanvasElement;
  const renderer = rendererOf(canvas);
  if (!renderer) throw new Error("the viewport's canvas has no known renderer");
  return { h, ov, canvas, renderer };
}

/** RGBA bytes at CSS px (x, y from the top-left) of what the renderer just drew. */
function readPixel(renderer: THREE.WebGLRenderer, x: number, y: number): number[] {
  const gl = renderer.getContext();
  const dpr = renderer.getPixelRatio();
  const px = new Uint8Array(4);
  gl.readPixels(Math.floor(x * dpr), Math.floor(gl.drawingBufferHeight - 1 - y * dpr), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  return [...px];
}

/**
 * Plan §3.14 check 1: an unlit, not tone-mapped quad in CSS "steelblue"
 * drawn by the viewport's renderer reads back (70, 130, 180) when colour
 * management is right. The next frame redraws the scene.
 */
export function steelblueReadback(): number[] {
  const { ov, canvas, renderer } = active();
  const scene = new THREE.Scene();
  const geo = new THREE.PlaneGeometry(2, 2);
  const mat = new THREE.MeshBasicMaterial({ color: "steelblue", toneMapped: false });
  scene.add(new THREE.Mesh(geo, mat));
  renderer.render(scene, new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1));
  const px = readPixel(renderer, canvas.clientWidth / 2, canvas.clientHeight / 2);
  geo.dispose();
  mat.dispose();
  ov.render();
  return px;
}

/** The scene's background at the top and bottom rows (the in-scene gradient). */
export function backgroundReadback(): { top: number[]; bottom: number[] } {
  const { ov, canvas, renderer } = active();
  renderer.render(ov.scene, ov.camera());
  const x = 4;
  return { top: readPixel(renderer, x, 0), bottom: readPixel(renderer, x, canvas.clientHeight - 1) };
}

/** World points to CSS px in the active view. */
export function project(points: Vec3[]): { x: number; y: number; visible: boolean }[] {
  const { ov } = active();
  return points.map((p) => ov.project(p));
}

/** The active camera: type, field of view, clip planes and C1 state. */
export function camera() {
  const { h, ov, renderer } = active();
  const cam = ov.camera() as THREE.PerspectiveCamera | THREE.OrthographicCamera;
  return {
    type: cam.type,
    fov: cam instanceof THREE.PerspectiveCamera ? cam.fov : null,
    near: cam.near,
    far: cam.far,
    state: h.getCamera(),
    toneMapping: renderer.toneMapping,
    outputColorSpace: renderer.outputColorSpace,
    // three always asks for an alpha-capable context; `alpha: false` makes it clear opaque.
    clearAlpha: renderer.getClearAlpha(),
  };
}

/** setCamera then getCamera, with or without the animation; resolves once it has landed. */
export async function cameraRoundTrip(state: [number, number, number, number, number, number], animate: boolean) {
  const { h } = active();
  h.setCamera(state, animate);
  if (animate) await new Promise((r) => setTimeout(r, 600));
  return h.getCamera();
}

/** Lights and helpers in the active scene, for the "deleted rig" check (plan §3.3). */
export function sceneInventory() {
  const { ov } = active();
  const kinds: Record<string, number> = {};
  ov.scene.traverse((o) => {
    if ((o as THREE.Light).isLight || o.type === "AxesHelper" || o.type === "GridHelper") kinds[o.type] = (kinds[o.type] ?? 0) + 1;
  });
  const lights = ov.scene.getObjectsByProperty("type", "DirectionalLight") as THREE.DirectionalLight[];
  const key = lights[0];
  return {
    kinds,
    keyParent: key?.parent?.type ?? null,
    keyTargetParent: key?.target.parent?.type ?? null,
    lightParents: lights.map((l) => l.parent?.type ?? null),
    targetParents: lights.map((l) => l.target.parent?.type ?? null),
    environment: !!ov.scene.environment,
    background: ov.scene.background ? (ov.scene.background as THREE.Texture).colorSpace : null,
  };
}

/** World bounds of the bodies drawn in the active view (physical-material meshes only). */
export function modelBounds(): { min: Vec3; max: Vec3 } | null {
  const { ov } = active();
  const box = new THREE.Box3();
  ov.scene.traverseVisible((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh && (m.material as THREE.Material).type === "MeshPhysicalMaterial") box.expandByObject(m);
  });
  return box.isEmpty() ? null : { min: box.min.toArray(), max: box.max.toArray() };
}

/** GPU objects the active view's renderer holds (three's own counters). */
export function memory(): { geometries: number; textures: number; programs: number } {
  const { renderer } = active();
  return { ...renderer.info.memory, programs: renderer.info.programs?.length ?? 0 };
}

/**
 * The active view's scene drawn afresh, for pixel reads in the same task.
 * It leaves out the triad and labels, so the next frame redraws the lot.
 */
function drawn() {
  const a = active();
  a.renderer.render(a.ov.scene, a.ov.camera());
  a.ov.render();
  return a;
}

/** RGBA bytes at CSS px points (from the canvas's top-left) of the active view. */
export function pixels(at: { x: number; y: number }[]): number[][] {
  const { renderer } = drawn();
  return at.map((p) => readPixel(renderer, p.x, p.y));
}

/** The device pixels within `radius` CSS px of each point, as RGBA rows. */
function windows(at: { x: number; y: number }[], radius: number): Uint8Array[] {
  const { renderer } = drawn();
  const gl = renderer.getContext();
  const dpr = renderer.getPixelRatio();
  const r = Math.ceil(radius * dpr);
  const w = 2 * r + 1;
  return at.map((p) => {
    const buf = new Uint8Array(w * w * 4);
    gl.readPixels(Math.floor(p.x * dpr) - r, Math.floor(gl.drawingBufferHeight - 1 - p.y * dpr) - r, w, w, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    return buf;
  });
}

/**
 * For each point, the pixel within `radius` CSS px that is closest to `rgb`
 * (smallest largest-channel difference): is a highlight colour drawn there?
 */
export function closestTo(rgb: number[], at: { x: number; y: number }[], radius: number): { px: number[]; diff: number }[] {
  return windows(at, radius).map((buf) => {
    let best = { px: [0, 0, 0, 0], diff: Infinity };
    for (let i = 0; i < buf.length; i += 4) {
      const d = Math.max(Math.abs(buf[i] - rgb[0]), Math.abs(buf[i + 1] - rgb[1]), Math.abs(buf[i + 2] - rgb[2]));
      if (d < best.diff) best = { px: [...buf.subarray(i, i + 4)], diff: d };
    }
    return best;
  });
}

/** For each point, the darkest pixel within `radius` CSS px, as (r + g + b) / 3: how dark an edge drawn there is. */
export function darkestNear(at: { x: number; y: number }[], radius: number): number[] {
  return windows(at, radius).map((buf) => {
    let min = 255;
    for (let i = 0; i < buf.length; i += 4) min = Math.min(min, (buf[i] + buf[i + 1] + buf[i + 2]) / 3);
    return min;
  });
}

/** A viewport colour token as sRGB bytes in a theme (what a chrome line in that colour reads back as). */
export function token(theme: ThemeName, name: string): number[] {
  const c = viewportPalette(theme).tone(name).color.getRGB({ r: 0, g: 0, b: 0 }, THREE.SRGBColorSpace);
  return [c.r, c.g, c.b].map((v) => Math.round(v * 255));
}

/**
 * Plan §3.14 check 4: the width, CSS px, of the highlight line drawn in
 * `rgb` across the screen segment from world point `a` to `b`, at its
 * middle. Down the pixel column (or along the row, for a steep line)
 * through the middle it counts the run of pixels within `tol` of `rgb`,
 * adds the coverage of the anti-aliased pixel at each end of the run (its
 * position between the halo, blended over the face beyond it, and `rgb`),
 * and turns that length into the width across the line: × |cos| of the
 * angle between the column and the line's normal.
 */
export function lineWidthAcross(a: Vec3, b: Vec3, rgb: number[], theme: ThemeName, tol = 40): { width: number; run: number; ends: number[]; dpr: number } {
  const { ov, renderer } = drawn();
  const pa = ov.project(a), pb = ov.project(b);
  const len = Math.hypot(pb.x - pa.x, pb.y - pa.y) || 1;
  const dx = (pb.x - pa.x) / len, dy = (pb.y - pa.y) / len;
  const gl = renderer.getContext();
  const dpr = renderer.getPixelRatio();
  const R = Math.ceil(10 * dpr);
  const w = 2 * R + 1;
  const cx = Math.round(((pa.x + pb.x) / 2) * dpr), cy = Math.round(gl.drawingBufferHeight - 1 - ((pa.y + pb.y) / 2) * dpr);
  const buf = new Uint8Array(w * w * 4);
  gl.readPixels(cx - R, cy - R, w, w, gl.RGBA, gl.UNSIGNED_BYTE, buf);
  // A flat line is crossed by its pixel column, a steep one by its row.
  const vertical = Math.abs(dx) >= Math.abs(dy);
  const px = (k: number) => {
    const x = vertical ? R : k, y = vertical ? k : R;
    const i = (y * w + x) * 4;
    return [buf[i], buf[i + 1], buf[i + 2]];
  };
  const near = (c: number[]) => Math.max(Math.abs(c[0] - rgb[0]), Math.abs(c[1] - rgb[1]), Math.abs(c[2] - rgb[2])) <= tol;
  let i0 = -1, i1 = -1;
  for (let k = 0, run = 0; k < w; k++) {
    run = near(px(k)) ? run + 1 : 0;
    if (run && run > i1 - i0 + 1 - (i0 < 0 ? 1 : 0)) [i0, i1] = [k - run + 1, k];
  }
  if (i0 < 0) return { width: 0, run: 0, ends: [], dpr };
  const halo = viewportPalette(theme).tone("--select-halo");
  const h = halo.color.getRGB({ r: 0, g: 0, b: 0 }, THREE.SRGBColorSpace);
  /** Coverage of the end pixel at k, next to the run, with the face `beyond` it. */
  const cover = (k: number, beyond: number) => {
    if (k < 0 || k >= w || beyond < 0 || beyond >= w) return 0;
    const f = px(beyond);
    const H = [h.r * 255, h.g * 255, h.b * 255].map((v, j) => halo.alpha * v + (1 - halo.alpha) * f[j]);
    const c = px(k);
    const sh = rgb.map((v, j) => v - H[j]);
    const t = (sh[0] * (c[0] - H[0]) + sh[1] * (c[1] - H[1]) + sh[2] * (c[2] - H[2])) / Math.max(1, sh[0] ** 2 + sh[1] ** 2 + sh[2] ** 2);
    return Math.min(1, Math.max(0, t));
  };
  const reach = Math.ceil(3 * dpr);
  const ends = [cover(i0 - 1, i0 - 1 - reach), cover(i1 + 1, i1 + 1 + reach)];
  const length = i1 - i0 + 1 + ends[0] + ends[1];
  // The column meets the line's normal at the angle the line makes with the horizontal.
  const cos = vertical ? Math.abs(dx) : Math.abs(dy);
  return { width: (length * cos) / dpr, run: i1 - i0 + 1, ends, dpr };
}

/** UX-E: world points to CSS px with occlusion (OverlayContext.project with { occlusion: true }). */
export function projectOccluded(points: Vec3[]) {
  const { ov } = active();
  return points.map((p) => ov.project(p, { occlusion: true }));
}

/** The DOM labels of the origin planes that are shown, by text. */
export function planeLabels(): string[] {
  const { ov } = active();
  const host = ov.dom.parentElement;
  return [...(host?.querySelectorAll<HTMLElement>(".vp-plane-label") ?? [])].filter((e) => e.style.display !== "none").map((e) => e.textContent ?? "");
}

/** The active view's internals (AO, pixel ratio, guard, cube hover, pivot, shared geometry). */
export function viewState(): ViewDebugState {
  const { h } = active();
  const d = viewDebug(h);
  if (!d) throw new Error("the view has no debug hooks");
  return d.state();
}

/** The surface point under CSS px (x, y) of the canvas that the wheel zooms toward, or null. */
export function surfaceUnder(x: number, y: number): [number, number, number] | null {
  const { h } = active();
  return viewDebug(h)?.surface(x, y) ?? null;
}

/** What a click (or a hover) at CSS px (x, y) of the active view picks, and how long it took, ms. */
export function pickAt(x: number, y: number, hover = false): { ref: string | null; depth: number | null; ms: number } | null {
  const { h } = active();
  return viewDebug(h)?.pick(x, y, hover) ?? null;
}

/** RGBA bytes at CSS px points of a frame drawn exactly as the loop draws it (ambient occlusion included). */
export function framePixels(at: { x: number; y: number }[]): number[][] {
  const { h, renderer } = active();
  viewDebug(h)?.redraw();
  return at.map((p) => readPixel(renderer, p.x, p.y));
}

/** Thumbnails taken so far in this page: a capture inside a "nothing is drawn" window explains its draws. */
export const thumbnails = () => thumbnailCaptures();

/** Loses the WebGL context and, after `ms`, restores it (WEBGL_lose_context), like a driver reset. */
export async function loseAndRestoreContext(ms = 300): Promise<{ lost: boolean; restored: boolean }> {
  const { canvas, renderer } = active();
  const ext = renderer.getContext().getExtension("WEBGL_lose_context");
  if (!ext) throw new Error("WEBGL_lose_context is not available");
  let lost = false, restored = false;
  canvas.addEventListener("webglcontextlost", () => (lost = true), { once: true });
  canvas.addEventListener("webglcontextrestored", () => (restored = true), { once: true });
  ext.loseContext();
  await new Promise((r) => setTimeout(r, ms));
  ext.restoreContext();
  await new Promise((r) => setTimeout(r, ms));
  return { lost, restored };
}

/** The view cube's hit area in CSS px from the canvas's top-left, and the canvas size. */
export function cubeBox() {
  const { canvas } = active();
  const host = canvas.parentElement!.getBoundingClientRect();
  const c = canvas.getBoundingClientRect();
  return { canvas: { left: c.left, top: c.top, width: c.width, height: c.height }, host: { left: host.left, top: host.top, width: host.width, height: host.height } };
}
