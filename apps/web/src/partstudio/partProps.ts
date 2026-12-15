/**
 * Per-body material, density and colour on a Component. Stored as
 * `collections.parts[bodyId]` and written with `Op::SetEntry`, the same
 * last-writer-wins path an Assembly instance uses.
 *
 * Mass is volume × density. The kernel reports volume in mm³; manufacturing
 * densities are g/cm³, so grams = mm³ × 0.001 × ρ. A 21 cm³ Aluminium 6061
 * block is 56.7 g.
 */
import { MATERIALS } from "../tabs/bomData";
import { appearanceFor } from "../viewport/materials";
import type { Appearance } from "../viewport/types";
import type { PartStudio } from "../doc/types";

export { MATERIALS };

export const PARTS_COLLECTION = "parts";

/** Standard manufacturing materials offered in Properties, densest first is not required; keep BOM order. */
export const MATERIAL_NAMES = Object.keys(MATERIALS);

export interface PartProps {
  /** User-chosen Bodies-list name. Missing: the kernel's "Part N". */
  name?: string;
  material?: string;
  /** Density in g/cm³. Missing: use the material's standard density. */
  density?: number;
  /** sRGB 0..1 tint. */
  color?: [number, number, number];
  /** Display only (appearance/opacity.ts): how opaque the part is drawn, 0..1; absent is opaque. */
  appearance?: { opacity: number };
  /** Fixed in place: drags, Move, Orient and Mate leave it where it is (ai-core orient.ts). */
  fixed?: boolean;
}

export function parsePartProps(v: unknown): PartProps {
  if (!v || typeof v !== "object") return {};
  const o = v as Record<string, unknown>;
  const out: PartProps = {};
  if (typeof o.name === "string" && o.name.trim()) out.name = o.name.trim();
  if (typeof o.material === "string" && o.material.trim()) out.material = o.material.trim();
  const d = Number(o.density);
  if (Number.isFinite(d) && d > 0) out.density = d;
  const color = parseRgb(o.color);
  if (color) out.color = color;
  const op = o.appearance && typeof o.appearance === "object" ? Number((o.appearance as { opacity?: unknown }).opacity) : NaN;
  if (Number.isFinite(op)) out.appearance = { opacity: clamp01(op) };
  if (o.fixed === true) out.fixed = true;
  return out;
}

function parseRgb(v: unknown): [number, number, number] | undefined {
  if (!Array.isArray(v) || v.length < 3) return undefined;
  const rgb = v.slice(0, 3).map((n) => Number(n));
  if (rgb.some((n) => !Number.isFinite(n))) return undefined;
  return [clamp01(rgb[0]), clamp01(rgb[1]), clamp01(rgb[2])];
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/** Drop empty fields; density that matches the material's standard is implied. */
export function serializePartProps(p: PartProps): Record<string, unknown> | null {
  const out: Record<string, unknown> = {};
  if (p.name?.trim()) out.name = p.name.trim();
  const material = p.material?.trim() || undefined;
  if (material) out.material = material;
  if (p.density != null && Number.isFinite(p.density) && p.density > 0) {
    const standard = materialDensity(material);
    if (standard == null || Math.abs(p.density - standard) > 1e-6) out.density = p.density;
  }
  if (p.color) out.color = p.color.map((c) => Math.round(clamp01(c) * 1000) / 1000);
  if (p.appearance && Number.isFinite(p.appearance.opacity)) out.appearance = { opacity: clamp01(p.appearance.opacity) };
  if (p.fixed) out.fixed = true;
  return Object.keys(out).length ? out : null;
}

export function materialDensity(name: string | undefined): number | undefined {
  if (!name) return undefined;
  const key = name.trim().toLowerCase();
  for (const [k, v] of Object.entries(MATERIALS)) {
    if (k.toLowerCase() === key) return v;
  }
  return undefined;
}

/** Density used for mass: an explicit override, else the material's standard. */
export function densityOf(p: PartProps | undefined): number | undefined {
  if (p?.density != null && Number.isFinite(p.density) && p.density > 0) return p.density;
  return materialDensity(p?.material);
}

/** Kernel volume is mm³. mass_g = volume_mm³ × 0.001 × density_g/cm³. */
export function massGrams(volumeMm3: number | undefined, densityGcm3: number | undefined): number | undefined {
  if (volumeMm3 == null || densityGcm3 == null) return undefined;
  if (!Number.isFinite(volumeMm3) || !Number.isFinite(densityGcm3) || densityGcm3 <= 0) return undefined;
  return volumeMm3 * 0.001 * densityGcm3;
}

export function appearanceOf(p: PartProps | undefined): Appearance | undefined {
  if (!p || (!p.material && !p.color && !p.appearance)) return undefined;
  const a = appearanceFor(p.material ?? null, p.color ?? null);
  return p.appearance && p.appearance.opacity < 1 ? { ...a, opacity: p.appearance.opacity } : a;
}

export function rgbToHex(rgb: readonly [number, number, number]): string {
  const ch = (c: number) => Math.round(clamp01(c) * 255).toString(16).padStart(2, "0");
  return `#${ch(rgb[0])}${ch(rgb[1])}${ch(rgb[2])}`;
}

export function hexToRgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function partsMap(ps: Pick<PartStudio, "collections">): Record<string, PartProps> {
  const raw = (ps.collections?.[PARTS_COLLECTION] ?? {}) as Record<string, unknown>;
  const out: Record<string, PartProps> = {};
  for (const [id, v] of Object.entries(raw)) out[id] = parsePartProps(v);
  return out;
}

/** Label in the Bodies list: a stored name, else the kernel's "Part N". */
export function displayPartName(kernel: string | undefined, props?: PartProps | null): string {
  return props?.name?.trim() || kernel?.trim() || "Part";
}

/** Set or clear a custom name. Storing the kernel's default is the same as none. */
export function withPartName(p: PartProps, name: string, kernel?: string): PartProps {
  const next: PartProps = { ...p };
  const t = name.trim();
  if (!t || (kernel != null && t === kernel.trim())) delete next.name;
  else next.name = t;
  return next;
}

export function partNameTaken(
  name: string,
  exceptId: string,
  bodies: { id: string; name?: string }[],
  parts: Record<string, PartProps>,
): string | null {
  const t = name.trim().toLowerCase();
  if (!t) return null;
  const clash = bodies.find((b) => b.id !== exceptId && displayPartName(b.name, parts[b.id]).toLowerCase() === t);
  return clash ? `A part named ${displayPartName(clash.name, parts[clash.id])} already exists` : null;
}

export function withMaterial(p: PartProps, material: string | undefined): PartProps {
  const next: PartProps = { ...p };
  if (!material) {
    delete next.material;
    return next;
  }
  next.material = material;
  const d = materialDensity(material);
  if (d != null) next.density = d;
  return next;
}

export function systemMassGrams(
  bodies: { id: string; mass?: { volume: number } }[],
  propsOf: (id: string) => PartProps | undefined,
): { total: number | undefined; unweighed: number } {
  let total = 0;
  let weighed = 0;
  let unweighed = 0;
  for (const b of bodies) {
    const g = massGrams(b.mass?.volume, densityOf(propsOf(b.id)));
    if (g == null) unweighed++;
    else {
      total += g;
      weighed++;
    }
  }
  return { total: weighed ? total : undefined, unweighed };
}
