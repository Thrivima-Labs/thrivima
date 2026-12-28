/**
 * Curated Industrial Design CMF (Color, Material, Finish) presets shared by
 * `set_part` (AI & MCP) and visual reviews.
 *
 * Each finish pairs a calibrated physical BOM material (metalness, roughness,
 * clearcoat, density) with a muted editorial sRGB swatch inspired by modern
 * matte 3D-printed filaments, anodised metals, and industrial design palettes
 * (Dieter Rams, Teenage Engineering, Bambu Matte PLA).
 */
import type { Rgb3 } from "./featureColors";

export interface CmfFinish {
  id: string;
  label: string;
  material: string;
  hex: string;
  rgb: Rgb3;
  opacity?: number;
  category: "matte_plastic" | "metal" | "elastomer" | "transparent" | "natural" | "electronics";
}

function hexToRgb3(hex: string): Rgb3 {
  const n = parseInt(hex.replace("#", ""), 16);
  return [
    Math.round((((n >> 16) & 255) / 255) * 1000) / 1000,
    Math.round((((n >> 8) & 255) / 255) * 1000) / 1000,
    Math.round(((n & 255) / 255) * 1000) / 1000,
  ];
}

function finish(
  id: string,
  label: string,
  material: string,
  hex: string,
  category: CmfFinish["category"],
  opacity?: number,
): CmfFinish {
  return { id, label, material, hex, rgb: hexToRgb3(hex), category, ...(opacity !== undefined ? { opacity } : {}) };
}

export const CMF_FINISHES: readonly CmfFinish[] = [
  // Matte & satin editorial plastics (60% / 30% / 10% product design palettes)
  finish("matte_ivory", "Matte Ivory PLA", "ABS", "#f1ede4", "matte_plastic"),
  finish("matte_charcoal", "Matte Charcoal ABS", "ABS", "#2f3338", "matte_plastic"),
  finish("matte_slate", "Matte Warm Slate", "ABS", "#59626d", "matte_plastic"),
  finish("matte_sage", "Matte Sage Green", "PLA", "#738a66", "matte_plastic"),
  finish("matte_olive", "Matte Olive Green", "PLA", "#627347", "matte_plastic"),
  finish("matte_teal", "Deep Satin Teal", "PLA", "#1f6c68", "matte_plastic"),
  finish("muted_sky", "Muted Sky Blue", "PLA", "#5899b8", "matte_plastic"),
  finish("blush_pink", "Matte Blush Pink", "ABS", "#dfa5aa", "matte_plastic"),
  finish("terracotta", "Matte Terracotta", "ABS", "#c66b4c", "matte_plastic"),
  finish("warm_ochre", "Warm Ochre Gold", "PLA", "#c99846", "matte_plastic"),
  finish("cobalt_accent", "Cobalt Accent", "PETG", "#2d5ea6", "matte_plastic"),
  finish("safety_orange", "Safety Orange Accent", "PLA", "#e5632a", "matte_plastic"),
  // Metals
  finish("anodized_silver", "Anodised Silver", "Aluminium 6061", "#d4d8dc", "metal"),
  finish("anodized_graphite", "Anodised Graphite", "Anodised aluminium", "#43474d", "metal"),
  finish("brushed_steel", "Brushed Stainless Steel", "Stainless steel 304", "#c3c6c9", "metal"),
  finish("satin_brass", "Satin Brass", "Brass", "#cfa75c", "metal"),
  finish("warm_copper", "Warm Copper", "Copper", "#d99474", "metal"),
  // Elastomers, transparents, natural & electronics
  finish("rubber_grip", "Matte Black Rubber Grip", "TPU 95A", "#25272b", "elastomer"),
  finish("smoked_acrylic", "Smoked Acrylic", "Polycarbonate", "#4f5966", "transparent", 0.55),
  finish("clear_acrylic", "Clear Acrylic", "Polycarbonate", "#e8f0f5", "transparent"),
  finish("warm_oak", "Warm Oak Wood", "Wood (oak)", "#b58d5e", "natural"),
  finish("matte_pcb_green", "Matte PCB Green", "FR-4 (PCB)", "#1e6b3d", "electronics"),
  finish("carbon_matte", "Carbon Fibre", "Carbon fibre", "#202226", "electronics"),
];

const BY_KEY = new Map<string, CmfFinish>();
for (const f of CMF_FINISHES) {
  BY_KEY.set(f.id, f);
  BY_KEY.set(f.id.replace(/_/g, "-"), f);
  BY_KEY.set(f.id.replace(/_/g, " "), f);
  BY_KEY.set(f.label.toLowerCase(), f);
}

export const CMF_FINISH_IDS: readonly string[] = CMF_FINISHES.map((f) => f.id);

/** Resolve a CMF finish id or display name (case-insensitive, `-`/`_`/space tolerant). */
export function resolveCmfFinish(input: string | null | undefined): CmfFinish | null {
  if (!input) return null;
  const k = input.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return BY_KEY.get(k) ?? BY_KEY.get(input.trim().toLowerCase()) ?? null;
}

/** Curated 60-30-10 palettes that work across desk gadgets, enclosures, robotics, and toys. */
export const EDITORIAL_PALETTES = {
  botanical: { primary: "matte_teal", secondary: "blush_pink", neutral: "matte_ivory", accent: "warm_ochre" },
  atelier: { primary: "matte_ivory", secondary: "matte_charcoal", neutral: "anodized_silver", accent: "safety_orange" },
  coastal: { primary: "muted_sky", secondary: "matte_ivory", neutral: "brushed_steel", accent: "terracotta" },
  heritage: { primary: "matte_olive", secondary: "matte_ivory", neutral: "warm_oak", accent: "satin_brass" },
  technical: { primary: "matte_charcoal", secondary: "anodized_graphite", neutral: "anodized_silver", accent: "cobalt_accent" },
} as const;
