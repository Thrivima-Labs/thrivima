/**
 * Helical spring design values (R7-E), the same formulas as the Spring
 * feature's kernel report (crates/gc-features/src/regen/spring.rs, Shigley
 * ch. 10): `spring_properties`, the library's "spring for a rate" and the
 * Spring dialog's readout all use this. A test checks both agree.
 */

export type SpringKind = "compression" | "extension" | "torsion";
export type SpringEnds = "closed_ground" | "closed" | "open_ground" | "open";

export interface SpringMaterial {
  id: string;
  label: string;
  /** Shear and Young's moduli, MPa. */
  g: number;
  e: number;
  /** kg/m³ */
  density: number;
  /** Sut = a / d^m (MPa, d in mm) and the share of Sut allowed in shear closed solid. */
  a: number;
  m: number;
  share: number;
}

/** Shigley tables 10-4, 10-5 and 10-6, by the catalogue's material ids. */
export const SPRING_MATERIALS: readonly SpringMaterial[] = [
  { id: "music_wire", label: "Music wire (ASTM A228)", g: 81_700, e: 203_400, density: 7850, a: 2211, m: 0.145, share: 0.45 },
  { id: "hard_drawn", label: "Hard-drawn steel (A227)", g: 80_000, e: 197_900, density: 7850, a: 1783, m: 0.19, share: 0.45 },
  { id: "oil_tempered", label: "Oil-tempered steel (A229)", g: 77_200, e: 196_500, density: 7850, a: 1855, m: 0.187, share: 0.5 },
  { id: "chrome_silicon", label: "Chrome-silicon (A401)", g: 77_200, e: 203_400, density: 7850, a: 1974, m: 0.108, share: 0.5 },
  { id: "stainless_302", label: "Stainless 302 (A313)", g: 69_000, e: 193_000, density: 7920, a: 1867, m: 0.146, share: 0.35 },
  { id: "phosphor_bronze", label: "Phosphor bronze (B159)", g: 41_400, e: 103_400, density: 8860, a: 932, m: 0.064, share: 0.35 },
];

export const springMaterial = (id: string | undefined): SpringMaterial => SPRING_MATERIALS.find((m) => m.id === id) ?? SPRING_MATERIALS[0];

export interface SpringInput {
  type: SpringKind;
  /** Wire diameter, mean coil diameter, free length (mm). */
  wire_d: number;
  mean_d: number;
  active_coils: number;
  free_length?: number;
  ends?: SpringEnds;
  material?: string;
}

export interface SpringProps {
  type: SpringKind;
  material: string;
  shear_modulus_mpa: number;
  youngs_modulus_mpa: number;
  index: number;
  rate_n_per_mm?: number;
  rate_nmm_per_deg?: number;
  active_coils: number;
  total_coils: number;
  pitch_mm: number;
  free_length_mm: number;
  solid_height_mm: number;
  max_deflection_mm?: number;
  force_at_solid_n?: number;
  stress_at_solid_mpa?: number;
  bergstrasser_factor: number;
  tensile_strength_mpa: number;
  allowable_stress_mpa: number;
  outer_diameter_mm: number;
  inner_diameter_mm: number;
  slenderness?: number;
  warnings: string[];
}

/** Total coils, pitch and solid height of a compression spring (Shigley table 10-1). */
export function compressionEnds(ends: SpringEnds, d: number, na: number, l0: number): { total: number; pitch: number; solid: number; shortest: number } {
  switch (ends) {
    case "open": return { total: na, pitch: (l0 - d) / na, solid: d * (na + 1), shortest: d * na + d };
    case "open_ground": return { total: na + 1, pitch: l0 / (na + 1), solid: d * (na + 1), shortest: d * (na + 1) };
    case "closed": return { total: na + 2, pitch: (l0 - 3 * d) / na, solid: d * (na + 3), shortest: d * na + 3 * d };
    default: return { total: na + 2, pitch: (l0 - 2 * d) / na, solid: d * (na + 2), shortest: d * na + 2 * d };
  }
}

const r3 = (v: number) => String(Math.round(v * 1000) / 1000);

/** The spring's properties, or throws with what to change. */
export function springProperties(s: SpringInput): SpringProps {
  const d = s.wire_d, dm = s.mean_d, na = s.active_coils;
  if (!(d > 0)) throw new Error("the wire diameter must be more than 0");
  if (!(dm > d)) throw new Error(`the mean diameter (${r3(dm)} mm) must be bigger than the wire (${r3(d)} mm)`);
  if (!(na >= 1)) throw new Error("a spring needs at least 1 active coil");
  const mat = springMaterial(s.material);
  const c = dm / d;
  const kb = (4 * c + 2) / (4 * c - 3);
  const sut = mat.a / d ** mat.m;
  const warnings: string[] = [];
  if (c < 4) warnings.push(`spring index D/d = ${r3(c)} is below 4: hard to wind; use a thinner wire or a bigger diameter`);
  else if (c > 12) warnings.push(`spring index D/d = ${r3(c)} is above 12: prone to tangling; use a thicker wire or a smaller diameter`);
  const rate = (mat.g * d ** 4) / (8 * dm ** 3 * na);
  const p: SpringProps = {
    type: s.type, material: mat.id, shear_modulus_mpa: mat.g, youngs_modulus_mpa: mat.e, index: c,
    active_coils: na, total_coils: na, pitch_mm: d * 1.02, free_length_mm: 0, solid_height_mm: d * (na + 1),
    bergstrasser_factor: kb, tensile_strength_mpa: sut, allowable_stress_mpa: mat.share * sut,
    outer_diameter_mm: dm + d, inner_diameter_mm: dm - d, warnings,
  };
  if (s.type === "extension") {
    p.rate_n_per_mm = rate;
    p.free_length_mm = d * (na + 1) + 2 * (dm - d);
  } else if (s.type === "torsion") {
    p.rate_nmm_per_deg = ((mat.e * d ** 4) / (64 * dm * na)) * (Math.PI / 180);
    p.free_length_mm = d * (na + 1);
  } else {
    const l0 = s.free_length ?? 0;
    const ends = compressionEnds(s.ends ?? "closed_ground", d, na, l0);
    if (ends.pitch <= d + 1e-9) {
      throw new Error(`a free length of ${r3(l0)} mm is too short for ${r3(na)} active coils of ${r3(d)} mm wire: the coils would touch. Make it longer than ${r3(ends.shortest)} mm, or use fewer coils`);
    }
    const travel = l0 - ends.solid;
    const force = rate * travel;
    const tau = (kb * 8 * force * dm) / (Math.PI * d ** 3);
    Object.assign(p, {
      rate_n_per_mm: rate, total_coils: ends.total, pitch_mm: ends.pitch, free_length_mm: l0, solid_height_mm: ends.solid,
      max_deflection_mm: travel, force_at_solid_n: force, stress_at_solid_mpa: tau, slenderness: l0 / dm,
    });
    if (tau > p.allowable_stress_mpa) warnings.push(`closed solid the wire sees ${r3(Math.round(tau))} MPa, over the ${r3(Math.round(p.allowable_stress_mpa))} MPa it takes without setting: use thicker wire, more coils or a shorter free length`);
    if (l0 / dm > 4) warnings.push(`free length ÷ diameter = ${r3(l0 / dm)}: above about 4 a compression spring may buckle unless guided on a rod or in a bore`);
  }
  return p;
}

/** Active coils for a wanted rate: Nₐ = G d⁴ / (8 D³ k) (compression, extension), E d⁴ / (64 D k) per radian (torsion, k in N·mm/deg). */
export function coilsForRate(type: SpringKind, wire_d: number, mean_d: number, rate: number, material?: string): number {
  const mat = springMaterial(material);
  if (!(rate > 0)) throw new Error("the rate must be more than 0");
  return type === "torsion"
    ? ((mat.e * wire_d ** 4) / (64 * mean_d)) * (Math.PI / 180) / rate
    : (mat.g * wire_d ** 4) / (8 * mean_d ** 3 * rate);
}
