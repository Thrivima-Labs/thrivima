/**
 * Body materials (plan §3.4, REN-3): physically based presets, the BOM
 * material names that select them, role styles, and the per-viewport cache.
 *
 * Kernel and OpenSCAD meshes have no UVs, so presets are colour, metalness,
 * roughness and a few physical extras; never texture maps. Colours are
 * tokens (styles/viewport-tokens.css) or sRGB tints.
 */
import * as THREE from "three";
import { BODY_EMISSIVE, BODY_TINT, HIGHLIGHT_TOKENS } from "./highlight";
import { mixSrgb, srgb, type ViewportPalette } from "./theme";
import type { ClipSpec } from "./sectionLayer";
import { PRESETS, presetFor, type PresetDef } from "@graphicad/ai-core/src/materialPresets";
import type { Appearance, HighlightStyle, MaterialPreset, ViewBody } from "./types";

// The preset table is shared with the headless renderer behind MCP's capture_view (ai-core materialPresets.ts).
export { BOM_MATERIAL_PRESETS, isMaterialPreset, MATERIAL_PRESETS, PRESETS, presetFor } from "@graphicad/ai-core/src/materialPresets";

/**
 * The appearance consumers pass as `ViewBody.appearance` (plan §3.4
 * resolution order): `nameOrPreset` is a BOM material name or a preset id;
 * `rgba` an explicit colour (OpenSCAD `color()`, a part colour), sRGB 0..1,
 * which tints the preset. With neither, CAD satin. Unknown names fall back
 * like a missing material, so a typo in a BOM cell never breaks the view.
 */
export function appearanceFor(nameOrPreset?: string | null, rgba?: readonly number[] | null): Appearance {
  const preset = presetFor(nameOrPreset) ?? (rgba ? "scad-color" : "cad-satin");
  if (!rgba) return { preset };
  const out: Appearance = { preset, tint: [rgba[0], rgba[1], rgba[2]] };
  if (rgba.length > 3 && rgba[3] < 1) out.opacity = rgba[3];
  return out;
}

/** What a body is drawn with: its appearance, else its colour as an OpenSCAD colour, else CAD satin. */
export function bodyAppearance(b: Pick<ViewBody, "appearance" | "color">): Appearance {
  return b.appearance ?? appearanceFor(null, b.color ?? null);
}

export type BodyRole = NonNullable<ViewBody["role"]>;

/** A body's look before display modes and highlights; what its material is keyed by. */
export interface BodyLook {
  /** Physical parameters; null for the flat role colours of previews and diffs. */
  preset: MaterialPreset | null;
  /** A colour token, or an sRGB tint. */
  color: { token: string } | { tint: readonly [number, number, number] };
  opacity: number;
  depthWrite: boolean;
  transmission: boolean;
  /** Sheets, surfaces and flat ghosts have no inside: both sides are drawn. */
  doubleSide: boolean;
  /** Factor on the edge opacity; edges fade with their body. */
  edgeAlpha: number;
  /**
   * A feature preview or a 3D-diff addition or removal: lit in the role
   * colour with a little glow, at the theme's preview opacity.
   */
  preview: boolean;
  /** Faces carry their own colours (a STEP import's), drawn as vertex colours over the body's. */
  faceColors?: boolean;
  /**
   * Some faces have a colour the user chose (`faceTints`): the material is
   * white and every vertex carries its face's full colour (faceTintAttribute),
   * so a tint can be any colour whatever the body's own.
   */
  faceTints?: boolean;
}

/** Emissive strength of preview and diff bodies, in their own colour. */
export const PREVIEW_EMISSIVE = 0.12;

/** Opacity of a body drawn with the polycarbonate preset when transmission is off. */
export const TRANSMISSION_FALLBACK_OPACITY = 0.35;

/**
 * Plan §3.4 roles and the transmission fallback. `transmission` says whether
 * this body may use it: the GPU is not low-tier and it is the only
 * transmissive body (transmissive bodies cannot see each other).
 */
export function bodyLook(b: ViewBody, opts: { transmission: boolean }): BodyLook {
  const app = bodyAppearance(b);
  let preset: MaterialPreset | null = app.preset;
  let color: BodyLook["color"] = app.tint ? { tint: app.tint } : { token: PRESETS[app.preset].token };
  let opacity = b.ghost ? 0.25 : (app.opacity ?? 1);
  let depthWrite = true;
  let edgeAlpha: number | null = null;
  let preview = false;
  switch (b.role) {
    case "context":
      opacity *= 0.35;
      break;
    case "preview-add":
    case "diff-added":
      [preset, color, opacity, preview] = [null, { token: "--preview-add" }, 0.85, true];
      break;
    case "preview-remove":
    case "diff-removed":
      [preset, color, opacity, preview] = [null, { token: "--preview-remove" }, 0.85, true];
      break;
    case "diff-unchanged":
      opacity *= 0.22;
      depthWrite = false;
      // The unchanged model is context for the diff: its outline stays readable.
      edgeAlpha = 1;
      break;
  }
  let transmission = false;
  if (preset && PRESETS[preset].transmission) {
    if (opts.transmission && opacity >= 1) transmission = true;
    else {
      // A clear part is still a part, not faded context: its outline stays at
      // full strength, or on the light theme it all but disappears.
      if (opacity >= 1) edgeAlpha = 1;
      opacity = Math.min(opacity, TRANSMISSION_FALLBACK_OPACITY);
    }
  }
  if (opacity < 1) depthWrite = false;
  return {
    preset,
    color,
    opacity,
    depthWrite,
    transmission,
    doubleSide: b.kind === "sheet" || b.kind === "surface" || !!b.ghost,
    edgeAlpha: edgeAlpha ?? opacity,
    preview,
    ...(showsFaceColors(b, app) ? { faceColors: true } : {}),
    // Previews, diffs and ghosts keep their flat role look.
    ...(b.faceTints?.length && b.normals && !b.ghost && (!b.role || b.role === "normal") ? { faceTints: true } : {}),
  };
}

/**
 * Whether a body draws its faces' own colours: only as itself (not a preview,
 * a ghost, a diff or a tint such as "Colour by instance"), so the colours a
 * file gave its faces never fight a colour the user chose.
 */
function showsFaceColors(b: ViewBody, app: Appearance): boolean {
  if (b.ghost || !b.normals || (b.role && b.role !== "normal") || !b.faces?.some((f) => f.color)) return false;
  const own = b.color;
  if (app.tint) return !!own && app.tint.every((v, i) => Math.abs(v - own[i]) < 1e-3);
  return !b.appearance;
}

/** sRGB 0..1 → linear, as three.js converts colours. */
const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/**
 * Per-vertex colours for a body's faces: 1 on faces with no colour of their
 * own, and the face colour over the body's (linear) elsewhere, so the shader's
 * diffuse × vertex colour gives the face colour exactly while the body keeps
 * its material colour. Null when no face has a colour or the mesh has no faces.
 * Kernel meshes give every face its own vertices, so face ranges never share one.
 */
export function faceColorAttribute(b: Pick<ViewBody, "faces" | "indices" | "positions" | "color">): Float32Array | null {
  const faces = b.faces?.filter((f) => f.color);
  if (!faces?.length) return null;
  const ref = (b.color ?? [0.8, 0.8, 0.8, 1]).slice(0, 3).map((v) => Math.max(0.02, toLinear(v)));
  const out = new Float32Array(b.positions.length).fill(1);
  for (const f of faces) {
    const c = f.color!.map((v, k) => Math.min(8, toLinear(v) / ref[k]));
    for (let i = f.start; i < f.start + f.count && i < b.indices.length; i++) {
      const v = b.indices[i] * 3;
      out[v] = c[0];
      out[v + 1] = c[1];
      out[v + 2] = c[2];
    }
  }
  return out;
}

/**
 * Absolute per-vertex colours (linear) for a body with `faceTints`: `base` (the
 * body's own colour) everywhere, STEP face colours when `ownFaces`, then the
 * tints. Drawn by a white material, so each face shows exactly its colour.
 */
export function faceTintAttribute(b: Pick<ViewBody, "faces" | "faceTints" | "indices" | "positions">, base: readonly [number, number, number], ownFaces: boolean): Float32Array {
  const out = new Float32Array(b.positions.length);
  for (let v = 0; v < out.length; v += 3) {
    out[v] = base[0];
    out[v + 1] = base[1];
    out[v + 2] = base[2];
  }
  const paint = (start: number, count: number, rgb: readonly number[]) => {
    const c = rgb.slice(0, 3).map(toLinear);
    for (let i = start, end = Math.min(start + count, b.indices.length); i < end; i++) out.set(c, b.indices[i] * 3);
  };
  if (ownFaces) for (const f of b.faces ?? []) if (f.color) paint(f.start, f.count, f.color);
  for (const t of b.faceTints ?? []) paint(t.start, t.count, t.color);
  return out;
}

/** Bodies that would use transmission if they were the only one (the fallback applies from two on). */
export const wantsTransmission = (b: ViewBody) => bodyLook(b, { transmission: true }).transmission;

/** Material variants by display mode (plan §3.10). */
export type FaceVariant = "shaded" | "xray" | "depth";

const keyOf = (look: BodyLook, variant: FaceVariant, highlight: HighlightStyle | null, clip: ClipSpec | null) =>
  [
    look.preset ?? "role",
    "token" in look.color ? look.color.token : look.color.tint.map((v) => v.toFixed(4)).join(","),
    look.opacity.toFixed(4),
    look.depthWrite,
    look.transmission,
    look.doubleSide,
    look.preview,
    look.faceColors ? "fc" : "",
    look.faceTints ? "ft" : "",
    variant,
    highlight ?? "",
    clip?.key ?? "",
  ].join("|");

/**
 * Materials shared by every body that looks the same, for one viewport.
 * Theme changes clear it (role and highlight colours are theme tokens);
 * unmounting disposes it. Before this cache every body change recreated
 * every material.
 */
export class MaterialCache {
  private mats = new Map<string, THREE.Material>();

  constructor(private palette: () => ViewportPalette) {}

  /** The face material of a body; `clip` when a section view cuts it (the planes are shared, live objects). */
  face(look: BodyLook, variant: FaceVariant, highlight: HighlightStyle | null, clip: ClipSpec | null = null): THREE.Material {
    const key = keyOf(look, variant, variant === "depth" ? null : highlight, clip);
    let m = this.mats.get(key);
    if (!m) {
      m = this.make(look, variant, highlight);
      if (clip) {
        m.clippingPlanes = clip.planes;
        m.clipIntersection = clip.intersection;
      }
      this.mats.set(key, m);
    }
    return m;
  }

  /** The colour a look's faces start from (linear): what a section cap of the body is filled with. */
  baseColor(look: BodyLook): THREE.Color {
    return "token" in look.color ? this.palette().tone(look.color.token).color.clone() : srgb(look.color.tint);
  }

  get size() {
    return this.mats.size;
  }

  /** Disposes the materials no body uses any more (bodies that are gone, old tints). */
  sweep(used: ReadonlySet<THREE.Material>) {
    for (const [k, m] of this.mats) {
      if (used.has(m)) continue;
      m.dispose();
      this.mats.delete(k);
    }
  }

  /** Disposes every material; the next `face` call makes new ones. */
  clear() {
    for (const m of this.mats.values()) m.dispose();
    this.mats.clear();
  }

  private make(look: BodyLook, variant: FaceVariant, highlight: HighlightStyle | null): THREE.Material {
    const side = look.doubleSide ? THREE.DoubleSide : THREE.FrontSide;
    // Faces sit a little behind their edges so edges win the depth test.
    const offset = { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 };
    if (variant === "depth") {
      // Wireframe and hidden line: faces only hide what is behind them.
      return new THREE.MeshBasicMaterial({ colorWrite: false, side, ...offset });
    }
    const p = this.palette();
    const def: Partial<PresetDef> = look.preset ? PRESETS[look.preset] : { metalness: 0, roughness: 0.4 };
    // Previews are lighter in Paper, where the green over a light part read muddy (Round 1 design critic).
    const base = look.preview ? p.params.previewOpacity : look.opacity;
    const opacity = variant === "xray" ? base * 0.25 : base;
    const transmission = variant === "shaded" && look.transmission;
    const depthWrite = opacity < 1 ? false : look.depthWrite;
    // A see-through face sits further back than an opaque one, so where the
    // two are coplanar (the 3D diff's faded model over its green added
    // faces) the opaque one wins every pixel instead of about half of them.
    if (!depthWrite) Object.assign(offset, { polygonOffsetFactor: 2, polygonOffsetUnits: 4 });
    const m = new THREE.MeshPhysicalMaterial({
      metalness: def.metalness ?? 0,
      roughness: def.roughness ?? 0.4,
      clearcoat: def.clearcoat ?? 0,
      clearcoatRoughness: def.clearcoatRoughness ?? 0,
      specularIntensity: def.specularIntensity ?? 1,
      sheen: def.sheen ?? 0,
      sheenRoughness: def.sheenRoughness ?? 1,
      transmission: transmission ? (def.transmission ?? 0) : 0,
      thickness: transmission ? (def.thickness ?? 0) : 0,
      ior: def.ior ?? 1.5,
      vertexColors: !!(look.faceColors || look.faceTints),
      transparent: opacity < 1,
      opacity,
      depthWrite,
      side,
      ...offset,
    });
    m.color.copy("token" in look.color ? p.tone(look.color.token).color : srgb(look.color.tint));
    // The vertex colours already carry the body's colour (faceTintAttribute); a highlight still mixes in over white.
    if (look.faceTints) m.color.setRGB(1, 1, 1);
    if (def.sheenToken) m.sheenColor.copy(p.tone(def.sheenToken).color);
    if (look.preview) {
      // A little glow in its own colour keeps a preview reading green or red on its shadowed sides.
      m.emissive.copy(m.color);
      m.emissiveIntensity = PREVIEW_EMISSIVE;
    }
    if (highlight) {
      // D-5: a highlighted body is lit in the highlight's colour, not just glowing with it.
      const tone = p.tone(HIGHLIGHT_TOKENS[highlight]).color;
      m.color.copy(mixSrgb(m.color, tone, BODY_TINT[highlight]));
      m.emissive.copy(tone);
      m.emissiveIntensity = BODY_EMISSIVE[highlight];
    }
    return m;
  }
}
