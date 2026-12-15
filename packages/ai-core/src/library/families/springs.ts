/**
 * Springs (R7-E): helical compression springs with closed and ground ends,
 * extension springs with side loops, and torsion springs with straight
 * legs. Each is one Spring feature (exact B-rep on the server), so the part
 * reports its rate; "Custom" makes a spring for a wanted rate.
 *
 * Sizes: common stock music-wire springs (Lee Spring and Associated Spring
 * catalogue ranges); the rates are computed, not quoted.
 */
import { coilsForRate, compressionEnds, springProperties } from "../../spring";
import { len, nbr } from "../recipe";
import { num, pc, pe, type FeatureSpec, type LibraryFamily, type LibraryItem } from "../types";

const PARAMS = [
  len("wire_d", "Wire diameter", "1 mm"),
  len("mean_d", "Mean diameter", "8 mm"),
  nbr("active_coils", "Active coils", "8"),
  len("free_length", "Free length", "25 mm"),
  len("leg_length", "Leg length", "20 mm"),
];

const r2 = (v: number) => Math.round(v * 100) / 100;

function springFeature(type: "compression" | "extension" | "torsion"): FeatureSpec {
  return {
    kind: "feature",
    key: "spring",
    name: "Spring",
    feature: "spring",
    params: {
      type: pc(type),
      wire_d: pe("wire_d"),
      mean_d: pe("mean_d"),
      active_coils: pe("active_coils"),
      ...(type === "compression" ? { free_length: pe("free_length"), ends: pc("closed_ground") } : {}),
      ...(type === "extension" ? { hooks: pc("loop") } : {}),
      ...(type === "torsion" ? { leg_length: pe("leg_length") } : {}),
      material: pc("music_wire"),
    },
  };
}

/** A compression spring item (closed and ground ends, music wire). */
export function compressionItem(d: number, dm: number, l0: number, na: number): LibraryItem {
  const p = springProperties({ type: "compression", wire_d: d, mean_d: dm, active_coils: na, free_length: l0, ends: "closed_ground" });
  const k = r2(p.rate_n_per_mm!);
  return {
    config: `${num(d)} × Ø${num(dm + d)} × ${num(l0)} mm, ${num(r2(na))} coils`,
    choice: { Wire: `${num(d)} mm`, "Outside Ø": `${num(dm + d)} mm`, "Free length": `${num(l0)} mm` },
    vars: { wire_d: `${d} mm`, mean_d: `${dm} mm`, free_length: `${l0} mm`, active_coils: `${na}` },
    designation: `Compression spring ${num(d)} × Ø${num(dm + d)} × ${num(l0)} (${num(k)} N/mm)`,
    description: `Music wire Ø${num(d)}, OD ${num(dm + d)} mm, free length ${num(l0)} mm, ${num(r2(na))} active coils, closed and ground ends; k = ${num(k)} N/mm, solid ${num(r2(p.solid_height_mm))} mm`,
  };
}

export function extensionItem(d: number, dm: number, na: number): LibraryItem {
  const p = springProperties({ type: "extension", wire_d: d, mean_d: dm, active_coils: na });
  const k = r2(p.rate_n_per_mm!);
  return {
    config: `${num(d)} × Ø${num(dm + d)} × ${num(na)} coils`,
    choice: { Wire: `${num(d)} mm`, "Outside Ø": `${num(dm + d)} mm`, Coils: num(na) },
    vars: { wire_d: `${d} mm`, mean_d: `${dm} mm`, active_coils: `${na}` },
    designation: `Extension spring ${num(d)} × Ø${num(dm + d)} × ${num(na)} coils (${num(k)} N/mm)`,
    description: `Music wire Ø${num(d)}, OD ${num(dm + d)} mm, ${num(na)} coils, side loops; k = ${num(k)} N/mm, ${num(r2(p.free_length_mm))} mm inside the loops`,
  };
}

export function torsionItem(d: number, dm: number, na: number, leg: number): LibraryItem {
  const p = springProperties({ type: "torsion", wire_d: d, mean_d: dm, active_coils: na });
  const k = Math.round(p.rate_nmm_per_deg! * 1000) / 1000;
  return {
    config: `${num(d)} × Ø${num(dm + d)} × ${num(na)} coils, ${num(leg)} mm legs`,
    choice: { Wire: `${num(d)} mm`, "Outside Ø": `${num(dm + d)} mm`, Coils: num(na) },
    vars: { wire_d: `${d} mm`, mean_d: `${dm} mm`, active_coils: `${na}`, leg_length: `${leg} mm` },
    designation: `Torsion spring ${num(d)} × Ø${num(dm + d)} × ${num(na)} coils (${num(k)} N·mm/°)`,
    description: `Music wire Ø${num(d)}, OD ${num(dm + d)} mm, ${num(na)} coils, straight ${num(leg)} mm legs; k = ${num(k)} N·mm per degree`,
  };
}

const COMPRESSION = [
  [0.5, 4, 10, 6], [0.6, 5, 15, 8], [0.8, 6, 20, 8], [1, 8, 25, 8], [1, 10, 30, 7], [1.2, 10, 35, 10], [1.5, 12, 40, 9], [2, 16, 50, 8],
].map(([d, dm, l0, na]) => compressionItem(d, dm, l0, na));
const EXTENSION = [[0.5, 4, 20], [0.8, 6, 20], [1, 8, 15], [1.2, 10, 12]].map(([d, dm, na]) => extensionItem(d, dm, na));
const TORSION = [[0.8, 6, 4, 15], [1, 8, 5, 20], [1.5, 12, 5, 25]].map(([d, dm, na, leg]) => torsionItem(d, dm, na, leg));

const base = (i: LibraryItem) => ({ wire_d: "1 mm", mean_d: "8 mm", active_coils: "8", free_length: "25 mm", leg_length: "20 mm", ...i.vars });

export const COMPRESSION_SPRING_FAMILY: LibraryFamily = {
  id: "compression-spring",
  name: "Compression spring",
  category: "springs",
  summary: "Helical compression springs, closed and ground ends, music wire; stock sizes or one made for the rate you need.",
  source: "Shigley, Mechanical Engineering Design, ch. 10 (rates, ends, solid height); sizes from common stock ranges.",
  keywords: ["spring", "compression", "coil spring", "helical", "rate", "stiffness"],
  frame: "Axis Z on the origin, from z = 0 to the free length.",
  material: "Steel",
  pickers: ["Wire", "Outside Ø", "Free length"],
  variants: [{ key: "compression", tabName: "Compression spring", partName: "Compression spring", variables: base(COMPRESSION[3]), items: [COMPRESSION[3], ...COMPRESSION.filter((_, i) => i !== 3)], features: [springFeature("compression")] }],
  defaultItem: `compression/${COMPRESSION[3].config}`,
  params: PARAMS,
};

export const EXTENSION_SPRING_FAMILY: LibraryFamily = {
  id: "extension-spring",
  name: "Extension spring",
  category: "springs",
  summary: "Close-wound extension springs with side loops, music wire.",
  source: "Shigley, Mechanical Engineering Design, ch. 10; sizes from common stock ranges.",
  keywords: ["spring", "extension", "tension spring", "helical", "rate"],
  frame: "Axis Z on the origin; the body from z = 0, loops beyond each end.",
  material: "Steel",
  pickers: ["Wire", "Outside Ø", "Coils"],
  variants: [{ key: "extension", tabName: "Extension spring", partName: "Extension spring", variables: base(EXTENSION[2]), items: [EXTENSION[2], ...EXTENSION.filter((_, i) => i !== 2)], features: [springFeature("extension")] }],
  defaultItem: `extension/${EXTENSION[2].config}`,
  params: PARAMS,
};

export const TORSION_SPRING_FAMILY: LibraryFamily = {
  id: "torsion-spring",
  name: "Torsion spring",
  category: "springs",
  summary: "Close-wound torsion springs with straight tangent legs, music wire.",
  source: "Shigley, Mechanical Engineering Design, ch. 10; sizes from common stock ranges.",
  keywords: ["spring", "torsion", "helical", "legs", "rate"],
  frame: "Axis Z on the origin; the body from z = 0, legs tangent at each end.",
  material: "Steel",
  pickers: ["Wire", "Outside Ø", "Coils"],
  variants: [{ key: "torsion", tabName: "Torsion spring", partName: "Torsion spring", variables: base(TORSION[1]), items: [TORSION[1], ...TORSION.filter((_, i) => i !== 1)], features: [springFeature("torsion")] }],
  defaultItem: `torsion/${TORSION[1].config}`,
  params: PARAMS,
};

COMPRESSION_SPRING_FAMILY.custom = {
  label: "Spring for a rate",
  fields: [
    { key: "rate", label: "Rate", unit: "N/mm", default: 2, min: 0.01, max: 500, step: 0.01 },
    { key: "wire_d", label: "Wire", unit: "mm", default: 1.2, min: 0.2, max: 8, step: 0.05 },
    { key: "mean_d", label: "Mean diameter", unit: "mm", default: 10, min: 1.5, max: 100, step: 0.5 },
    { key: "free_length", label: "Free length", unit: "mm", default: 35, min: 3, max: 500, step: 0.5 },
  ],
  make(v) {
    const na = coilsForRate("compression", v.wire_d, v.mean_d, v.rate);
    // Throws with the reason when the coils do not fit the free length.
    const p = springProperties({ type: "compression", wire_d: v.wire_d, mean_d: v.mean_d, active_coils: na, free_length: v.free_length, ends: "closed_ground" });
    const solid = compressionEnds("closed_ground", v.wire_d, na, v.free_length).solid;
    return {
      variant: "compression",
      item: compressionItem(v.wire_d, v.mean_d, v.free_length, na),
      note: `${num(r2(na))} active coils give ${num(v.rate)} N/mm; solid at ${num(r2(solid))} mm.${p.warnings.length ? ` ${p.warnings.join("; ")}.` : ""}`,
    };
  },
};

TORSION_SPRING_FAMILY.custom = {
  label: "Spring for a rate",
  fields: [
    { key: "rate", label: "Rate", unit: "N·mm/°", default: 5, min: 0.01, max: 5000, step: 0.01 },
    { key: "wire_d", label: "Wire", unit: "mm", default: 1, min: 0.2, max: 8, step: 0.05 },
    { key: "mean_d", label: "Mean diameter", unit: "mm", default: 8, min: 1.5, max: 100, step: 0.5 },
    { key: "leg_length", label: "Legs", unit: "mm", default: 20, min: 2, max: 200, step: 1 },
  ],
  make(v) {
    const na = coilsForRate("torsion", v.wire_d, v.mean_d, v.rate);
    springProperties({ type: "torsion", wire_d: v.wire_d, mean_d: v.mean_d, active_coils: na });
    return { variant: "torsion", item: torsionItem(v.wire_d, v.mean_d, na, v.leg_length), note: `${num(r2(na))} coils give ${num(v.rate)} N·mm per degree.` };
  },
};
