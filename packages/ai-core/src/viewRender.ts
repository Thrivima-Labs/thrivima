/**
 * A picture of the model without a browser, for MCP's `capture_view`: the
 * same meshes the app draws, rasterised in software, so an agent asks with
 * what it sees and a person can judge a design by it. The app captures with
 * its own WebGL renderer instead; this is the headless twin, and it shades
 * with the same material presets (materialPresets.ts).
 *
 * How a pixel is made (docs/design/render-realism.md):
 * - Deferred: every triangle is rasterised first (depth, normal, which mesh),
 *   then each visible sample is shaded once, so overdraw in a 300-part
 *   assembly costs depth tests, not lighting.
 * - Supersampled (quality: 1×1, 2×2 or 4×4 samples a pixel) and done in
 *   horizontal bands, so a 4×4 hero shot never holds the whole big buffer.
 * - Lit by a key, fill and rim light fixed to the camera, a sky/ground
 *   hemisphere, and a procedural studio environment the reflection vector
 *   reads (metals reflect it; dielectrics get it Fresnel-weighted). GGX
 *   highlights, a clearcoat lobe, Khronos PBR Neutral tone mapping (the
 *   app's).
 * - A contact shadow under the model: the parts seen from above, offset away
 *   from the key light, darkest where they touch the ground and blurred more
 *   the higher they are; a depth-based ambient occlusion pass darkens creases.
 * - Outlines where depth jumps or one part meets another, as before, so the
 *   picture still reads as a drawing an agent can point at; highlighted
 *   meshes keep the selection colour.
 *
 * PNG encoding takes the host's deflate (node:zlib in MCP).
 */
import { opacityOf } from "./appearance";
import { hexToSrgb, PRESET_EXTRA_HEX, PRESETS, presetFor, type PresetDef } from "./materialPresets";
import type { Vec3 } from "./types";

/** How a mesh looks: a preset (id or BOM material name) and an optional tint, or explicit values over either. */
export interface RenderAppearance {
  preset?: string | null;
  /** sRGB 0..1; replaces the preset's colour (a part colour, an OpenSCAD `color()`). */
  tint?: readonly [number, number, number] | null;
  /** sRGB 0..1; an explicit colour, as `tint`. */
  rgb?: readonly [number, number, number] | null;
  metalness?: number;
  roughness?: number;
  /** Display opacity: 0 (hidden) to 1 (opaque); absent means 1. */
  opacity?: number;
}

export interface RenderMesh {
  positions: ArrayLike<number>;
  indices: ArrayLike<number>;
  /** Per-vertex normals (kernel meshes carry them): smooth shading on curved faces. Flat per triangle without. */
  normals?: ArrayLike<number> | null;
  /** Drawn in the selection colour: what the question is about. */
  highlight?: boolean;
  /** Its material; without one, CAD satin (the app's default part look). */
  appearance?: RenderAppearance | null;
  /** Per-vertex sRGB colour (0…1, three per vertex), e.g. an analysis field; drawn matte in place of the material colour. */
  colors?: ArrayLike<number> | null;
  /** Display opacity (0 hidden .. 1 opaque); overrides appearance.opacity when set. */
  opacity?: number;
}

function meshOpacity(m: RenderMesh): number {
  const raw = typeof m.opacity === "number" && Number.isFinite(m.opacity)
    ? m.opacity
    : typeof m.appearance?.opacity === "number" && Number.isFinite(m.appearance.opacity)
      ? m.appearance.opacity
      : 1;
  return Math.min(1, Math.max(0, raw));
}

/**
 * What a part is drawn with, from what the document stores, in the app's
 * order (AssemblyStudio): a BOM material wins; else the material and colour
 * set on the part in its Component (`collections.parts[id]`: the colour
 * tints the material); else null, which draws CAD satin.
 */
export function partLook(o: { bomMaterial?: unknown; part?: unknown }): RenderAppearance | null {
  const p = o.part && typeof o.part === "object" ? (o.part as { material?: unknown; color?: unknown; appearance?: unknown }) : null;
  const opacity = opacityOf(p);
  const opField = opacity < 1 ? { opacity } : {};
  if (typeof o.bomMaterial === "string" && presetFor(o.bomMaterial)) return { preset: o.bomMaterial, ...opField };
  const material = typeof p?.material === "string" && presetFor(p.material) ? p.material : null;
  const c = Array.isArray(p?.color) && p.color.length >= 3 && p.color.slice(0, 3).every((v) => typeof v === "number" && Number.isFinite(v)) ? (p.color.slice(0, 3) as number[]) : null;
  const tint = c ? ([0, 1, 2].map((i) => Math.min(1, Math.max(0, c[i]))) as [number, number, number]) : null;
  if (!material && !tint && opacity >= 1) return null;
  return { ...(material ? { preset: material } : {}), ...(tint ? { tint } : {}), ...opField };
}

type Collections = Record<string, Record<string, unknown>>;
interface LookDoc { tabs: Record<string, { kind: { type: string; collections?: Collections } }> }

/**
 * A resolver of each part's look in `doc`, by the part's own source (its
 * Component tab and part id), as partLook orders it: the BOM's material,
 * else the Component's material and colour. Parts of another document
 * (a `version` on the source) have no look here: null, CAD satin.
 * Keyed by the source, never by the instance that holds it, so a part
 * keeps its look however deep in sub-assemblies it sits.
 */
export function lookIn(doc: LookDoc): (src: { tab: string; part?: string; version?: string | null }) => RenderAppearance | null {
  const bom: Record<string, Record<string, unknown>> = {};
  for (const t of Object.values(doc.tabs)) if (t.kind.type === "bom") Object.assign(bom, t.kind.collections?.properties ?? {});
  return (src) => {
    if (src.version !== undefined || !src.part) return null;
    const t = doc.tabs[src.tab];
    const parts = t?.kind.type === "part_studio" ? (t.kind.collections?.parts ?? {}) : {};
    return partLook({ bomMaterial: bom[`${src.tab}:${src.part}`]?.material, part: parts[src.part] });
  };
}

export type ViewName = "iso" | "front" | "back" | "top" | "bottom" | "left" | "right";
export type RenderQuality = "draft" | "standard" | "hero";

export interface RenderOptions {
  width?: number;
  height?: number;
  view?: ViewName;
  /** draft: 1 sample a pixel, small shadow map, no AO; standard (default): 2×2; hero: 4×4, finer shadow and AO. */
  quality?: RenderQuality;
  /** A perspective camera (default orthographic, the agent's measuring view). */
  perspective?: boolean;
  /** Vertical field of view in degrees for `perspective` (default 30). */
  fov?: number;
  /** The contact shadow on the ground (default on). */
  shadow?: boolean;
  /** Height (Z) of the ground the shadow falls on; default the model's lowest point, so it stands on it. */
  ground?: number;
  /** Outlines at silhouettes, steps and where parts meet (default on). */
  outlines?: boolean;
  /**
   * Zebra analysis instead of materials: black and white bands reflected in
   * the normals. Bands run on unbroken across a curvature-continuous seam,
   * kink across a tangent-only one and break at a crease. No occlusion pass.
   */
  zebra?: boolean;
  /**
   * What the camera fits (default: every mesh). `meshes`: only these (indices
   * into the list; the rest is still drawn, and may leave the picture), so a
   * tall mast does not shrink the vehicle under it. `target` / `radius`: the
   * sphere to fit, given outright; either one alone replaces only itself.
   */
  frame?: { meshes?: readonly number[] | null; target?: Vec3 | null; radius?: number | null };
}

/** What a picture was fitted to. */
export interface Framed {
  /** all: every mesh; meshes: the `frame.meshes` subset; target: an explicit target or radius. */
  by: "all" | "meshes" | "target";
  target: Vec3;
  radius: number;
  /** Meshes inside the fitted bounds (all of them for `all`). */
  meshes: number;
}

/** Per quality: samples per pixel side, contact shadow map size, AO samples (0: off). */
export const QUALITIES: Readonly<Record<RenderQuality, { ss: number; shadowRes: number; ao: number }>> = {
  draft: { ss: 1, shadowRes: 128, ao: 0 },
  standard: { ss: 2, shadowRes: 256, ao: 8 },
  hero: { ss: 4, shadowRes: 512, ao: 16 },
};

/** Zebra bands per half turn of the reflection vector, and their linear brightness. */
const ZEBRA_BANDS = 36;
const ZEBRA_LIGHT = 0.82;
const ZEBRA_DARK = 0.015;

/** Directions from the target to the eye, Z up (the app's convention). */
const VIEWS: Record<ViewName, { dir: Vec3; up: Vec3 }> = {
  iso: { dir: [1, -1, 1], up: [0, 0, 1] },
  front: { dir: [0, -1, 0], up: [0, 0, 1] },
  back: { dir: [0, 1, 0], up: [0, 0, 1] },
  top: { dir: [0, 0, 1], up: [0, 1, 0] },
  bottom: { dir: [0, 0, -1], up: [0, -1, 0] },
  left: { dir: [-1, 0, 0], up: [0, 0, 1] },
  right: { dir: [1, 0, 0], up: [0, 0, 1] },
};

const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

export interface Rendered {
  width: number;
  height: number;
  rgba: Uint8Array;
  /** The pose drawn, in the same shape as the app's camera context. */
  camera: { position: Vec3; target: Vec3; up: Vec3; projection: "orthographic" | "perspective"; fov?: number };
  /** Pixels covered by the model (an empty picture is a mistake worth saying). */
  covered: number;
  /** What was drawn and how long it took, for budgets and the reply. */
  stats: { quality: RenderQuality; samples: number; triangles: number; ms: number };
  /** What the camera was fitted to. */
  framed: Framed;
}

const BACKGROUND = [246, 247, 249];
const HIGHLIGHT = [240, 150, 60];
const LINE = [40, 46, 56];

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
const LUT_N = 1 << 16;
let srgbLut: Uint8Array | null = null;
/** Linear 0..1 → sRGB byte, fine enough that the background round-trips exactly. */
function lut(): Uint8Array {
  if (!srgbLut) {
    srgbLut = new Uint8Array(LUT_N + 1);
    for (let i = 0; i <= LUT_N; i++) srgbLut[i] = Math.round(Math.min(1, Math.max(0, toSrgb(i / LUT_N))) * 255);
  }
  return srgbLut;
}

/** A mesh's material, resolved to the numbers the shader reads (linear colour). */
interface Mat {
  r: number; g: number; b: number;
  metal: number; rough: number;
  spec: number;
  cc: number; ccRough: number;
  sheen: number; sr: number; sg: number; sb: number;
  emit: number;
  highlight: boolean;
}

function resolveMat(m: RenderMesh): Mat {
  const a = m.appearance ?? null;
  const def: Readonly<PresetDef> = PRESETS[(a?.preset && presetFor(a.preset)) || (a?.tint || a?.rgb ? "scad-color" : "cad-satin")];
  let srgb: readonly number[] = a?.rgb ?? a?.tint ?? hexToSrgb(def.hex);
  let metal = a?.metalness ?? def.metalness;
  let rough = a?.roughness ?? def.roughness;
  let cc = def.clearcoat ?? 0, ccRough = def.clearcoatRoughness ?? 0.3, spec = def.specularIntensity ?? 1;
  let emit = 0;
  if (m.colors && !m.highlight) {
    // A field's colours must read true: matte, no metal, little gloss.
    [metal, rough, cc, ccRough, spec] = [0, 0.7, 0, 0.3, 0.35];
  }
  if (m.highlight) {
    // The selection colour, lit like satin plastic with a little glow, so the shadow side still reads orange.
    srgb = HIGHLIGHT.map((v) => v / 255);
    [metal, rough, cc, ccRough, spec, emit] = [0, 0.45, 0.2, 0.3, 0.6, 0.18];
  }
  const sheenRgb = def.sheenToken ? hexToSrgb(PRESET_EXTRA_HEX[def.sheenToken] ?? "#ffffff") : [1, 1, 1];
  return {
    r: toLinear(srgb[0]), g: toLinear(srgb[1]), b: toLinear(srgb[2]),
    metal: Math.min(1, Math.max(0, metal)), rough: Math.min(1, Math.max(0.03, rough)), spec,
    cc, ccRough: Math.max(0.03, ccRough),
    sheen: m.highlight ? 0 : (def.sheen ?? 0), sr: toLinear(sheenRgb[0]), sg: toLinear(sheenRgb[1]), sb: toLinear(sheenRgb[2]),
    emit, highlight: !!m.highlight,
  };
}

// ------------------------------------------------------------------ lights

/**
 * The rig, in camera space (x right, y up, z into the screen): directions
 * toward each light, colour × intensity. Key from the upper left, 35° off the
 * view axis; fill from the lower right at a quarter of it; rim from behind
 * and above at 40 %, which separates the silhouette from the background.
 */
function rig(): { dir: Vec3; col: Vec3 }[] {
  const tilt = (deg: number, sx: number, sy: number): Vec3 => {
    const a = (deg * Math.PI) / 180;
    const l = Math.hypot(sx, sy);
    return norm([(Math.sin(a) * sx) / l, (Math.sin(a) * sy) / l, -Math.cos(a)]);
  };
  const KEY = 2.15;
  return [
    { dir: tilt(35, -0.62, 0.78), col: [KEY * 1.0, KEY * 0.97, KEY * 0.92] },
    { dir: tilt(55, 0.95, -0.3), col: [KEY * 0.25 * 0.9, KEY * 0.25 * 0.95, KEY * 0.25 * 1.05] },
    { dir: norm([0.35, 0.75, 0.55]), col: [KEY * 0.4, KEY * 0.4, KEY * 0.4] },
  ];
}

/**
 * The studio the reflections see (linear radiance), for a direction given by
 * its elevation `e` (world-up component, -1..1) and its azimuth `phi` around
 * world up (radians; 0 toward the camera, positive to its right). A white
 * sweep floor, a darker band at the horizon (the line that makes polished
 * metal read as metal), a sky brightening to the ceiling, and softboxes placed
 * relative to the camera: a large key box high at the front left, a tall
 * strip at the right, a thinner one at the left, a strip behind the model.
 * Tall strips are what draw the vertical highlights on a turned part. Rough
 * surfaces see everything blurred: edges widen and contrast falls toward the
 * average.
 */
function envAt(e: number, phi: number, rough: number): number {
  const soft = 0.04 + rough * 0.9;
  const w = soft * 0.6;
  let v = e < 0 ? 0.5 - 0.36 * smooth(-0.5 - w, -0.04, e) : 0.14 + 0.3 * smooth(0, 0.4 + w, e) + 0.3 * smooth(0.6, 0.95, e);
  for (let i = 0; i < SOFTBOXES.length; i += 5) v += softbox(phi, e, soft, SOFTBOXES[i], SOFTBOXES[i + 1], SOFTBOXES[i + 2], SOFTBOXES[i + 3], SOFTBOXES[i + 4]);
  return v * (1 - rough * 0.35) + 0.55 * rough * 0.35;
}

/** The softboxes: centre azimuth, half-width, lowest and highest elevation, power. */
const SOFTBOXES = [-0.75, 0.42, 0.25, 0.95, 2.6, 1.25, 0.13, -0.55, 0.7, 2.2, -1.75, 0.08, -0.4, 0.6, 1.4, Math.PI, 0.3, 0.05, 0.8, 1.2];

function smooth(a: number, b: number, x: number): number {
  const t = x <= a ? 0 : x >= b ? 1 : (x - a) / (b - a);
  return t * t * (3 - 2 * t);
}

/** A softbox: a window in azimuth (half-width hw) and elevation (e0..e1), feathered by roughness. */
function softbox(phi: number, e: number, soft: number, p0: number, hw: number, e0: number, e1: number, power: number): number {
  let d = Math.abs(phi - p0);
  if (d > Math.PI) d = 2 * Math.PI - d;
  if (d >= hw + soft || e <= e0 - soft || e >= e1 + soft) return 0;
  return power * (hw / (hw + soft)) * (1 - smooth(hw * 0.7, hw + soft, d)) * smooth(e0 - soft, e0 + 0.02, e) * (1 - smooth(e1 - 0.02, e1 + soft, e));
}

/** Hemisphere ambient by the world-up component of the normal: sky above, a warm bounce below. */
const HEMI_SKY: Vec3 = [0.46, 0.49, 0.54];
const HEMI_GROUND: Vec3 = [0.16, 0.15, 0.14];

/** Khronos PBR Neutral (the app's tone mapping), in place on a 3-array. */
function neutral(c: Float64Array) {
  const start = 0.76, desat = 0.15;
  const x = Math.min(c[0], c[1], c[2]);
  const off = x < 0.08 ? x - 6.25 * x * x : 0.04;
  c[0] -= off; c[1] -= off; c[2] -= off;
  const peak = Math.max(c[0], c[1], c[2]);
  if (peak < start) return;
  const d = 1 - start;
  const np = 1 - (d * d) / (peak + d - start);
  const s = np / peak;
  c[0] *= s; c[1] *= s; c[2] *= s;
  const g = 1 - 1 / (desat * (peak - np) + 1);
  c[0] += (np - c[0]) * g; c[1] += (np - c[1]) * g; c[2] += (np - c[2]) * g;
}

/** GGX D × Smith visibility (height-correlated), times π so a white lobe and Lambert share a scale. */
function ggx(nh: number, nl: number, nv: number, rough: number): number {
  const a = rough * rough, a2 = a * a;
  const d = nh * nh * (a2 - 1) + 1;
  const D = a2 / (d * d);
  const vis = 0.5 / (nl * Math.sqrt(nv * nv * (1 - a2) + a2) + nv * Math.sqrt(nl * nl * (1 - a2) + a2) + 1e-6);
  return D * vis;
}

/** Split-sum environment BRDF (Karis' analytic fit): [scale on F0, bias]. */
function envBrdf(nv: number, rough: number, out: Float64Array) {
  const r0 = rough * -1 + 1, r1 = rough * -0.0275 + 0.0425, r2 = rough * -0.572 + 1.04, r3 = rough * 0.022 - 0.04;
  const a004 = Math.min(r0 * r0, Math.exp(-6.4325 * nv)) * r0 + r1; // exp2(-9.28 nv)
  out[0] = a004 * -1.04 + r2;
  out[1] = a004 * 1.04 + r3;
}

// ------------------------------------------------------------------ render

/** Draw `meshes` from a named view, fitted with a margin. */
export function renderView(meshes: readonly RenderMesh[], o: RenderOptions = {}): Rendered {
  const t0 = performance.now();
  const W = Math.max(16, Math.min(2048, Math.round(o.width ?? 1024)));
  const H = Math.max(16, Math.min(2048, Math.round(o.height ?? 768)));
  const quality: RenderQuality = o.quality && QUALITIES[o.quality] ? o.quality : "standard";
  const Q = QUALITIES[quality];
  const ss = Q.ss;
  const SW = W * ss, SH = H * ss;
  const persp = !!o.perspective;
  const fovDeg = Math.min(100, Math.max(5, o.fov ?? 30));
  const v = VIEWS[o.view ?? "iso"] ?? VIEWS.iso;
  const fwd = norm(v.dir.map((x) => -x) as Vec3);
  const right = norm(cross(fwd, v.up));
  const up = cross(right, fwd);

  // Bounds of everything visible (skipping opacity <= 0.001 hidden items), and of what the camera fits.
  const opacities = meshes.map(meshOpacity);
  const hasTranslucent = opacities.some((op) => op > 0.001 && op < 0.99);
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  const flo: Vec3 = [Infinity, Infinity, Infinity];
  const fhi: Vec3 = [-Infinity, -Infinity, -Infinity];
  const subset = o.frame?.meshes?.length ? new Set(o.frame.meshes) : null;
  let nV = 0, nT = 0, nFit = 0, nVisible = 0;
  meshes.forEach((m, mi) => {
    if (opacities[mi] <= 0.001) return;
    nVisible++;
    const P = m.positions;
    const fit = !subset || subset.has(mi);
    if (fit && P.length >= 3) nFit++;
    for (let i = 0; i + 2 < P.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        const x = P[i + k];
        if (x < lo[k]) lo[k] = x;
        if (x > hi[k]) hi[k] = x;
        if (fit && x < flo[k]) flo[k] = x;
        if (fit && x > fhi[k]) fhi[k] = x;
      }
    }
    nV += Math.floor(P.length / 3);
    nT += Math.floor(m.indices.length / 3);
  });
  const empty = !Number.isFinite(lo[0]);
  // A subset with nothing in it fits everything, as without one.
  const bySubset = !!subset && Number.isFinite(flo[0]);
  const [blo, bhi] = bySubset ? [flo, fhi] : [lo, hi];
  const ft = o.frame?.target, fr = o.frame?.radius;
  const explicitT = !!ft && ft.length === 3 && ft.every(Number.isFinite);
  const explicitR = typeof fr === "number" && Number.isFinite(fr) && fr > 0;
  const target: Vec3 = explicitT ? [ft![0], ft![1], ft![2]] : empty ? [0, 0, 0] : [(blo[0] + bhi[0]) / 2, (blo[1] + bhi[1]) / 2, (blo[2] + bhi[2]) / 2];
  const radius = explicitR ? fr! : empty ? 50 : Math.max(1e-6, Math.hypot(bhi[0] - blo[0], bhi[1] - blo[1], bhi[2] - blo[2]) / 2);
  const framed: Framed = { by: explicitT || explicitR ? "target" : bySubset ? "meshes" : "all", target, radius, meshes: bySubset ? nFit : nVisible };
  // The bounding sphere fills 85 % of the shorter side; in perspective, of the shorter side's angle.
  const halfV = (fovDeg * Math.PI) / 360;
  const focal = H / 2 / Math.tan(halfV); // final pixels
  const halfShort = W >= H ? halfV : Math.atan((W / H) * Math.tan(halfV));
  const dist = persp ? radius / Math.sin(0.85 * halfShort) : radius * 3;
  const position: Vec3 = [target[0] - fwd[0] * dist, target[1] - fwd[1] * dist, target[2] - fwd[2] * dist];
  const scale = (0.85 * Math.min(W, H)) / (2 * radius); // ortho: final pixels per unit
  const scaleS = scale * ss, focalS = focal * ss;

  // ---- vertices to screen (supersampled pixels) and camera-space normals, all meshes in one buffer.
  const VX = new Float32Array(nV), VY = new Float32Array(nV);
  const VD = new Float64Array(nV); // nearness: larger is closer (-z in ortho, 1/z in perspective), linear in screen space
  const VN = new Float32Array(nV * 3);
  const TI = new Uint32Array(nT * 3);
  const TM = new Int32Array(nT);
  const TN = new Float32Array(nT * 3); // flat normal, oriented to the viewer, when a mesh has no normals
  const TS = new Int8Array(nT); // 0: flat; ±1: smooth with that sign
  const mats = meshes.map(resolveMat);
  // Per-vertex linear albedo for meshes with colours (an analysis field).
  const VC = meshes.some((m) => m.colors && !m.highlight) ? new Float32Array(nV * 3) : null;
  const MC = new Uint8Array(meshes.length);
  const near = radius * 1e-3;
  let vBase = 0, t = 0;
  for (let mi = 0; mi < meshes.length; mi++) {
    if (opacities[mi] <= 0.001) continue;
    const m = meshes[mi];
    const P = m.positions, I = m.indices, N = m.normals && m.normals.length >= P.length ? m.normals : null;
    const nv = Math.floor(P.length / 3);
    const C = VC && m.colors && !m.highlight && m.colors.length >= nv * 3 ? m.colors : null;
    if (C) {
      MC[mi] = 1;
      for (let i = 0; i < nv * 3; i++) VC![(vBase * 3) + i] = toLinear(Math.min(1, Math.max(0, C[i])));
    }
    for (let i = 0; i < nv; i++) {
      const dx = P[i * 3] - target[0], dy = P[i * 3 + 1] - target[1], dz = P[i * 3 + 2] - target[2];
      const cx = dx * right[0] + dy * right[1] + dz * right[2];
      const cy = dx * up[0] + dy * up[1] + dz * up[2];
      const cz = dx * fwd[0] + dy * fwd[1] + dz * fwd[2];
      const k = vBase + i;
      if (persp) {
        const z = Math.max(near, cz + dist);
        VX[k] = SW / 2 + (cx / z) * focalS;
        VY[k] = SH / 2 - (cy / z) * focalS;
        // Behind the near plane (a picture framed on part of a scene that reaches past the camera): its triangles are dropped.
        VD[k] = cz + dist < near ? -1 : 1 / z;
      } else {
        VX[k] = SW / 2 + cx * scaleS;
        VY[k] = SH / 2 - cy * scaleS;
        VD[k] = -cz;
      }
      if (N) {
        const nx = N[i * 3], ny = N[i * 3 + 1], nz = N[i * 3 + 2];
        VN[k * 3] = nx * right[0] + ny * right[1] + nz * right[2];
        VN[k * 3 + 1] = nx * up[0] + ny * up[1] + nz * up[2];
        VN[k * 3 + 2] = nx * fwd[0] + ny * fwd[1] + nz * fwd[2];
      }
    }
    for (let j = 0; j + 2 < I.length; j += 3, t++) {
      const a = I[j], b = I[j + 1], c = I[j + 2];
      TI[t * 3] = vBase + a;
      TI[t * 3 + 1] = vBase + b;
      TI[t * 3 + 2] = vBase + c;
      TM[t] = mi;
      // Geometric normal in camera space, and which way the viewer sees it.
      const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2];
      const e1x = P[b * 3] - ax, e1y = P[b * 3 + 1] - ay, e1z = P[b * 3 + 2] - az;
      const e2x = P[c * 3] - ax, e2y = P[c * 3 + 1] - ay, e2z = P[c * 3 + 2] - az;
      const g0 = e1y * e2z - e1z * e2y, g1 = e1z * e2x - e1x * e2z, g2 = e1x * e2y - e1y * e2x;
      let gx = g0 * right[0] + g1 * right[1] + g2 * right[2];
      let gy = g0 * up[0] + g1 * up[1] + g2 * up[2];
      let gz = g0 * fwd[0] + g1 * fwd[1] + g2 * fwd[2];
      // Toward the eye: -fwd in ortho, eye - point in perspective (camera space: (0,0,-dist) - p).
      let tx = 0, ty = 0, tz = -1;
      if (persp) {
        const ka = vBase + a;
        const z = 1 / VD[ka];
        tx = -((VX[ka] - SW / 2) / focalS) * z;
        ty = ((VY[ka] - SH / 2) / focalS) * z;
        tz = -z;
      }
      const facing = gx * tx + gy * ty + gz * tz;
      if (N) {
        // Smooth: keep the mesh's normals unless the triangle is seen from behind (sheets, open meshes).
        const avg = (VN[(vBase + a) * 3] + VN[(vBase + b) * 3] + VN[(vBase + c) * 3]) * tx + (VN[(vBase + a) * 3 + 1] + VN[(vBase + b) * 3 + 1] + VN[(vBase + c) * 3 + 1]) * ty + (VN[(vBase + a) * 3 + 2] + VN[(vBase + b) * 3 + 2] + VN[(vBase + c) * 3 + 2]) * tz;
        // Seen from behind (a sheet): flipped. Normals that disagree with a front-facing winding: flat, from the geometry.
        TS[t] = avg >= 0 ? 1 : facing >= 0 ? 0 : -1;
      }
      if (facing < 0) [gx, gy, gz] = [-gx, -gy, -gz];
      const l = Math.sqrt(gx * gx + gy * gy + gz * gz) || 1;
      TN[t * 3] = gx / l;
      TN[t * 3 + 1] = gy / l;
      TN[t * 3 + 2] = gz / l;
    }
    vBase += nv;
  }

  // ---- bin triangles into bands of supersampled rows (opaque vs translucent separated).
  const BH = 64 * ss;
  const o2 = Math.max(1, ss >> 1); // outline probe distance in samples: lines about one final pixel wide
  const G = o2 + 1; // guard rows above and below a band, for the probe
  const nBands = Math.ceil(SH / BH);
  const bandCount = new Int32Array(nBands + 1);
  const tBandCount = hasTranslucent ? new Int32Array(nBands + 1) : null;
  const TY0 = new Int32Array(nT), TY1 = new Int32Array(nT);
  const TTrans = hasTranslucent ? new Uint8Array(nT) : null;
  for (let i = 0; i < nT; i++) {
    const a = TI[i * 3], b = TI[i * 3 + 1], c = TI[i * 3 + 2];
    const trans = hasTranslucent && opacities[TM[i]] < 0.99;
    const pad = trans ? 0 : G;
    const y0 = Math.max(0, Math.floor(Math.min(VY[a], VY[b], VY[c]) - pad));
    const y1 = Math.min(SH - 1, Math.ceil(Math.max(VY[a], VY[b], VY[c]) + pad));
    const x0 = Math.min(VX[a], VX[b], VX[c]), x1 = Math.max(VX[a], VX[b], VX[c]);
    if (y1 < y0 || x1 < 0 || x0 > SW || (persp && (VD[a] <= 0 || VD[b] <= 0 || VD[c] <= 0))) {
      TY0[i] = 1;
      TY1[i] = 0;
      continue;
    }
    TY0[i] = Math.floor(y0 / BH);
    TY1[i] = Math.floor(y1 / BH);
    if (trans) {
      TTrans![i] = 1;
      for (let bnd = TY0[i]; bnd <= TY1[i]; bnd++) tBandCount![bnd + 1]++;
    } else {
      for (let bnd = TY0[i]; bnd <= TY1[i]; bnd++) bandCount[bnd + 1]++;
    }
  }
  for (let i = 0; i < nBands; i++) bandCount[i + 1] += bandCount[i];
  const bandTris = new Int32Array(bandCount[nBands]);
  {
    const fill = bandCount.slice(0, nBands);
    for (let i = 0; i < nT; i++) if (!TTrans?.[i]) for (let bnd = TY0[i]; bnd <= TY1[i]; bnd++) bandTris[fill[bnd]++] = i;
  }
  let tBandTris: Int32Array | null = null;
  if (tBandCount && TTrans) {
    for (let i = 0; i < nBands; i++) tBandCount[i + 1] += tBandCount[i];
    tBandTris = new Int32Array(tBandCount[nBands]);
    const fill = tBandCount.slice(0, nBands);
    for (let i = 0; i < nT; i++) if (TTrans[i]) for (let bnd = TY0[i]; bnd <= TY1[i]; bnd++) tBandTris[fill[bnd]++] = i;
  }

  // ---- contact shadow: the parts from above, onto a ground plane at their lowest point.
  const lights = rig();
  const toWorld = (c: Vec3): Vec3 => [c[0] * right[0] + c[1] * up[0] + c[2] * fwd[0], c[0] * right[1] + c[1] * up[1] + c[2] * fwd[1], c[0] * right[2] + c[1] * up[2] + c[2] * fwd[2]];
  const visibleMeshes = nVisible === meshes.length ? meshes : meshes.filter((_, mi) => opacities[mi] > 0.001);
  const shadowF = o.shadow === false || empty ? null : contactShadow(visibleMeshes, lo, hi, Number.isFinite(o.ground) ? Math.min(o.ground!, lo[2]) : lo[2], radius, toWorld(lights[0].dir), Q.shadowRes, { W, H, ss: 1, persp, fwd, right, up, target, position, scale, focal });

  // ---- per-band raster, shade, resolve.
  const rows = BH + 2 * G;
  const depth = new Float64Array(SW * rows);
  const mid = new Int32Array(SW * rows);
  const nrm = new Float32Array(SW * rows * 3);
  const alb = VC ? new Float32Array(SW * rows * 3) : null;
  const acc = new Float32Array(W * H * 3);
  const cov = new Float32Array(W * H);
  // Final-resolution depth (linear distance along the view) and normal, for the AO pass.
  const zF = new Float32Array(W * H).fill(Infinity);
  const nF = new Float32Array(W * H * 3);
  const bgLin = BACKGROUND.map((x) => toLinear(x / 255));
  const lineLin = LINE.map((x) => toLinear(x / 255));
  const outlines = o.outlines !== false;
  const zebra = !!o.zebra;
  const jump = radius * 0.04;
  const inv = 1 / (ss * ss);
  const wr = right[2], wu = up[2], wf = fwd[2]; // world-up component of camera axes
  const c3 = new Float64Array(3), eb = new Float64Array(2);
  const L = lights.map((l) => l.dir), LC = lights.map((l) => l.col);
  const lampD = 3.2 * radius;
  // The environment's frame in camera space: world up (wr, wu, wf), and two horizontal axes, to the camera's right
  // and toward the camera (from above, toward the bottom of the picture).
  const U: Vec3 = [wr, wu, wf];
  const hr = norm([1 - U[0] * U[0], -U[0] * U[1], -U[0] * U[2]]);
  const tb: Vec3 = [U[2] * U[0], U[2] * U[1], -1 + U[2] * U[2]];
  const hb = Math.hypot(...tb) > 0.1 ? norm(tb) : norm(cross(U, hr));
  const linZ = (n: number) => (n === -Infinity ? Infinity : persp ? 1 / n : -n);

  const bandRgb = hasTranslucent ? new Float32Array(SW * BH * 3) : null;
  const bandCov = hasTranslucent ? new Uint8Array(SW * BH) : null;

  /** Shades one surface sample into `c3` (tone-mapped linear RGB), shared by opaque and translucent passes. */
  const shadeSample = (id: number, d: number, x: number, y: number, nx: number, ny: number, nz: number, ar: number, ag: number, ab: number) => {
    const M = mats[id];
    let vx = 0, vy = 0, vz = -1;
    if (persp) {
      const zc = 1 / d;
      vx = -((x + 0.5 - SW / 2) / focalS) * zc;
      vy = ((y + 0.5 - SH / 2) / focalS) * zc;
      vz = -zc;
      const vl = Math.sqrt(vx * vx + vy * vy + vz * vz);
      vx /= vl; vy /= vl; vz /= vl;
    }
    let nv = nx * vx + ny * vy + nz * vz;
    if (nv < 1e-3) nv = 1e-3;
    if (zebra) {
      const rdn = 2 * nv;
      const rx = rdn * nx - vx, rz = rdn * nz - vz;
      const band = Math.floor((Math.atan2(rx, -rz) * ZEBRA_BANDS) / Math.PI);
      c3[0] = c3[1] = c3[2] = band & 1 ? ZEBRA_DARK : ZEBRA_LIGHT;
      return;
    }
    const metal = M.metal, rough = M.rough;
    // F0: 4 % for dielectrics (scaled by specular intensity), the colour for metals.
    const d4 = 0.04 * M.spec;
    const f0r = d4 + (ar - d4) * metal, f0g = d4 + (ag - d4) * metal, f0b = d4 + (ab - d4) * metal;
    const kd = 1 - metal;
    let r = 0, g = 0, bl = 0;
    // Where the sample is, relative to the target (camera space), for the key and fill's finite distance.
    let px: number, py: number, pz: number;
    if (persp) {
      const zc = 1 / d;
      px = ((x + 0.5 - SW / 2) / focalS) * zc;
      py = -((y + 0.5 - SH / 2) / focalS) * zc;
      pz = zc - dist;
    } else {
      px = (x + 0.5 - SW / 2) / scaleS;
      py = -(y + 0.5 - SH / 2) / scaleS;
      pz = -d;
    }
    for (let li = 0; li < 3; li++) {
      const l = L[li], lc = LC[li];
      let lx = l[0], ly = l[1], lz = l[2], att = 1;
      if (li < 2) {
        // Key and fill are large lamps a few radii away: their direction and strength drift across a face.
        lx = l[0] * lampD - px; ly = l[1] * lampD - py; lz = l[2] * lampD - pz;
        const ll = Math.sqrt(lx * lx + ly * ly + lz * lz) || 1;
        lx /= ll; ly /= ll; lz /= ll;
        att = Math.min(1.6, (lampD * lampD) / (ll * ll));
      }
      const ndl = nx * lx + ny * ly + nz * lz;
      if (ndl <= 0) continue;
      let hx = lx + vx, hy = ly + vy, hz = lz + vz;
      const hl = Math.sqrt(hx * hx + hy * hy + hz * hz) || 1;
      hx /= hl; hy /= hl; hz /= hl;
      const ndh = Math.max(0, nx * hx + ny * hy + nz * hz);
      const vdh = Math.max(0, vx * hx + vy * hy + vz * hz);
      const fv = 1 - vdh, fv2 = fv * fv, fw = fv2 * fv2 * fv;
      const sp = ggx(ndh, ndl, nv, rough);
      const fr = f0r + (1 - f0r) * fw, fg = f0g + (1 - f0g) * fw, fb = f0b + (1 - f0b) * fw;
      let cc = 0, ccAtt = 1;
      if (M.cc > 0) {
        const fc = 0.04 + 0.96 * fw;
        cc = M.cc * fc * ggx(ndh, ndl, nv, M.ccRough);
        ccAtt = 1 - M.cc * fc;
      }
      r += att * lc[0] * ndl * ((kd * ar * (1 - fr) + sp * fr) * ccAtt + cc);
      g += att * lc[1] * ndl * ((kd * ag * (1 - fg) + sp * fg) * ccAtt + cc);
      bl += att * lc[2] * ndl * ((kd * ab * (1 - fb) + sp * fb) * ccAtt + cc);
    }
    // Hemisphere ambient on the diffuse part, by the normal's world up.
    const nUp = nx * wr + ny * wu + nz * wf;
    const hs = 0.5 + 0.5 * nUp;
    r += kd * ar * (HEMI_SKY[0] * hs + HEMI_GROUND[0] * (1 - hs));
    g += kd * ag * (HEMI_SKY[1] * hs + HEMI_GROUND[1] * (1 - hs));
    bl += kd * ab * (HEMI_SKY[2] * hs + HEMI_GROUND[2] * (1 - hs));
    // The environment along the reflection vector, Fresnel-weighted (split-sum).
    const rdn = 2 * nv;
    const rx = rdn * nx - vx, ry = rdn * ny - vy, rz = rdn * nz - vz;
    const rl = Math.sqrt(rx * rx + ry * ry + rz * rz) || 1;
    const rUp = (rx * wr + ry * wu + rz * wf) / rl;
    const phi = Math.atan2(rx * hr[0] + ry * hr[1] + rz * hr[2], rx * hb[0] + ry * hb[1] + rz * hb[2]);
    const env = envAt(rUp, phi, rough);
    envBrdf(nv, rough, eb);
    r += env * (f0r * eb[0] + eb[1] * (metal + kd * M.spec));
    g += env * (f0g * eb[0] + eb[1] * (metal + kd * M.spec));
    bl += env * (f0b * eb[0] + eb[1] * (metal + kd * M.spec));
    if (M.cc > 0) {
      envBrdf(nv, M.ccRough, eb);
      const e2 = envAt(rUp, phi, M.ccRough) * M.cc * (0.04 * eb[0] + eb[1]);
      r += e2; g += e2; bl += e2;
    }
    if (M.sheen > 0) {
      const s = M.sheen * (1 - nv) * (1 - nv) * (1 - nv) * 0.8;
      r += s * M.sr; g += s * M.sg; bl += s * M.sb;
    }
    if (M.emit > 0) {
      r += M.r * M.emit; g += M.g * M.emit; bl += M.b * M.emit;
    }
    c3[0] = r; c3[1] = g; c3[2] = bl;
    neutral(c3);
  };

  for (let bnd = 0; bnd < nBands; bnd++) {
    const by0 = bnd * BH; // first interior row
    const by1 = Math.min(SH, by0 + BH);
    const ry0 = by0 - G; // buffer row 0 in sample rows
    depth.fill(-Infinity);
    mid.fill(-1);
    const yLo = Math.max(0, ry0), yHi = Math.min(SH - 1, by1 - 1 + G);
    for (let q = bandCount[bnd]; q < bandCount[bnd + 1]; q++) {
      const ti = bandTris[q];
      const a = TI[ti * 3], b = TI[ti * 3 + 1], c = TI[ti * 3 + 2];
      const ax = VX[a], ay = VY[a], bx = VX[b], by = VY[b], cx = VX[c], cy = VY[c];
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (Math.abs(area) < 1e-12) continue;
      const ia = 1 / area;
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(SW - 1, Math.ceil(Math.max(ax, bx, cx)));
      const y0 = Math.max(yLo, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(yHi, Math.ceil(Math.max(ay, by, cy)));
      if (x1 < x0 || y1 < y0) continue;
      // Barycentrics as planes in (px, py).
      const A0 = (by - cy) * ia, B0 = (cx - bx) * ia, C0 = (bx * cy - by * cx) * ia;
      const A1 = (cy - ay) * ia, B1 = (ax - cx) * ia, C1 = (cx * ay - cy * ax) * ia;
      const da = VD[a], db = VD[b], dc = VD[c];
      const mi = TM[ti];
      const sgn = TS[ti];
      const fnx = TN[ti * 3], fny = TN[ti * 3 + 1], fnz = TN[ti * 3 + 2];
      for (let y = y0; y <= y1; y++) {
        const py = y + 0.5;
        const row = (y - ry0) * SW;
        let w0 = A0 * (x0 + 0.5) + B0 * py + C0;
        let w1 = A1 * (x0 + 0.5) + B1 * py + C1;
        for (let x = x0; x <= x1; x++, w0 += A0, w1 += A1) {
          const w2 = 1 - w0 - w1;
          if (w0 < -1e-7 || w1 < -1e-7 || w2 < -1e-7) continue;
          const d = w0 * da + w1 * db + w2 * dc;
          const k = row + x;
          if (d <= depth[k]) continue;
          depth[k] = d;
          mid[k] = mi;
          if (alb && MC[mi]) {
            alb[k * 3] = w0 * VC![a * 3] + w1 * VC![b * 3] + w2 * VC![c * 3];
            alb[k * 3 + 1] = w0 * VC![a * 3 + 1] + w1 * VC![b * 3 + 1] + w2 * VC![c * 3 + 1];
            alb[k * 3 + 2] = w0 * VC![a * 3 + 2] + w1 * VC![b * 3 + 2] + w2 * VC![c * 3 + 2];
          }
          if (sgn !== 0) {
            nrm[k * 3] = sgn * (w0 * VN[a * 3] + w1 * VN[b * 3] + w2 * VN[c * 3]);
            nrm[k * 3 + 1] = sgn * (w0 * VN[a * 3 + 1] + w1 * VN[b * 3 + 1] + w2 * VN[c * 3 + 1]);
            nrm[k * 3 + 2] = sgn * (w0 * VN[a * 3 + 2] + w1 * VN[b * 3 + 2] + w2 * VN[c * 3 + 2]);
          } else {
            nrm[k * 3] = fnx;
            nrm[k * 3 + 1] = fny;
            nrm[k * 3 + 2] = fnz;
          }
        }
      }
    }

    // Shade the opaque pass interior rows (and hold in bandRgb when translucent geometry will blend on top).
    for (let y = by0; y < by1; y++) {
      const row = (y - ry0) * SW;
      const bRow = (y - by0) * SW;
      const fy = (y / ss) | 0;
      const centreRow = y % ss === ss >> 1;
      for (let x = 0; x < SW; x++) {
        const k = row + x;
        const fx = (x / ss) | 0;
        const f = fy * W + fx;
        const id = mid[k];
        let r: number, g: number, bl: number;
        if (id < 0) {
          const s = shadowF ? shadowF[f] : 1;
          r = bgLin[0] * s;
          g = bgLin[1] * s;
          bl = bgLin[2] * s;
        } else {
          cov[f] += inv;
          const M = mats[id];
          let nx = nrm[k * 3], ny = nrm[k * 3 + 1], nz = nrm[k * 3 + 2];
          const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
          nx /= nl; ny /= nl; nz /= nl;
          if (centreRow && x % ss === ss >> 1) {
            zF[f] = linZ(depth[k]);
            nF[f * 3] = nx; nF[f * 3 + 1] = ny; nF[f * 3 + 2] = nz;
          }
          const vc = alb && MC[id];
          shadeSample(id, depth[k], x, y, nx, ny, nz, vc ? alb![k * 3] : M.r, vc ? alb![k * 3 + 1] : M.g, vc ? alb![k * 3 + 2] : M.b);
          r = c3[0]; g = c3[1]; bl = c3[2];
        }
        if (outlines) {
          // Depth steps, silhouettes and part boundaries, probed o2 samples away.
          const e = edgeAt(k, id, x, o2, SW, mid, depth, mats, jump, persp);
          if (e) {
            const al = e === 2 ? 1 : 0.8;
            r += (lineLin[0] - r) * al;
            g += (lineLin[1] - g) * al;
            bl += (lineLin[2] - bl) * al;
          }
        }
        if (bandRgb) {
          const sb = bRow + x;
          bandRgb[sb * 3] = r;
          bandRgb[sb * 3 + 1] = g;
          bandRgb[sb * 3 + 2] = bl;
          bandCov![sb] = id >= 0 ? 1 : 0;
        } else {
          acc[f * 3] += r * inv;
          acc[f * 3 + 1] += g * inv;
          acc[f * 3 + 2] += bl * inv;
        }
      }
    }

    // Translucent pass: back-to-front painter's order over the opaque pass, z-tested against opaque depth without overwriting it.
    if (bandRgb && tBandCount && tBandTris) {
      const start = tBandCount[bnd], end = tBandCount[bnd + 1];
      if (end > start) {
        const list = Array.from(tBandTris.subarray(start, end));
        // Smaller VD is farther from the eye, so ascending VD is back-to-front.
        list.sort((ta, tb) => {
          const za = VD[TI[ta * 3]] + VD[TI[ta * 3 + 1]] + VD[TI[ta * 3 + 2]];
          const zb = VD[TI[tb * 3]] + VD[TI[tb * 3 + 1]] + VD[TI[tb * 3 + 2]];
          return za - zb || TM[ta] - TM[tb];
        });
        for (let qi = 0; qi < list.length; qi++) {
          const ti = list[qi];
          const a = TI[ti * 3], b = TI[ti * 3 + 1], c = TI[ti * 3 + 2];
          const ax = VX[a], ay = VY[a], bx = VX[b], by = VY[b], cx = VX[c], cy = VY[c];
          const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
          if (Math.abs(area) < 1e-12) continue;
          const ia = 1 / area;
          const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(SW - 1, Math.ceil(Math.max(ax, bx, cx)));
          const y0 = Math.max(by0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(by1 - 1, Math.ceil(Math.max(ay, by, cy)));
          if (x1 < x0 || y1 < y0) continue;
          const A0 = (by - cy) * ia, B0 = (cx - bx) * ia, C0 = (bx * cy - by * cx) * ia;
          const A1 = (cy - ay) * ia, B1 = (ax - cx) * ia, C1 = (cx * ay - cy * ax) * ia;
          const da = VD[a], db = VD[b], dc = VD[c];
          const mi = TM[ti];
          const M = mats[mi];
          const alpha = opacities[mi];
          const invA = 1 - alpha;
          const sgn = TS[ti];
          const fnx = TN[ti * 3], fny = TN[ti * 3 + 1], fnz = TN[ti * 3 + 2];
          const hasVc = !!(VC && MC[mi]);
          for (let y = y0; y <= y1; y++) {
            const py = y + 0.5;
            const row = (y - ry0) * SW;
            const bRow = (y - by0) * SW;
            const fy = (y / ss) | 0;
            let w0 = A0 * (x0 + 0.5) + B0 * py + C0;
            let w1 = A1 * (x0 + 0.5) + B1 * py + C1;
            for (let x = x0; x <= x1; x++, w0 += A0, w1 += A1) {
              const w2 = 1 - w0 - w1;
              if (w0 < -1e-7 || w1 < -1e-7 || w2 < -1e-7) continue;
              const d = w0 * da + w1 * db + w2 * dc;
              const k = row + x;
              // Behind opaque geometry: occluded. Do not overwrite opaque depth[k].
              if (d <= depth[k]) continue;
              let nx: number, ny: number, nz: number;
              if (sgn !== 0) {
                nx = sgn * (w0 * VN[a * 3] + w1 * VN[b * 3] + w2 * VN[c * 3]);
                ny = sgn * (w0 * VN[a * 3 + 1] + w1 * VN[b * 3 + 1] + w2 * VN[c * 3 + 1]);
                nz = sgn * (w0 * VN[a * 3 + 2] + w1 * VN[b * 3 + 2] + w2 * VN[c * 3 + 2]);
                const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
                nx /= nl; ny /= nl; nz /= nl;
              } else {
                nx = fnx; ny = fny; nz = fnz;
              }
              const ar = hasVc ? w0 * VC![a * 3] + w1 * VC![b * 3] + w2 * VC![c * 3] : M.r;
              const ag = hasVc ? w0 * VC![a * 3 + 1] + w1 * VC![b * 3 + 1] + w2 * VC![c * 3 + 1] : M.g;
              const ab = hasVc ? w0 * VC![a * 3 + 2] + w1 * VC![b * 3 + 2] + w2 * VC![c * 3 + 2] : M.b;
              shadeSample(mi, d, x, y, nx, ny, nz, ar, ag, ab);
              const sb = bRow + x;
              bandRgb[sb * 3] = alpha * c3[0] + invA * bandRgb[sb * 3];
              bandRgb[sb * 3 + 1] = alpha * c3[1] + invA * bandRgb[sb * 3 + 1];
              bandRgb[sb * 3 + 2] = alpha * c3[2] + invA * bandRgb[sb * 3 + 2];
              if (!bandCov![sb]) {
                bandCov![sb] = 1;
                cov[fy * W + ((x / ss) | 0)] += inv;
              }
            }
          }
        }
      }
      // Fold the composited band into final pixels.
      for (let y = by0; y < by1; y++) {
        const bRow = (y - by0) * SW;
        const fy = (y / ss) | 0;
        for (let x = 0; x < SW; x++) {
          const sb = bRow + x;
          const f = fy * W + ((x / ss) | 0);
          acc[f * 3] += bandRgb[sb * 3] * inv;
          acc[f * 3 + 1] += bandRgb[sb * 3 + 1] * inv;
          acc[f * 3 + 2] += bandRgb[sb * 3 + 2] * inv;
        }
      }
    }
  }

  if (Q.ao > 0 && !zebra) ambientOcclusion(acc, cov, zF, nF, W, H, persp ? focal : scale, persp, radius, Q.ao);

  const rgba = new Uint8Array(W * H * 4);
  const T = lut();
  let covered = 0;
  for (let i = 0; i < W * H; i++) {
    if (cov[i] >= 0.5) covered++;
    rgba[i * 4] = T[Math.min(LUT_N, Math.max(0, Math.round(acc[i * 3] * LUT_N)))];
    rgba[i * 4 + 1] = T[Math.min(LUT_N, Math.max(0, Math.round(acc[i * 3 + 1] * LUT_N)))];
    rgba[i * 4 + 2] = T[Math.min(LUT_N, Math.max(0, Math.round(acc[i * 3 + 2] * LUT_N)))];
    rgba[i * 4 + 3] = 255;
  }
  return {
    width: W,
    height: H,
    rgba,
    camera: { position, target, up, projection: persp ? "perspective" : "orthographic", ...(persp ? { fov: fovDeg } : {}) },
    covered,
    stats: { quality, samples: ss * ss, triangles: nT, ms: Math.round(performance.now() - t0) },
    framed,
  };
}

/**
 * Whether sample `k` sits on an outline: its neighbours `o2` samples away
 * are another part, the background, or a depth step. 2 when a highlighted
 * part is involved (drawn at full strength), 1 otherwise, 0 for none.
 */
function edgeAt(k: number, id: number, x: number, o2: number, SW: number, mid: Int32Array, depth: Float64Array, mats: readonly Mat[], jump: number, persp: boolean): number {
  const zl = id < 0 ? 0 : persp ? 1 / depth[k] : -depth[k];
  let edge = false, strong = id >= 0 && mats[id].highlight;
  for (let q = 0; q < 4; q++) {
    if ((q === 0 && x < o2) || (q === 1 && x + o2 >= SW)) continue;
    const kk = q === 0 ? k - o2 : q === 1 ? k + o2 : q === 2 ? k - o2 * SW : k + o2 * SW;
    const j = mid[kk];
    if (j === id) {
      if (id >= 0 && Math.abs((persp ? 1 / depth[kk] : -depth[kk]) - zl) > jump) edge = true;
      continue;
    }
    edge = true;
    if (j >= 0 && mats[j].highlight) strong = true;
  }
  return edge ? (strong ? 2 : 1) : 0;
}

// ------------------------------------------------------------------ contact shadow

interface Cam { W: number; H: number; ss: number; persp: boolean; fwd: Vec3; right: Vec3; up: Vec3; target: Vec3; position: Vec3; scale: number; focal: number }

/**
 * The factor (0..1, 1 = unshadowed) the background is multiplied by at each
 * final pixel: where the camera ray meets the ground plane under the model,
 * the parts' footprint seen from above, pushed away from the key light in
 * proportion to height, sharp and dark where they touch the ground, wide and
 * faint where they are high. Null when the camera does not look down at the
 * ground (front, side and bottom views).
 */
function contactShadow(meshes: readonly RenderMesh[], lo: Vec3, hi: Vec3, z0: number, R: number, keyWorld: Vec3, res: number, cam: Cam): Float32Array | null {
  if (cam.fwd[2] > -0.08) return null;
  // Away from the key light, along the ground, per unit of height.
  const kh = Math.hypot(keyWorld[0], keyWorld[1]);
  const ox = kh > 1e-6 ? (-keyWorld[0] / kh) * 0.3 : 0, oy = kh > 1e-6 ? (-keyWorld[1] / kh) * 0.3 : 0;
  const span = Math.max(hi[0] - lo[0], hi[1] - lo[1]);
  const margin = 0.45 * R + 0.3 * (hi[2] - z0);
  const gx0 = (lo[0] + hi[0]) / 2 - span / 2 - margin, gy0 = (lo[1] + hi[1]) / 2 - span / 2 - margin;
  const ext = span + 2 * margin;
  const cell = ext / res;
  // Lowest occluder height above each ground cell.
  const hMin = new Float32Array(res * res).fill(Infinity);
  const splat = (x: number, y: number, h: number) => {
    const i = Math.floor((x - gx0) / cell), j = Math.floor((y - gy0) / cell);
    if (i < 0 || j < 0 || i >= res || j >= res) return;
    const k = j * res + i;
    if (h < hMin[k]) hMin[k] = h;
  };
  for (const m of meshes) {
    const P = m.positions, I = m.indices;
    const gp = new Float32Array((P.length / 3) * 3);
    for (let i = 0; i + 2 < P.length; i += 3) {
      const h = Math.max(0, P[i + 2] - z0);
      gp[i] = (P[i] + ox * h - gx0) / cell;
      gp[i + 1] = (P[i + 1] + oy * h - gy0) / cell;
      gp[i + 2] = h;
      splat(P[i] + ox * h, P[i + 1] + oy * h, h);
    }
    for (let t = 0; t + 2 < I.length; t += 3) {
      const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
      const ax = gp[a], ay = gp[a + 1], bx = gp[b], by = gp[b + 1], cx = gp[c], cy = gp[c + 1];
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (Math.abs(area) < 1e-9) continue;
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(res - 1, Math.ceil(Math.max(ax, bx, cx)));
      const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(res - 1, Math.ceil(Math.max(ay, by, cy)));
      const ia = 1 / area;
      for (let y = y0; y <= y1; y++) {
        const py = y + 0.5;
        for (let x = x0; x <= x1; x++) {
          const px = x + 0.5;
          const w0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) * ia;
          const w1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) * ia;
          const w2 = 1 - w0 - w1;
          if (w0 < 0 || w1 < 0 || w2 < 0) continue;
          const h = w0 * gp[a + 2] + w1 * gp[b + 2] + w2 * gp[c + 2];
          const k = y * res + x;
          if (h < hMin[k]) hMin[k] = h;
        }
      }
    }
  }
  // Two layers: a tight contact shadow and a wide soft one.
  const contact = new Float32Array(res * res), soft = new Float32Array(res * res);
  const hc = 0.06 * R, hs = 0.9 * R;
  for (let k = 0; k < res * res; k++) {
    const h = hMin[k];
    if (h === Infinity) continue;
    contact[k] = Math.exp(-h / hc);
    soft[k] = Math.exp(-h / hs);
  }
  blur(contact, res, Math.max(1, Math.round((0.025 * R) / cell)));
  blur(soft, res, Math.max(2, Math.round((0.14 * R) / cell)));

  // Where each final pixel's ray meets the ground, and the shadow there.
  const out = new Float32Array(cam.W * cam.H).fill(1);
  const { W, H, fwd, right, up, target, position } = cam;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const u = x + 0.5 - W / 2, v = H / 2 - (y + 0.5);
      let px: number, py: number;
      if (cam.persp) {
        const dx = fwd[0] + (right[0] * u + up[0] * v) / cam.focal;
        const dy = fwd[1] + (right[1] * u + up[1] * v) / cam.focal;
        const dz = fwd[2] + (right[2] * u + up[2] * v) / cam.focal;
        if (dz >= -1e-6) continue;
        const t = (z0 - position[2]) / dz;
        if (t <= 0) continue;
        px = position[0] + dx * t;
        py = position[1] + dy * t;
      } else {
        const sx = target[0] + (right[0] * u + up[0] * v) / cam.scale;
        const sy = target[1] + (right[1] * u + up[1] * v) / cam.scale;
        const sz = target[2] + (right[2] * u + up[2] * v) / cam.scale;
        const t = (z0 - sz) / fwd[2];
        px = sx + fwd[0] * t;
        py = sy + fwd[1] * t;
      }
      const fx = (px - gx0) / cell - 0.5, fy = (py - gy0) / cell - 0.5;
      if (fx < 0 || fy < 0 || fx >= res - 1 || fy >= res - 1) continue;
      const i = Math.floor(fx), j = Math.floor(fy), ax = fx - i, ay = fy - j;
      const k = j * res + i;
      const bil = (A: Float32Array) => (A[k] * (1 - ax) + A[k + 1] * ax) * (1 - ay) + (A[k + res] * (1 - ax) + A[k + res + 1] * ax) * ay;
      const dark = Math.min(0.8, 0.62 * bil(contact) + 0.38 * bil(soft));
      out[y * W + x] = 1 - dark;
    }
  }
  return out;
}

/** Three box-blur passes each way: close to a Gaussian of about `r` cells. */
function blur(a: Float32Array, n: number, r: number) {
  const tmp = new Float32Array(n);
  const pass = (get: (i: number) => number, set: (i: number, v: number) => void) => {
    for (let i = 0; i < n; i++) tmp[i] = get(i);
    let s = 0;
    const w = 2 * r + 1;
    for (let i = -r; i <= r; i++) s += tmp[Math.min(n - 1, Math.max(0, i))];
    for (let i = 0; i < n; i++) {
      set(i, s / w);
      s += tmp[Math.min(n - 1, i + r + 1)] - tmp[Math.max(0, i - r)];
    }
  };
  for (let it = 0; it < 3; it++) {
    for (let j = 0; j < n; j++) pass((i) => a[j * n + i], (i, v) => (a[j * n + i] = v));
    for (let i = 0; i < n; i++) pass((j) => a[j * n + i], (j, v) => (a[j * n + i] = v));
  }
}

// ------------------------------------------------------------------ ambient occlusion

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
/** Sine of the elevation above the tangent plane below which a neighbour occludes nothing (25°). */
const AO_BIAS = Math.sin((25 * Math.PI) / 180);

/**
 * Screen-space occlusion from the final depth: a neighbour nearer to the eye
 * than the pixel's own tangent plane predicts is something overhanging it
 * (a crease, a bore, a part over a plate). Applied to model pixels by their
 * coverage. `pxPerUnit` is the ortho scale, or the focal length in pixels.
 */
function ambientOcclusion(acc: Float32Array, cov: Float32Array, zF: Float32Array, nF: Float32Array, W: number, H: number, pxPerUnit: number, persp: boolean, R: number, samples: number) {
  const worldR = 0.06 * R;
  const range = 0.12 * R;
  const dirs: [number, number][] = [];
  for (let i = 0; i < samples; i++) {
    const a = (i / samples) * Math.PI * 2 + 0.3;
    const s = i % 2 ? 0.45 : 1;
    dirs.push([Math.cos(a) * s, Math.sin(a) * s]);
  }
  const ao = new Float32Array(W * H).fill(1);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const f = y * W + x;
      const z = zF[f];
      if (z === Infinity || cov[f] <= 0) continue;
      const nx = nF[f * 3], ny = nF[f * 3 + 1], nz = nF[f * 3 + 2];
      if (nz > -0.05) continue; // grazing: the plane predicts nothing useful
      const ppu = persp ? pxPerUnit / z : pxPerUnit;
      const rp = Math.min(48, Math.max(2, worldR * ppu));
      let occ = 0;
      // A 4×4 interleaved rotation and radius, so the fixed sample pattern becomes fine noise the blur removes.
      const jr = BAYER[(y & 3) * 4 + (x & 3)] / 16;
      const ca = Math.cos(jr * 6.283), sa = Math.sin(jr * 6.283), rr = rp * (0.55 + 0.45 * jr);
      for (const [ux0, uy0] of dirs) {
        const dx = ux0 * ca - uy0 * sa, dy = ux0 * sa + uy0 * ca;
        const sx = Math.round(x + dx * rr), sy = Math.round(y + dy * rr);
        if (sx < 0 || sy < 0 || sx >= W || sy >= H) continue;
        const zn = zF[sy * W + sx];
        if (zn === Infinity) continue;
        // Offset in world units on screen; the tangent plane's depth there.
        const ux = (sx - x) / ppu, uy = -(sy - y) / ppu;
        const zp = z - (nx * ux + ny * uy) / nz;
        const d = zp - zn;
        if (!(d > 0 && d < range)) continue;
        // Horizon angle bias: a neighbour counts only as far as it rises above the tangent plane by more than
        // AO_BIAS. A tessellated curved face departs from its interpolated normals' planes by a few degrees and a
        // gently concave one (a saddle of 8 mm radius) by ten or so; without the bias both read as occlusion and
        // shade a smooth surface as mottled facets. Creases, bores and parts over plates rise far more steeply.
        const s = d / Math.hypot(d, Math.hypot(ux, uy));
        if (s > AO_BIAS) occ += ((s - AO_BIAS) / (1 - AO_BIAS)) * (1 - d / range);
      }
      ao[f] = 1 - Math.min(0.6, (occ / samples) * 1.4);
    }
  }
  // A 4×4 blur over the jitter pattern, only across pixels of about the same depth (edges stay crisp).
  const sm = new Float32Array(ao);
  for (let y = 2; y < H - 2; y++) {
    for (let x = 2; x < W - 2; x++) {
      const f = y * W + x;
      if (cov[f] <= 0) continue;
      const z = zF[f];
      let s = 0, n = 0;
      for (let j = -2; j <= 1; j++) {
        for (let i = -2; i <= 1; i++) {
          const g = f + j * W + i;
          if (Math.abs(zF[g] - z) > range * 0.25) continue;
          s += ao[g];
          n++;
        }
      }
      sm[f] = n ? s / n : ao[f];
    }
  }
  for (let f = 0; f < W * H; f++) {
    if (cov[f] <= 0) continue;
    const k = 1 - (1 - sm[f]) * cov[f];
    acc[f * 3] *= k;
    acc[f * 3 + 1] *= k;
    acc[f * 3 + 2] *= k;
  }
}

// ------------------------------------------------------------------ PNG

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** RGBA pixels as a PNG file; `deflate` is zlib-format compression (node:zlib deflateSync). */
export function encodePng(rgba: Uint8Array, width: number, height: number, deflate: (raw: Uint8Array) => Uint8Array): Uint8Array {
  const raw = new Uint8Array((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  }
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflate(raw)), chunk("IEND", new Uint8Array())];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
