/** Every library family, and how to find an item in them. */
import { BALL_BEARING_FAMILY, LINEAR_BEARING_FAMILY } from "./families/bearings";
import { ASME_FLAT82_FAMILY, BHCS_FAMILY, CSK_FAMILY, HEX_SCREW_FAMILY, INSERT_FAMILY, NUT_FAMILY, SHCS_FAMILY, SHIM_FAMILY, SHOULDER_BOLT_FAMILY, WASHER_FAMILY } from "./families/fasteners";
import { HORN_FAMILY, PAN_FAMILY, SPACER_FAMILY, TAPPING_FAMILY } from "./families/hardware";
import { BELT_FAMILY, beltItem, COUPLER_FAMILY, GEAR_FAMILY, gearBore, gearItem, IDLER_FAMILY, PULLEY_FAMILY, SPROCKET_FAMILY } from "./families/motion";
import { NEMA_FAMILY, SERVO_FAMILY } from "./families/motors";
import { DRIVETRAIN_FAMILIES, GEARMOTOR_FAMILY } from "./families/drivetrain";
import { EXTRUSION_FAMILY, extrusionItem, SHAFT_FAMILY, shaftItem } from "./families/structure";
import { CARRIER_FAMILY, CROSS_ROLLER_FAMILY, CYCLOID_DISC_FAMILY, DOWEL_FAMILY, ECCENTRIC_FAMILY, GENEVA_DRIVE_FAMILY, GENEVA_WHEEL_FAMILY, genevaDriveItem, genevaWheelItem, OUTPUT_FLANGE_FAMILY, PIN_HOUSING_FAMILY, RING_GEAR_FAMILY } from "./families/geartrain";
import { COMPRESSION_SPRING_FAMILY, EXTENSION_SPRING_FAMILY, TORSION_SPRING_FAMILY } from "./families/springs"; // R7-E
import { num, type LibraryFamily, type LibraryItem, type LibraryPick, type LibraryVariant } from "./types";

BELT_FAMILY.custom = {
  label: "Belt between two pulleys",
  fields: [
    { key: "teeth1", label: "Pulley 1", unit: "teeth", default: 20, min: 10, max: 120, step: 1, options: [16, 20, 36, 40, 60, 80] },
    { key: "teeth2", label: "Pulley 2", unit: "teeth", default: 20, min: 10, max: 120, step: 1, options: [16, 20, 36, 40, 60, 80] },
    { key: "centre", label: "Centre distance", unit: "mm", default: 100, min: 10, max: 600, step: 0.5 },
  ],
  make(v) {
    const { item, plan } = beltItem(Math.round(v.teeth1), Math.round(v.teeth2), v.centre);
    const moved = plan.centre - plan.wanted;
    return {
      variant: "belt",
      item,
      note: `${num(Math.round(plan.exact * 10) / 10)} mm needed; the nearest stocked belt is ${plan.length} mm, which puts the centres ${num(Math.round(plan.centre * 100) / 100)} mm apart (${moved >= 0 ? "+" : "−"}${num(Math.abs(Math.round(moved * 100) / 100))} mm).`,
    };
  },
};

SHAFT_FAMILY.custom = {
  label: "Any length",
  fields: [
    { key: "d", label: "Diameter", unit: "mm", default: 8, min: 3, max: 25, step: 1, options: [6, 8, 10, 12] },
    { key: "length", label: "Length", unit: "mm", default: 300, min: 5, max: 2000, step: 1 },
  ],
  make: (v) => ({ variant: "shaft", item: shaftItem(v.d, Math.round(v.length * 10) / 10) }),
};

EXTRUSION_FAMILY.custom = {
  label: "Cut to length",
  fields: [
    { key: "cells", label: "Profile", unit: "", default: 1, min: 1, max: 2, step: 1, options: [1, 2] },
    { key: "length", label: "Length", unit: "mm", default: 300, min: 10, max: 3000, step: 1 },
  ],
  make: (v) => ({ variant: v.cells === 2 ? "2040" : "2020", item: extrusionItem(v.cells === 2 ? 2 : 1, Math.round(v.length * 10) / 10) }),
};

GEAR_FAMILY.custom = {
  label: "Any module and tooth count",
  fields: [
    { key: "module", label: "Module", unit: "mm", default: 1, min: 0.3, max: 6, step: 0.05 },
    { key: "teeth", label: "Teeth", unit: "teeth", default: 20, min: 8, max: 200, step: 1 },
    { key: "pressure_angle", label: "Pressure angle", unit: "°", default: 20, min: 14.5, max: 25, step: 0.5, options: [14.5, 20, 25] },
    { key: "width", label: "Face width", unit: "mm", default: 8, min: 1, max: 100, step: 0.5 },
    { key: "bore", label: "Center bore", unit: "mm", default: 5, min: 1, max: 150, step: 0.05 },
  ],
  make(v) {
    const z = Math.round(v.teeth);
    if (z < 8) throw new Error("A spur gear needs at least 8 teeth");
    const bore = typeof v.bore === "number" && v.bore > 0 ? v.bore : gearBore(v.module, z);
    return { variant: "gear", item: gearItem(v.module, z, v.width, bore, v.pressure_angle) };
  },
};

GENEVA_WHEEL_FAMILY.custom = {
  label: "Any slot count and centre distance",
  fields: [
    { key: "slots", label: "Slots", unit: "slots", default: 6, min: 3, max: 24, step: 1, options: [4, 5, 6, 8, 10, 12] },
    { key: "center_distance", label: "Centre distance", unit: "mm", default: 50.8, min: 15, max: 500, step: 0.5 },
    { key: "pin_d", label: "Pin diameter", unit: "mm", default: 6.35, min: 1.5, max: 50, step: 0.25 },
    { key: "thickness", label: "Thickness", unit: "mm", default: 6.35, min: 1, max: 100, step: 0.5 },
    { key: "bore", label: "Center bore", unit: "mm", default: 6.528, min: 2, max: 100, step: 0.25 },
  ],
  make(v) {
    const slots = Math.max(3, Math.round(v.slots));
    return { variant: "wheel", item: genevaWheelItem(slots, v.center_distance, v.pin_d, 0.25, v.thickness, v.bore) };
  },
};

GENEVA_DRIVE_FAMILY.custom = {
  label: "Matched to Geneva wheel",
  fields: [
    { key: "slots", label: "Slots", unit: "slots", default: 6, min: 3, max: 24, step: 1, options: [4, 5, 6, 8, 10, 12] },
    { key: "center_distance", label: "Centre distance", unit: "mm", default: 50.8, min: 15, max: 500, step: 0.5 },
    { key: "pin_d", label: "Pin diameter", unit: "mm", default: 6.35, min: 1.5, max: 50, step: 0.25 },
    { key: "disc_t", label: "Disc thickness", unit: "mm", default: 4.445, min: 1, max: 50, step: 0.5 },
    { key: "crescent_h", label: "Crescent height", unit: "mm", default: 6.985, min: 1, max: 100, step: 0.5 },
    { key: "bore", label: "Center bore", unit: "mm", default: 6.528, min: 2, max: 100, step: 0.25 },
  ],
  make(v) {
    const slots = Math.max(3, Math.round(v.slots));
    return { variant: "drive", item: genevaDriveItem(slots, v.center_distance, v.pin_d, v.disc_t, v.crescent_h, v.bore) };
  },
};

/** In browsing order. */
export const LIBRARY: readonly LibraryFamily[] = [
  NEMA_FAMILY, SERVO_FAMILY, GEARMOTOR_FAMILY, HORN_FAMILY,
  BALL_BEARING_FAMILY, LINEAR_BEARING_FAMILY, CROSS_ROLLER_FAMILY,
  SHCS_FAMILY, BHCS_FAMILY, CSK_FAMILY, HEX_SCREW_FAMILY, ASME_FLAT82_FAMILY, SHOULDER_BOLT_FAMILY, PAN_FAMILY, TAPPING_FAMILY, NUT_FAMILY, WASHER_FAMILY, SHIM_FAMILY, INSERT_FAMILY, SPACER_FAMILY,
  PULLEY_FAMILY, IDLER_FAMILY, BELT_FAMILY, GEAR_FAMILY, COUPLER_FAMILY, SPROCKET_FAMILY,
  GENEVA_WHEEL_FAMILY, GENEVA_DRIVE_FAMILY,
  RING_GEAR_FAMILY, CARRIER_FAMILY, CYCLOID_DISC_FAMILY, PIN_HOUSING_FAMILY, ECCENTRIC_FAMILY, OUTPUT_FLANGE_FAMILY,
  SHAFT_FAMILY, DOWEL_FAMILY, EXTRUSION_FAMILY,
  COMPRESSION_SPRING_FAMILY, EXTENSION_SPRING_FAMILY, TORSION_SPRING_FAMILY, // R7-E
  ...DRIVETRAIN_FAMILIES,
];

export function familyById(id: string): LibraryFamily | undefined {
  const k = id.trim().toLowerCase();
  return LIBRARY.find((f) => f.id === k || f.name.toLowerCase() === k || f.standard?.toLowerCase() === k);
}

export const itemId = (f: LibraryFamily, v: LibraryVariant, i: LibraryItem) => `${f.id}/${v.key}/${i.config}`;

/** The default pick of a family. */
export function defaultPick(f: LibraryFamily): LibraryPick {
  const [vk, ...rest] = f.defaultItem.split("/");
  const variant = f.variants.find((v) => v.key === vk) ?? f.variants[0];
  const item = variant.items.find((i) => i.config === rest.join("/")) ?? variant.items[0];
  return { family: f, variant, item };
}

const norm = (s: string) => s.toLowerCase().replace(/[×x*]/g, "x").replace(/\s+/g, " ").replace(/ ?mm\b/g, "").trim();

/**
 * Finds an item by family and configuration text, forgivingly: "M3x10",
 * "M3×10", "608", "48 mm", "NEMA 17 48mm", "20T 5mm bore". Null with the
 * reason when nothing matches.
 */
export function resolveItem(familyId: string, config?: string | null): { pick?: LibraryPick; error?: string } {
  const family = familyById(familyId);
  if (!family) return { error: `There is no library family ${JSON.stringify(familyId)}. Families: ${LIBRARY.map((f) => f.id).join(", ")}.` };
  if (!config?.trim()) return { pick: defaultPick(family) };
  const want = norm(config);
  const all = family.variants.flatMap((variant) => variant.items.map((item) => ({ family, variant, item })));
  const exact = all.filter((p) => norm(p.item.config) === want || norm(p.item.designation) === want || norm(`${p.variant.key} ${p.item.config}`) === want);
  if (exact.length === 1) return { pick: exact[0] };
  if (exact.length > 1) return { error: `"${config}" matches ${exact.length} ${family.name} configurations: ${exact.map((p) => `${p.variant.tabName} ${p.item.config}`).join(", ")}. Be more specific.` };
  // Every word of the request in the item's words ("nema 17 48" → NEMA 17 / 48 mm).
  const words = want.split(/[ ,/·]+/).filter(Boolean);
  const hay = (p: LibraryPick) => norm(`${p.variant.key} ${p.variant.tabName} ${p.item.config} ${p.item.designation} ${Object.values(p.item.choice).join(" ")}`);
  // Whole words first ("8" is a bore, not the start of "80t"), then any substring.
  const tokens = (p: LibraryPick) => new Set(hay(p).split(/[^a-z0-9.]+/));
  const whole = all.filter((p) => words.every((w) => tokens(p).has(w)));
  const loose = whole.length ? whole : all.filter((p) => words.every((w) => hay(p).includes(w)));
  if (loose.length === 1 || (loose.length > 1 && loose.every((p) => p.item === loose[0].item))) return { pick: loose[0] };
  // Every match is one variant's ("sts3215": with or without horns): its first item is the one it is known by.
  if (loose.length > 1 && loose.every((p) => p.variant === loose[0].variant) && words.every((w) => norm(`${loose[0].variant.key} ${loose[0].variant.tabName}`).includes(w))) {
    return { pick: { family, variant: loose[0].variant, item: loose[0].variant.items[0] } };
  }
  if (loose.length > 1) return { error: `"${config}" matches ${loose.length} ${family.name} configurations: ${loose.slice(0, 8).map((p) => p.item.config).join(", ")}${loose.length > 8 ? ", …" : ""}. Be more specific.` };
  // Show the closest group: the same size or series as the request's first word, when there is one.
  const near = all.filter((p) => hay(p).split(/[ ,/·x]+/).includes(words[0].split("x")[0]));
  const show = near.length ? near : all;
  return { error: `${family.name} has no configuration "${config}". ${near.length ? "Nearest" : "Some it has"}: ${show.slice(0, 16).map((p) => p.item.config).join(", ")}${show.length > 16 ? ", …" : ""}.` };
}

/** A pick from a family's custom fields. */
export function customPick(family: LibraryFamily, values: Record<string, number>): { pick: LibraryPick; note?: string } {
  if (!family.custom) throw new Error(`${family.name} has no custom sizes`);
  const vals = Object.fromEntries(family.custom.fields.map((f) => [f.key, values[f.key] ?? f.default]));
  const { variant: vk, item, note } = family.custom.make(vals);
  const variant = family.variants.find((v) => v.key === vk) ?? family.variants[0];
  return { pick: { family, variant, item: variant.items.find((i) => i.config === item.config) ?? item }, ...(note ? { note } : {}) };
}

/** Families matching a search, best first: name, standard and keywords, then item designations. */
export function searchLibrary(query: string, category?: string | null): LibraryFamily[] {
  const q = query.trim().toLowerCase();
  const pool = LIBRARY.filter((f) => !category || f.category === category);
  if (!q) return [...pool];
  const words = q.split(/\s+/);
  const score = (f: LibraryFamily) => {
    const head = `${f.name} ${f.standard ?? ""} ${f.keywords.join(" ")}`.toLowerCase();
    const body = f.variants.flatMap((v) => v.items.map((i) => `${i.designation} ${i.config}`)).join(" ").toLowerCase().replace(/×/g, "x");
    let s = 0;
    for (const w of words) {
      const ww = w.replace(/×/g, "x");
      if (head.includes(ww)) s += 3;
      else if (body.includes(ww)) s += 1;
      else return 0;
    }
    return s;
  };
  return pool.map((f) => [f, score(f)] as const).filter(([, s]) => s > 0).sort((a, b) => b[1] - a[1]).map(([f]) => f);
}

/** Every item of a family, flattened (for pickers and the list tool). */
export const allPicks = (f: LibraryFamily): LibraryPick[] => f.variants.flatMap((variant) => variant.items.map((item) => ({ family: f, variant, item })));

/** The numeric script values of a pick (mm, counts, degrees), for previews: unit suffixes stripped. */
export function pickValues(p: LibraryPick): Record<string, number> {
  const vars = { ...p.variant.variables, ...p.item.vars };
  const out: Record<string, number> = {};
  for (const sp of p.family.params) {
    const raw = vars[sp.key] ?? sp.default;
    const m = /^\s*(-?[\d.]+(?:e-?\d+)?)\s*(mm|deg)?\s*$/.exec(raw);
    if (!m) throw new Error(`${p.family.name}: ${sp.key} = ${raw} is not a plain value`);
    out[sp.key] = Number(m[1]);
  }
  return out;
}
