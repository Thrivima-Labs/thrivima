/**
 * Viewport colours and look parameters (plan §2.3, §3.2, §3.3).
 *
 * Every colour the view draws comes from a CSS custom property, mostly in
 * styles/viewport-tokens.css, so CSS stays the single source of truth. Tokens
 * are read from the stylesheets' `:root` and `:root[data-theme="light"]`
 * rules, not from computed style, for two reasons:
 * - the `theme` prop changes before the shell sets `data-theme` (React runs a
 *   child's effects before its parent's), so computed style would still hold
 *   the old theme when the Viewport reacts to the new one;
 * - a palette must exist for a theme the document is not showing (the material
 *   board renders both, thumbnails may too).
 */
import * as THREE from "three";

export type ThemeName = "dark" | "light";

interface ThemeParams {
  /** NeutralToneMapping exposure (D-1). */
  exposure: number;
  /** `scene.environmentIntensity` of the Component IBL. */
  envIntensity: number;
  /** Camera-relative key, fill and rim (no shadow maps: a face turned to the camera stays lit). */
  keyIntensity: number;
  fillIntensity: number;
  rimIntensity: number;
  /** For S1 M2 (contact shadow) and M4 (ambient occlusion). */
  contactShadowOpacity: number;
  aoIntensity: number;
  /** Opacity of feature previews and 3D-diff additions and removals (plan §3.4 roles). */
  previewOpacity: number;
}

/**
 * Plan §2.3 "Numeric viewport parameters", re-balanced with the Component
 * environment and the fill and rim lights: a CAD-satin plate in Iso reads
 * top/front 1.47 (Graphite) and 1.44 (Daylight) in relative luminance, the
 * validated prototype's 1.42, and a SCAD steelblue top (101, 175, 236), the
 * prototype's (103, 174, 235). e2e/viewport.mjs holds both.
 */
export const THEME_PARAMS: Readonly<Record<ThemeName, Readonly<ThemeParams>>> = {
  dark: { exposure: 1.0, envIntensity: 1.0, keyIntensity: 1.7, fillIntensity: 0.45, rimIntensity: 0.55, contactShadowOpacity: 0.9, aoIntensity: 0.85, previewOpacity: 0.85 },
  light: { exposure: 1.0, envIntensity: 1.05, keyIntensity: 1.55, fillIntensity: 0.5, rimIntensity: 0.45, contactShadowOpacity: 0.75, aoIntensity: 0.75, previewOpacity: 0.75 },
};

/** sRGB components 0..1 and alpha. */
export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

/**
 * A CSS colour as tokens write them: `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`,
 * `rgb()` or `rgba()` (comma or space syntax, numbers or percentages). Other
 * forms return null: tokens.css promises plain hex or rgba(), and a unit test
 * holds every viewport token to that.
 */
export function parseColor(input: string): Rgba | null {
  const s = input.trim().toLowerCase();
  const hex = /^#([0-9a-f]+)$/.exec(s);
  if (hex) {
    let h = hex[1];
    if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join("");
    if (h.length !== 6 && h.length !== 8) return null;
    const byte = (i: number) => parseInt(h.slice(i, i + 2), 16) / 255;
    return { r: byte(0), g: byte(2), b: byte(4), a: h.length === 8 ? byte(6) : 1 };
  }
  const fn = /^rgba?\(([^)]*)\)$/.exec(s);
  if (!fn) return null;
  const parts = fn[1].split(/[\s,/]+/).filter(Boolean);
  if (parts.length !== 3 && parts.length !== 4) return null;
  const num = (p: string, scale: number) => (p.endsWith("%") ? parseFloat(p) / 100 : parseFloat(p) / scale);
  const [r, g, b] = parts.slice(0, 3).map((p) => num(p, 255));
  const a = parts.length === 4 ? num(parts[3], 1) : 1;
  if (![r, g, b, a].every(Number.isFinite)) return null;
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  return { r: clamp(r), g: clamp(g), b: clamp(b), a: clamp(a) };
}

/**
 * sRGB components (0..1) as a colour in three's linear working space. Every
 * numeric colour entering the view goes through here (`ViewBody.color`,
 * appearance tints, tokens): `new Color(r, g, b)` would take them as linear
 * and wash them out (REN-2).
 */
export function srgb(rgb: Rgba | readonly number[]): THREE.Color {
  const [r, g, b] = Array.isArray(rgb) ? rgb : [(rgb as Rgba).r, (rgb as Rgba).g, (rgb as Rgba).b];
  return new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace);
}

/**
 * `a` moved toward `b` by `t` (0..1), mixed in sRGB rather than in linear
 * light: a linear mix of steelblue and amber is pink, an sRGB one amber.
 */
export function mixSrgb(a: THREE.Color, b: THREE.Color, t: number): THREE.Color {
  const x = a.getRGB({ r: 0, g: 0, b: 0 }, THREE.SRGBColorSpace);
  const y = b.getRGB({ r: 0, g: 0, b: 0 }, THREE.SRGBColorSpace);
  return new THREE.Color().setRGB(x.r + (y.r - x.r) * t, x.g + (y.g - x.g) * t, x.b + (y.b - x.b) * t, THREE.SRGBColorSpace);
}

/** A resolved token: the linear colour, its alpha and the CSS text it came from. */
export interface Tone {
  /** Linear working-space colour. Shared: copy it, never mutate it. */
  readonly color: THREE.Color;
  readonly alpha: number;
  /** The resolved CSS value, for canvas 2D and DOM use. */
  readonly css: string;
}

/** Custom properties declared on `:root` and on `:root[data-theme="light"]`. */
export interface TokenBlocks {
  root: ReadonlyMap<string, string>;
  light: ReadonlyMap<string, string>;
}

const LIGHT_SELECTOR = ":root[data-theme=light]";

/** Which block a selector feeds: whitespace and quotes vary (minifiers drop them, CSSOM adds them). */
const blockOf = <T,>(selector: string, root: T, light: T): T | null => {
  const sel = selector.replace(/[\s"']/g, "");
  return sel === ":root" ? root : sel === LIGHT_SELECTOR ? light : null;
};

/**
 * Token blocks from stylesheet source text. At-rules (`@media`…) are skipped:
 * they only adjust motion, never colour. Used by tests and by anything that
 * has CSS text but no document.
 */
export function tokenBlocksFromCss(...texts: string[]): TokenBlocks {
  const root = new Map<string, string>();
  const light = new Map<string, string>();
  for (const raw of texts) {
    const css = raw.replace(/\/\*[\s\S]*?\*\//g, "");
    let i = 0;
    while (i < css.length) {
      const open = css.indexOf("{", i);
      if (open < 0) break;
      const selector = css.slice(i, open).trim();
      // Find the matching brace, so nested at-rule blocks are skipped whole.
      let depth = 1;
      let j = open + 1;
      for (; j < css.length && depth > 0; j++) {
        if (css[j] === "{") depth++;
        else if (css[j] === "}") depth--;
      }
      const body = css.slice(open + 1, j - 1);
      i = j;
      const into = blockOf(selector, root, light);
      if (!into) continue;
      for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);?/g)) into.set(m[1], m[2].trim());
    }
  }
  return { root, light };
}

/** Token blocks from the document's stylesheets (CSSOM; same rules as above). */
function tokenBlocksFromDocument(doc: Document): TokenBlocks {
  const root = new Map<string, string>();
  const light = new Map<string, string>();
  const visit = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSImportRule) {
        try {
          if (rule.styleSheet) visit(rule.styleSheet.cssRules);
        } catch {
          // A sheet from another origin cannot be read; tokens never live there.
        }
        continue;
      }
      if (!(rule instanceof CSSStyleRule)) continue;
      const into = blockOf(rule.selectorText, root, light);
      if (!into) continue;
      for (let k = 0; k < rule.style.length; k++) {
        const p = rule.style.item(k);
        if (p.startsWith("--")) into.set(p, rule.style.getPropertyValue(p).trim());
      }
    }
  };
  for (const sheet of Array.from(doc.styleSheets)) {
    try {
      visit(sheet.cssRules);
    } catch {
      // As above: unreadable sheets hold no tokens.
    }
  }
  return { root, light };
}

/**
 * A token's value in `theme` with `var()` references substituted, as the
 * cascade would compute it on the root element: the light rule overrides
 * `:root`, and references resolve in the same theme.
 */
export function resolveToken(blocks: TokenBlocks, theme: ThemeName, name: string, depth = 0): string | undefined {
  if (depth > 16) return undefined;
  const raw = (theme === "light" ? blocks.light.get(name) : undefined) ?? blocks.root.get(name);
  if (raw === undefined) return undefined;
  if (!raw.includes("var(")) return raw;
  let missing = false;
  const out = raw.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^)]*))?\)/g, (_, ref: string, fallback?: string) => {
    const v = resolveToken(blocks, theme, ref, depth + 1) ?? fallback?.trim();
    if (v === undefined) missing = true;
    return v ?? "";
  });
  return missing ? undefined : out;
}

let override: TokenBlocks | null = null;
let documentBlocks: TokenBlocks | null = null;
const palettes = new Map<ThemeName, ViewportPalette>();

/**
 * Reads tokens from `blocks` instead of the document: unit tests (which have
 * no document) and dev harnesses. Null goes back to the document.
 */
export function setTokenBlocks(blocks: TokenBlocks | null): void {
  override = blocks;
  invalidatePalettes();
}

/** Forget cached tokens, e.g. after a stylesheet changed (dev HMR). */
export function invalidatePalettes(): void {
  documentBlocks = null;
  palettes.clear();
}

if (import.meta.hot) import.meta.hot.on("vite:afterUpdate", invalidatePalettes);

function blocks(): TokenBlocks | null {
  if (override) return override;
  if (typeof document === "undefined") return null;
  if (!documentBlocks) {
    const b = tokenBlocksFromDocument(document);
    // Stylesheets not parsed yet: try again next time instead of caching nothing.
    if (b.root.size === 0) return null;
    documentBlocks = b;
  }
  return documentBlocks;
}

/** Reads the tokens before a view asks for them: it goes through every style rule of the page. */
export const warmTokens = (): void => void blocks();

// A missing token draws mid grey rather than throwing: the view stays usable
// and the unit test names the token.
const MISSING: Tone = Object.freeze({ color: srgb([0.5, 0.5, 0.5]), alpha: 1, css: "grey" });
const warned = new Set<string>();

/** The viewport's colours for one theme. */
export class ViewportPalette {
  private tones = new Map<string, Tone>();

  constructor(readonly theme: ThemeName) {}

  /** The token's resolved CSS value, or undefined when it is not defined. */
  css(token: string): string | undefined {
    const b = blocks();
    if (b) return resolveToken(b, this.theme, token);
    // No stylesheet rules to read (very early, or no document): computed
    // style of the root, which is right whenever the document shows `theme`.
    if (typeof document === "undefined") return undefined;
    return getComputedStyle(document.documentElement).getPropertyValue(token).trim() || undefined;
  }

  /** The token as a colour; cached per palette. */
  tone(token: string): Tone {
    const cached = this.tones.get(token);
    if (cached) return cached;
    const css = this.css(token);
    const rgba = css === undefined ? null : parseColor(css);
    if (css === undefined || !rgba) {
      if (!warned.has(token)) {
        warned.add(token);
        console.warn(`viewport: colour token ${token} is ${css === undefined ? "not defined" : `not a plain colour ("${css}")`}`);
      }
      return MISSING;
    }
    const t: Tone = Object.freeze({ color: srgb(rgba), alpha: rgba.a, css });
    if (blocks()) this.tones.set(token, t);
    return t;
  }

  get params(): Readonly<ThemeParams> {
    return THEME_PARAMS[this.theme];
  }
}

/** The palette for `theme`, cached until the stylesheets change. */
export function viewportPalette(theme: ThemeName): ViewportPalette {
  let p = palettes.get(theme);
  if (!p) palettes.set(theme, (p = new ViewportPalette(theme)));
  return p;
}

/**
 * Colour tokens the view reads directly, for the unit test that holds them
 * to be defined and parseable in both themes. Material tokens are listed in
 * materials.ts (`PRESETS`).
 */
export const VIEWPORT_TOKENS = [
  "--viewport-top",
  "--viewport-bottom",
  "--part-default",
  "--edge",
  "--edge-strong",
  "--grid-minor",
  "--grid-major",
  "--axis-x",
  "--axis-y",
  "--axis-z",
  "--select",
  "--preselect",
  "--select-2",
  "--select-halo",
  "--preview-add",
  "--preview-remove",
  "--danger",
  "--cube-face",
  "--cube-face-lit",
  "--cube-face-shade",
  "--cube-chamfer",
  "--cube-chamfer-shade",
  "--cube-hover",
  "--cube-hover-ink",
  "--cube-plate",
  "--cube-border",
  "--cube-text",
  "--cube-edge",
  "--sk-under",
  "--sk-full",
  "--sk-ready",
  "--sk-over",
  "--sk-construction",
  "--sk-reference",
  "--sk-guide",
  "--sk-plane-fill",
  "--accent-solid",
] as const;

export type ViewportToken = (typeof VIEWPORT_TOKENS)[number];
