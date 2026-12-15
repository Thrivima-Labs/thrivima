/**
 * Material presets (plan §3.4, REN-3): the one table both renderers draw
 * from. The app's WebGL viewport (apps/web/src/viewport/materials.ts) turns
 * a preset into a MeshPhysicalMaterial; the headless renderer behind MCP's
 * `capture_view` (viewRender.ts) shades with the same numbers in software.
 * It lives here because ai-core cannot import from the app, and a second
 * list would drift.
 *
 * Kernel and OpenSCAD meshes have no UVs, so a preset is colour, metalness,
 * roughness and a few physical extras, never a texture.
 *
 * `token` is the CSS custom property the app reads (styles/viewport-tokens.css,
 * the same value in every theme); `hex` is that value, for code with no CSS.
 * apps/web/src/viewport/materials.test.ts fails when the two disagree.
 */

export type MaterialPreset =
  | "cad-satin"
  | "aluminium-6061"
  | "steel"
  | "stainless-steel-304"
  | "brass"
  | "copper"
  | "titanium-ti6al4v"
  | "abs"
  | "pla"
  | "petg"
  | "nylon-pa12"
  | "acetal-pom"
  | "polycarbonate"
  | "wood-oak"
  | "tpu-95a"
  | "anodised-aluminium"
  | "pcb-fr4"
  | "carbon-fibre"
  | "scad-color";

export interface PresetDef {
  /** The colour token (sRGB), as the app reads it. */
  token: string;
  /** The token's value: the colour without CSS. */
  hex: string;
  metalness: number;
  roughness: number;
  clearcoat?: number;
  clearcoatRoughness?: number;
  specularIntensity?: number;
  sheen?: number;
  sheenRoughness?: number;
  sheenToken?: string;
  /** Polycarbonate: drawn with transmission when the GPU and the scene allow it, else translucent. */
  transmission?: number;
  thickness?: number;
  ior?: number;
}

/** Plan §3.4. "cad-satin" is the default part look (D-4); "scad-color" an OpenSCAD `color()`. */
export const PRESETS: Readonly<Record<MaterialPreset, Readonly<PresetDef>>> = {
  "cad-satin": { token: "--part-default", hex: "#98a2ae", metalness: 0, roughness: 0.4, clearcoat: 0.35, clearcoatRoughness: 0.3, specularIntensity: 0.6 },
  "aluminium-6061": { token: "--mat-aluminium-6061", hex: "#d4d8dc", metalness: 1, roughness: 0.32 },
  steel: { token: "--mat-steel", hex: "#b9bcbf", metalness: 1, roughness: 0.3 },
  "stainless-steel-304": { token: "--mat-stainless-steel-304", hex: "#c4c6c8", metalness: 1, roughness: 0.22 },
  brass: { token: "--mat-brass", hex: "#d8b46a", metalness: 1, roughness: 0.28 },
  copper: { token: "--mat-copper", hex: "#e3a181", metalness: 1, roughness: 0.3 },
  "titanium-ti6al4v": { token: "--mat-titanium-ti6al4v", hex: "#b8b1a8", metalness: 1, roughness: 0.4 },
  abs: { token: "--mat-abs", hex: "#e9e6dd", metalness: 0, roughness: 0.5, specularIntensity: 0.5 },
  pla: { token: "--mat-pla", hex: "#3f7fd0", metalness: 0, roughness: 0.38, clearcoat: 0.2, clearcoatRoughness: 0.3 },
  petg: { token: "--mat-petg", hex: "#2f6f8f", metalness: 0, roughness: 0.22, clearcoat: 0.5, clearcoatRoughness: 0.15 },
  "nylon-pa12": {
    token: "--mat-nylon-pa12", hex: "#dcdad4", metalness: 0, roughness: 0.85, specularIntensity: 0.35,
    sheen: 0.4, sheenRoughness: 0.8, sheenToken: "--mat-nylon-pa12-sheen",
  },
  "acetal-pom": { token: "--mat-acetal-pom", hex: "#f1efe9", metalness: 0, roughness: 0.35, specularIntensity: 0.6 },
  polycarbonate: { token: "--mat-polycarbonate", hex: "#e8f0f5", metalness: 0, roughness: 0.05, transmission: 0.9, thickness: 2, ior: 1.586 },
  "wood-oak": { token: "--mat-wood-oak", hex: "#b08a5a", metalness: 0, roughness: 0.7, specularIntensity: 0.35 },
  // Printed flexible parts: near black, rough, a dull sheen.
  "tpu-95a": { token: "--mat-tpu-95a", hex: "#26272a", metalness: 0, roughness: 0.7, specularIntensity: 0.45, sheen: 0.25, sheenRoughness: 0.7, sheenToken: "--mat-tpu-95a-sheen" },
  // Type II black/graphite anodise: still a metal, but the oxide scatters, so the highlight is broad.
  "anodised-aluminium": { token: "--mat-anodised-aluminium", hex: "#45484d", metalness: 1, roughness: 0.45 },
  // FR-4 under green solder mask: a dielectric with a thin glossy coat.
  "pcb-fr4": { token: "--mat-pcb-fr4", hex: "#1d6b3c", metalness: 0, roughness: 0.4, clearcoat: 0.3, clearcoatRoughness: 0.25 },
  // Carbon fibre in clear epoxy: dark, a fine rough base under a hard gloss coat (no weave: meshes have no UVs).
  "carbon-fibre": { token: "--mat-carbon-fibre", hex: "#1c1d20", metalness: 0, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.06, specularIntensity: 0.7 },
  "scad-color": { token: "--part-default", hex: "#98a2ae", metalness: 0, roughness: 0.42, clearcoat: 0.25, clearcoatRoughness: 0.3, specularIntensity: 0.6 },
};

/** Colours a preset refers to that are not its own body colour (sheens), by token. */
export const PRESET_EXTRA_HEX: Readonly<Record<string, string>> = {
  "--mat-nylon-pa12-sheen": "#ffffff",
  "--mat-tpu-95a-sheen": "#8a8d93",
};

export const MATERIAL_PRESETS = Object.keys(PRESETS) as MaterialPreset[];

/**
 * BOM material names (`MATERIALS` in materials.ts, which the app's Parts list
 * and BOM offer) → presets. A unit test keeps the two lists in step.
 */
export const BOM_MATERIAL_PRESETS: Readonly<Record<string, MaterialPreset>> = {
  Steel: "steel",
  "Stainless steel 304": "stainless-steel-304",
  "Aluminium 6061": "aluminium-6061",
  Brass: "brass",
  Copper: "copper",
  "Titanium Ti-6Al-4V": "titanium-ti6al4v",
  ABS: "abs",
  PLA: "pla",
  PETG: "petg",
  "Nylon PA12": "nylon-pa12",
  Polycarbonate: "polycarbonate",
  "Acetal (POM)": "acetal-pom",
  "Wood (oak)": "wood-oak",
  "TPU 95A": "tpu-95a",
  "Anodised aluminium": "anodised-aluminium",
  "FR-4 (PCB)": "pcb-fr4",
  "Carbon fibre": "carbon-fibre",
};

/** American spellings and loose names a person or an agent types, folded to the BOM's. */
const normalName = (s: string) => s.trim().toLowerCase().replace(/aluminum/g, "aluminium").replace(/anodized/g, "anodised").replace(/fiber/g, "fibre");

const BOM_BY_LOWER = new Map(Object.entries(BOM_MATERIAL_PRESETS).map(([k, v]) => [normalName(k), v]));
// Names that are not BOM rows but mean one: what an agent writes for a board or a flexible part.
for (const [k, v] of [["pcb", "pcb-fr4"], ["fr-4", "pcb-fr4"], ["fr4", "pcb-fr4"], ["tpu", "tpu-95a"], ["anodised", "anodised-aluminium"], ["cfrp", "carbon-fibre"]] as const) BOM_BY_LOWER.set(k, v);

export const isMaterialPreset = (s: string): s is MaterialPreset => Object.hasOwn(PRESETS, s);

/** A preset id, or a BOM material name in any case (and US spelling); null when it names neither. */
export function presetFor(nameOrPreset: string | null | undefined): MaterialPreset | null {
  const s = nameOrPreset?.trim();
  if (!s) return null;
  if (isMaterialPreset(s)) return s;
  return BOM_BY_LOWER.get(normalName(s)) ?? null;
}

/** sRGB 0..1 of a `#rrggbb`. */
export function hexToSrgb(hex: string): [number, number, number] {
  const n = parseInt(hex.replace("#", ""), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
