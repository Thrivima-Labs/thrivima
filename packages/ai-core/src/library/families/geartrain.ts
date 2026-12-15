/**
 * Gear-train parts: internal (ring) gears, planet carriers, dowel pins, and a
 * cycloidal stage's disc, pin housing, eccentric input shaft, output flange
 * and cross-roller bearing. The planetary and cycloidal wizards
 * (gears/planetaryPlan.ts, gears/cycloidalPlan.ts) size and place them; each
 * is also a family of its own in the browser.
 *
 * Sources:
 * - Ring gears: ISO 53 basic rack and ISO 21771 internal-gear geometry (tip
 *   d − 2m, root d + 2.5m), the same outline code the checks measure.
 * - Dowel pins: ISO 8734 (hardened, m6), common diameters and lengths.
 * - Cycloidal discs: the epitrochoid equidistant (gears/cycloid.ts), after
 *   the standard formulation for N pins and N − 1 lobes.
 * - Cross-roller bearings: THK RB series boundary dimensions d × D × B
 *   (RB3010 to RB10016).
 */
import type { ScriptParam } from "../csg";
import { CYCLOID_JS } from "../gears/cycloid";
import { GENEVA_JS, genevaDimensions } from "../gears/geneva";
import { INVOLUTE_JS } from "../gears/involute";
import { cnt, len, nbr, RING, source } from "../recipe";
import { num, type LibraryFamily, type LibraryItem } from "../types";

const values = (ps: ScriptParam[]) => Object.fromEntries(ps.map((p) => [p.key, p.key]));
const f2 = (n: number) => num(Math.round(n * 100) / 100);

// ------------------------------------------------------------------ ring (internal) gears

const RING_PARAMS: ScriptParam[] = [
  len("module", "Module m", "1 mm"),
  cnt("teeth", "Teeth z", "60"),
  nbr("pressure_angle", "Pressure angle (°)", "20"),
  len("width", "Face width", "8 mm"),
  len("rim_d", "Outside diameter", "71 mm"),
  len("thin", "Space widening (backlash share)", "0 mm"),
];

const RING_BODY = source(RING_PARAMS, `
const pts = involuteOutline({ m: p.module, z: p.teeth, alpha: p.pressure_angle, internal: true, thin: p.thin });
return difference(cylinder({ d: p.rim_d, h: p.width }), translate([0, 0, -1], extrude({ height: p.width + 2 }, polygon(pts))));
`, INVOLUTE_JS);

/** A rim at least 3 modules (and 4 mm) outside the root circle, rounded up to the millimetre. */
export const ringRim = (m: number, z: number) => Math.ceil(m * z + 2.5 * m + 2 * Math.max(3 * m, 4));

export function ringGearItem(m: number, z: number, width: number, rim = ringRim(m, z), pa = 20, thin = 0): LibraryItem {
  const extra = `${pa !== 20 ? ` · ${num(pa)}°` : ""}${thin ? ` · j${f2(thin)}` : ""}`;
  return {
    config: `m${num(m)} · ${z}T · ${num(width)} mm · Ø${num(rim)}${extra}`,
    choice: { Module: `m${num(m)}`, Teeth: `${z}T` },
    vars: { module: `${m} mm`, teeth: String(z), pressure_angle: String(pa), width: `${width} mm`, rim_d: `${rim} mm`, thin: `${thin} mm` },
    designation: `Ring gear m${num(m)} z${z}`,
    description: `Internal (ring) gear, module ${num(m)}, ${z} teeth, ${num(pa)}° pressure angle, pitch Ø${num(m * z)} mm, tip Ø${num(m * z - 2 * m)}, Ø${num(rim)} × ${num(width)} mm`,
  };
}

const ringItems = [[1, 48, 8], [1, 60, 8], [1, 72, 8], [1, 84, 10], [1.5, 60, 12], [1.5, 72, 12], [2, 60, 15]].map(([m, z, w]) => ringGearItem(m, z, w));

export const RING_GEAR_FAMILY: LibraryFamily = {
  id: "ring-gear",
  name: "Ring gear",
  category: "motion",
  standard: "ISO 53 (internal)",
  summary: "Internal involute gears for planetary stages: teeth on the inside, from module, tooth count and rim diameter.",
  source: "ISO 53 basic rack, ISO 21771 internal-gear geometry (tip d − 2m, root d + 2.5m).",
  keywords: ["ring gear", "internal gear", "annulus", "planetary", "epicyclic", "involute", "gear"],
  frame: "Axis Z on the origin, from z = 0 to the face width; a tooth's centre line on +X (the teeth point inwards).",
  material: "Acetal (POM)",
  pickers: ["Module", "Teeth"],
  variants: [{
    key: "ring", tabName: "Ring gear", partName: "Ring gear",
    variables: { ...ringItems[1].vars },
    items: [ringItems[1], ...ringItems.filter((_, i) => i !== 1)],
    features: [{ kind: "script", key: "body", name: "Ring gear", source: RING_BODY, values: values(RING_PARAMS), operation: "new" }],
  }],
  defaultItem: `ring/${ringItems[1].config}`,
  params: RING_PARAMS,
  custom: {
    label: "Any module and tooth count",
    fields: [
      { key: "module", label: "Module", unit: "mm", default: 1, min: 0.3, max: 6, step: 0.05 },
      { key: "teeth", label: "Teeth", unit: "teeth", default: 60, min: 20, max: 300, step: 1 },
      { key: "width", label: "Face width", unit: "mm", default: 8, min: 1, max: 100, step: 0.5 },
    ],
    make: (v) => ({ variant: "ring", item: ringGearItem(v.module, Math.round(v.teeth), v.width) }),
  },
};

/** A spur gear configuration for gear trains: hobbed root, thinned for backlash, every value in its name. */
export function trainGearItem(m: number, z: number, width: number, bore: number, pa = 20, thin = 0): LibraryItem {
  return {
    config: `m${num(m)} · ${z}T · ${num(width)} mm · bore ${num(bore)}${pa !== 20 ? ` · ${num(pa)}°` : ""} · hobbed${thin ? ` · j${f2(thin)}` : ""}`,
    choice: { Module: `m${num(m)}`, Teeth: `${z}T` },
    vars: { module: `${m} mm`, teeth: String(z), pressure_angle: String(pa), width: `${width} mm`, bore: `${bore} mm`, shift: "0", thin: `${thin} mm`, hobbed: "1" },
    designation: `Spur gear m${num(m)} z${z}`,
    description: `Involute spur gear (hobbed root), module ${num(m)}, ${z} teeth, ${num(pa)}° pressure angle, pitch Ø${num(m * z)} mm, ${num(width)} mm wide, ${num(bore)} mm bore`,
  };
}

// ------------------------------------------------------------------ planet carriers

const CARRIER_PARAMS: ScriptParam[] = [
  len("od", "Outside diameter", "60 mm"),
  len("thickness", "Thickness", "4 mm"),
  len("bore", "Centre bore", "10 mm"),
  cnt("pins", "Planet pins", "3"),
  len("pcd", "Pin circle diameter", "36 mm"),
  len("pin_d", "Pin hole diameter", "3 mm"),
];

const CARRIER_BODY = source(CARRIER_PARAMS, `
const holes = range(p.pins).map((i) => { const a = (2 * Math.PI * i) / p.pins; return translate([(p.pcd / 2) * Math.cos(a), (p.pcd / 2) * Math.sin(a), -1], cylinder({ d: p.pin_d, h: p.thickness + 2 })); });
return difference(ring(p.bore / 2, p.od / 2, p.thickness), holes);
`, RING);

export function carrierItem(od: number, t: number, bore: number, pins: number, pcd: number, pinD: number): LibraryItem {
  return {
    config: `Ø${f2(od)} × ${num(t)} · ${pins} pins Ø${num(pinD)} on Ø${f2(pcd)} · bore ${num(bore)}`,
    choice: { Pins: `${pins}`, Size: `Ø${f2(od)} × ${num(t)}` },
    vars: { od: `${od} mm`, thickness: `${t} mm`, bore: `${bore} mm`, pins: String(pins), pcd: `${pcd} mm`, pin_d: `${pinD} mm` },
    designation: `Planet carrier Ø${f2(od)}, ${pins} × Ø${num(pinD)}`,
    description: `Planet carrier plate Ø${f2(od)} × ${num(t)} mm, ${pins} pin holes Ø${num(pinD)} evenly on Ø${f2(pcd)}, centre bore Ø${num(bore)}`,
  };
}

const carrierItems = [carrierItem(60, 4, 10, 3, 36, 3), carrierItem(90, 5, 12, 3, 54, 3), carrierItem(90, 5, 12, 4, 54, 3)];

export const CARRIER_FAMILY: LibraryFamily = {
  id: "planet-carrier",
  name: "Planet carrier",
  category: "motion",
  summary: "Carrier plates for planetary stages: evenly spaced planet-pin holes on a pin circle, a centre bore for the sun's shaft.",
  source: "Sized by the planetary wizard from the stage's centre distance and the planet pins.",
  keywords: ["carrier", "planet carrier", "planetary", "epicyclic", "plate", "spider"],
  frame: "Axis Z on the origin, from z = 0 to the thickness; the first pin hole on +X.",
  material: "Aluminium 6061",
  pickers: ["Pins", "Size"],
  variants: [{
    key: "carrier", tabName: "Planet carrier", partName: "Planet carrier",
    variables: { ...carrierItems[0].vars },
    items: carrierItems,
    features: [{ kind: "script", key: "body", name: "Carrier", source: CARRIER_BODY, values: values(CARRIER_PARAMS), operation: "new" }],
  }],
  defaultItem: `carrier/${carrierItems[0].config}`,
  params: CARRIER_PARAMS,
};

// ------------------------------------------------------------------ dowel pins

const DOWEL_PARAMS: ScriptParam[] = [len("d", "Diameter", "3 mm"), len("length", "Length", "12 mm")];
const DOWEL_BODY = source(DOWEL_PARAMS, `
const c = Math.min(0.3, p.d / 10), r = p.d / 2, L = p.length;
return revolve({}, polygon([[0, 0], [r - c, 0], [r, c], [r, L - c], [r - c, L], [0, L]]));
`);

export function dowelItem(d: number, l: number): LibraryItem {
  return {
    config: `Ø${num(d)} × ${num(l)}`,
    choice: { Diameter: `Ø${num(d)}`, Length: `${num(l)} mm` },
    vars: { d: `${d} mm`, length: `${l} mm` },
    designation: `ISO 8734 ${num(d)}×${num(l)}`,
    description: `Hardened dowel pin Ø${num(d)} m6 × ${num(l)} mm, chamfered ends`,
  };
}

const IMPERIAL_DOWELS: [string, number, number][] = [
  ["Ø1/8\" × 3/8\"", 3.175, 9.525],
  ["Ø3/16\" × 1/2\"", 4.763, 12.7],
  ["Ø1/4\" × 3/8\"", 6.35, 9.525],
  ["Ø1/4\" × 1/2\"", 6.35, 12.7],
  ["Ø1/4\" × 3/4\"", 6.35, 19.05],
  ["Ø3/8\" × 1\"", 9.525, 25.4],
];

const dowelItems = [
  ...[2, 3, 4, 5, 6, 8].flatMap((d) => [8, 10, 12, 16, 20, 24, 30].filter((l) => l >= 2 * d).map((l) => dowelItem(d, l))),
  ...IMPERIAL_DOWELS.map(([cfg, d, l]): LibraryItem => ({
    config: cfg,
    choice: { Diameter: cfg.split(" × ")[0], Length: cfg.split(" × ")[1] },
    vars: { d: `${d} mm`, length: `${l} mm` },
    designation: `ASME B18.8.2 ${cfg}`,
    description: `Hardened stainless dowel pin ${cfg} (${d} × ${l} mm), chamfered ends`,
  })),
];
const dowelBase = dowelItems.findIndex((i) => i.config === "Ø3 × 12");

export const DOWEL_FAMILY: LibraryFamily = {
  id: "dowel-pin",
  name: "Dowel pin",
  category: "structure",
  standard: "ISO 8734",
  summary: "Hardened dowel pins Ø2 to Ø8: planet pins, ring pins and output pins, or any length you type.",
  source: "ISO 8734 (hardened, m6), common stocked diameters and lengths.",
  keywords: ["dowel", "pin", "iso 8734", "planet pin", "ring pin", "axle", "locating pin"],
  frame: "Axis Z on the origin, from z = 0 to the length.",
  material: "Steel",
  pickers: ["Diameter", "Length"],
  variants: [{
    key: "dowel", tabName: "Dowel pin", partName: "Dowel pin",
    variables: { ...dowelItems[dowelBase].vars },
    items: [dowelItems[dowelBase], ...dowelItems.filter((_, i) => i !== dowelBase)],
    features: [{ kind: "script", key: "body", name: "Pin", source: DOWEL_BODY, values: values(DOWEL_PARAMS), operation: "new" }],
  }],
  defaultItem: "dowel/Ø3 × 12",
  params: DOWEL_PARAMS,
  custom: {
    label: "Any length",
    fields: [
      { key: "d", label: "Diameter", unit: "mm", default: 3, min: 1, max: 20, step: 0.5, options: [2, 3, 4, 5, 6, 8] },
      { key: "length", label: "Length", unit: "mm", default: 12, min: 3, max: 200, step: 0.5 },
    ],
    make: (v) => ({ variant: "dowel", item: dowelItem(v.d, v.length) }),
  },
};

// ------------------------------------------------------------------ cycloidal disc

const DISC_PARAMS: ScriptParam[] = [
  cnt("pins", "Ring pins N (lobes N − 1)", "12"),
  len("pin_circle", "Ring-pin circle radius R", "30 mm"),
  len("pin_d", "Ring-pin diameter", "5 mm"),
  len("ecc", "Eccentricity e", "1.2 mm"),
  len("clearance", "Profile modification (play)", "0.05 mm"),
  len("thickness", "Thickness", "6 mm"),
  len("bore", "Bearing bore", "19 mm"),
  cnt("out_n", "Output holes", "6"),
  len("out_pcd", "Output hole circle diameter", "30 mm"),
  len("out_hole", "Output hole diameter", "6.5 mm"),
];

const DISC_BODY = source(DISC_PARAMS, `
const pts = cycloidOutline({ pins: p.pins, R: p.pin_circle, r: p.pin_d / 2, e: p.ecc, clearance: p.clearance });
const cuts = [translate([0, 0, -1], cylinder({ d: p.bore, h: p.thickness + 2 }))];
for (let i = 0; i < p.out_n; i++) { const a = (2 * Math.PI * i) / p.out_n; cuts.push(translate([(p.out_pcd / 2) * Math.cos(a), (p.out_pcd / 2) * Math.sin(a), -1], cylinder({ d: p.out_hole, h: p.thickness + 2 }))); }
return difference(extrude({ height: p.thickness }, polygon(pts)), cuts);
`, CYCLOID_JS);

export interface DiscSize { pins: number; R: number; pinD: number; e: number; clearance: number; t: number; bore: number; outN: number; outPcd: number; outHole: number }

export function discItem(s: DiscSize): LibraryItem {
  return {
    config: `${s.pins - 1} lobes · R${f2(s.R)} · pin Ø${f2(s.pinD)} · e${f2(s.e)} · c${f2(s.clearance)} · ${f2(s.t)} mm · ${s.outN}×Ø${f2(s.outHole)} on Ø${f2(s.outPcd)} · bore ${f2(s.bore)}`,
    choice: { Lobes: `${s.pins - 1}`, Size: `R${f2(s.R)} · e${f2(s.e)}` },
    vars: {
      pins: String(s.pins), pin_circle: `${s.R} mm`, pin_d: `${s.pinD} mm`, ecc: `${s.e} mm`, clearance: `${s.clearance} mm`, thickness: `${s.t} mm`,
      bore: `${s.bore} mm`, out_n: String(s.outN), out_pcd: `${s.outPcd} mm`, out_hole: `${s.outHole} mm`,
    },
    designation: `Cycloidal disc ${s.pins - 1}:1, R${f2(s.R)}`,
    description: `Cycloidal disc, ${s.pins - 1} lobes for ${s.pins} ring pins Ø${f2(s.pinD)} on R${f2(s.R)}, eccentricity ${f2(s.e)} mm, ${f2(s.clearance)} mm profile play, ${f2(s.t)} mm thick, ${s.outN} output holes Ø${f2(s.outHole)}`,
  };
}

export const DEFAULT_DISC: DiscSize = { pins: 12, R: 30, pinD: 5, e: 1.2, clearance: 0.05, t: 6, bore: 19, outN: 6, outPcd: 30, outHole: 6.5 };
const discItems = [discItem(DEFAULT_DISC), discItem({ ...DEFAULT_DISC, pins: 16, R: 40, e: 1.5, outPcd: 40, outHole: 7.1 })];

export const CYCLOID_DISC_FAMILY: LibraryFamily = {
  id: "cycloidal-disc",
  name: "Cycloidal disc",
  category: "motion",
  summary: "The lobed disc of a cycloidal reducer, its profile computed exactly from the ring pins and eccentricity, with output holes and a bearing bore.",
  source: "Equidistant of the epitrochoid for N pins and N − 1 lobes (gears/cycloid.ts).",
  keywords: ["cycloidal", "cycloid", "disc", "reducer", "trochoid", "harmonic", "robot joint"],
  frame: "Axis Z through the disc's centre, from z = 0 to the thickness; a valley between two lobes on +X.",
  material: "Steel",
  pickers: ["Lobes", "Size"],
  variants: [{
    key: "disc", tabName: "Cycloidal disc", partName: "Cycloidal disc",
    variables: { ...discItems[0].vars },
    items: discItems,
    features: [{ kind: "script", key: "body", name: "Disc", source: DISC_BODY, values: values(DISC_PARAMS), operation: "new" }],
  }],
  defaultItem: `disc/${discItems[0].config}`,
  params: DISC_PARAMS,
};

// ------------------------------------------------------------------ ring-pin housing

const HOUSING_PARAMS: ScriptParam[] = [
  cnt("pins", "Ring pins", "12"),
  len("pin_circle", "Ring-pin circle radius", "30 mm"),
  len("pin_d", "Ring-pin diameter", "5 mm"),
  len("od", "Outside diameter", "80 mm"),
  len("height", "Height", "10 mm"),
];

/** The bore runs through the pins' centres, so each pin sits half in the housing and half proud of the bore. */
const HOUSING_BODY = source(HOUSING_PARAMS, `
const holes = range(p.pins).map((i) => { const a = (2 * Math.PI * i) / p.pins; return translate([p.pin_circle * Math.cos(a), p.pin_circle * Math.sin(a), -1], cylinder({ d: p.pin_d, h: p.height + 2 })); });
return difference(ring(p.pin_circle, p.od / 2, p.height), holes);
`, RING);

export function housingItem(pins: number, R: number, pinD: number, od: number, h: number): LibraryItem {
  return {
    config: `${pins} pins Ø${f2(pinD)} on R${f2(R)} · Ø${f2(od)} × ${f2(h)}`,
    choice: { Pins: `${pins}`, Size: `Ø${f2(od)} × ${f2(h)}` },
    vars: { pins: String(pins), pin_circle: `${R} mm`, pin_d: `${pinD} mm`, od: `${od} mm`, height: `${h} mm` },
    designation: `Cycloidal pin housing ${pins}×Ø${f2(pinD)}`,
    description: `Ring-pin housing for a cycloidal stage: ${pins} pin seats Ø${f2(pinD)} on R${f2(R)}, Ø${f2(od)} × ${f2(h)} mm`,
  };
}

const housingItems = [housingItem(12, 30, 5, 80, 10)];

export const PIN_HOUSING_FAMILY: LibraryFamily = {
  id: "cycloidal-housing",
  name: "Cycloidal pin housing",
  category: "motion",
  summary: "The fixed ring of a cycloidal reducer: half-round seats for the ring pins on the bore.",
  source: "Sized by the cycloidal wizard from the ring pins.",
  keywords: ["cycloidal", "housing", "ring pins", "reducer", "pin ring"],
  frame: "Axis Z on the origin, from z = 0 to the height; the first pin seat on +X.",
  material: "Aluminium 6061",
  pickers: ["Pins", "Size"],
  variants: [{
    key: "housing", tabName: "Cycloidal pin housing", partName: "Pin housing",
    variables: { ...housingItems[0].vars },
    items: housingItems,
    features: [{ kind: "script", key: "body", name: "Housing", source: HOUSING_BODY, values: values(HOUSING_PARAMS), operation: "new" }],
  }],
  defaultItem: `housing/${housingItems[0].config}`,
  params: HOUSING_PARAMS,
};

// ------------------------------------------------------------------ eccentric input shaft

const ECC_PARAMS: ScriptParam[] = [
  len("shaft_d", "Shaft diameter", "6 mm"),
  len("length", "Length", "30 mm"),
  len("cam_d", "Eccentric diameter", "10 mm"),
  len("cam_z", "Eccentric from z", "12 mm"),
  len("cam_len", "Eccentric length", "6 mm"),
  len("ecc", "Eccentricity", "1.2 mm"),
];

const ECC_BODY = source(ECC_PARAMS, `
return union(cylinder({ d: p.shaft_d, h: p.length }), translate([p.ecc, 0, p.cam_z], cylinder({ d: p.cam_d, h: p.cam_len })));
`);

export function eccentricItem(shaftD: number, l: number, camD: number, camZ: number, camLen: number, e: number): LibraryItem {
  return {
    config: `Ø${f2(shaftD)} × ${f2(l)} · cam Ø${f2(camD)} × ${f2(camLen)} at ${f2(camZ)} · e${f2(e)}`,
    choice: { Size: `Ø${f2(shaftD)} × ${f2(l)}`, Eccentricity: `${f2(e)} mm` },
    vars: { shaft_d: `${shaftD} mm`, length: `${l} mm`, cam_d: `${camD} mm`, cam_z: `${camZ} mm`, cam_len: `${camLen} mm`, ecc: `${e} mm` },
    designation: `Eccentric shaft Ø${f2(shaftD)}, e${f2(e)}`,
    description: `Cycloidal input shaft Ø${f2(shaftD)} × ${f2(l)} mm with a Ø${f2(camD)} × ${f2(camLen)} eccentric ${f2(e)} mm off the axis`,
  };
}

const eccItems = [eccentricItem(6, 30, 10, 12, 6, 1.2)];

export const ECCENTRIC_FAMILY: LibraryFamily = {
  id: "eccentric-shaft",
  name: "Eccentric shaft",
  category: "motion",
  summary: "A cycloidal reducer's input: a shaft with an eccentric cam for the disc's bearing.",
  source: "Sized by the cycloidal wizard from the eccentricity and the eccentric bearing's bore.",
  keywords: ["eccentric", "cam", "crank", "cycloidal", "input shaft"],
  frame: "Axis Z on the origin, from z = 0 to the length; the eccentric's centre on +X at the eccentricity.",
  material: "Steel",
  pickers: ["Size", "Eccentricity"],
  variants: [{
    key: "eccentric", tabName: "Eccentric shaft", partName: "Eccentric shaft",
    variables: { ...eccItems[0].vars },
    items: eccItems,
    features: [{ kind: "script", key: "body", name: "Shaft", source: ECC_BODY, values: values(ECC_PARAMS), operation: "new" }],
  }],
  defaultItem: `eccentric/${eccItems[0].config}`,
  params: ECC_PARAMS,
};

// ------------------------------------------------------------------ output flange

const FLANGE_PARAMS: ScriptParam[] = [
  len("od", "Outside diameter", "40 mm"),
  len("thickness", "Thickness", "5 mm"),
  len("bore", "Centre bore", "6.5 mm"),
  cnt("pins", "Output pins", "6"),
  len("pcd", "Pin circle diameter", "30 mm"),
  len("pin_d", "Pin hole diameter", "4 mm"),
  len("hub_d", "Output hub diameter", "16 mm"),
  len("hub_l", "Output hub length", "8 mm"),
];

/** Plate from z = 0 to the thickness, the output hub above it; pins press in from below. */
const FLANGE_BODY = source(FLANGE_PARAMS, `
const T = p.thickness;
const holes = range(p.pins).map((i) => { const a = (2 * Math.PI * i) / p.pins; return translate([(p.pcd / 2) * Math.cos(a), (p.pcd / 2) * Math.sin(a), -1], cylinder({ d: p.pin_d, h: T + 2 })); });
const body = p.hub_l > 0 ? union(cylinder({ d: p.od, h: T }), translate([0, 0, T - 0.01], cylinder({ d: p.hub_d, h: p.hub_l + 0.01 }))) : cylinder({ d: p.od, h: T });
return difference(body, translate([0, 0, -1], cylinder({ d: p.bore, h: T + p.hub_l + 2 })), holes);
`);

export function flangeItem(od: number, t: number, bore: number, pins: number, pcd: number, pinD: number, hubD = 16, hubL = 8): LibraryItem {
  return {
    config: `Ø${f2(od)} × ${f2(t)} · ${pins}×Ø${f2(pinD)} on Ø${f2(pcd)} · hub Ø${f2(hubD)} × ${f2(hubL)} · bore ${f2(bore)}`,
    choice: { Pins: `${pins}`, Size: `Ø${f2(od)} × ${f2(t)}` },
    vars: { od: `${od} mm`, thickness: `${t} mm`, bore: `${bore} mm`, pins: String(pins), pcd: `${pcd} mm`, pin_d: `${pinD} mm`, hub_d: `${hubD} mm`, hub_l: `${hubL} mm` },
    designation: `Output flange Ø${f2(od)}, ${pins}×Ø${f2(pinD)}`,
    description: `Cycloidal output flange Ø${f2(od)} × ${f2(t)} mm, ${pins} pin holes Ø${f2(pinD)} on Ø${f2(pcd)}, output hub Ø${f2(hubD)} × ${f2(hubL)}`,
  };
}

const flangeItems = [flangeItem(40, 5, 6.5, 6, 30, 4)];

export const OUTPUT_FLANGE_FAMILY: LibraryFamily = {
  id: "output-flange",
  name: "Output flange",
  category: "motion",
  summary: "A cycloidal reducer's output: a flange carrying the output pins, with an output hub.",
  source: "Sized by the cycloidal wizard from the disc's output holes.",
  keywords: ["output flange", "flange", "cycloidal", "output pins", "hub"],
  frame: "Axis Z on the origin; the plate from z = 0 to the thickness, the hub above; the first pin hole on +X.",
  material: "Aluminium 6061",
  pickers: ["Pins", "Size"],
  variants: [{
    key: "flange", tabName: "Output flange", partName: "Output flange",
    variables: { ...flangeItems[0].vars },
    items: flangeItems,
    features: [{ kind: "script", key: "body", name: "Flange", source: FLANGE_BODY, values: values(FLANGE_PARAMS), operation: "new" }],
  }],
  defaultItem: `flange/${flangeItems[0].config}`,
  params: FLANGE_PARAMS,
};

// ------------------------------------------------------------------ cross-roller bearings

const CRB_PARAMS: ScriptParam[] = [len("bore", "Bore d", "40 mm"), len("od", "Outside diameter D", "65 mm"), len("width", "Width B", "10 mm")];

/** Inner and outer rings as one solid (the rollers are inside); a shallow groove on each face marks the split. */
const CRB_BODY = source(CRB_PARAMS, `
const d = p.bore, D = p.od, B = p.width, mid = (d + D) / 4, g = Math.min(0.6, (D - d) / 20);
return difference(ring(d / 2, D / 2, B), translate([0, 0, -1], ring(mid - g, mid + g, 1.5)), translate([0, 0, B - 0.5], ring(mid - g, mid + g, 1.5)));
`, RING);

/** THK RB series: [designation, d, D, B]. */
export const CROSS_ROLLER: [string, number, number, number][] = [
  ["RB3010", 30, 55, 10], ["RB4010", 40, 65, 10], ["RB5013", 50, 80, 13], ["RB6013", 60, 90, 13], ["RB7013", 70, 100, 13], ["RB8016", 80, 120, 16], ["RB9016", 90, 130, 16], ["RB10016", 100, 140, 16],
];

export const crossRollerItem = ([n, d, D, B]: [string, number, number, number]): LibraryItem => ({
  config: n,
  choice: { Size: `${n} (${d}×${D}×${B})` },
  vars: { bore: `${d} mm`, od: `${D} mm`, width: `${B} mm` },
  designation: n,
  description: `Cross-roller bearing ${d}×${D}×${B} mm (THK RB series)`,
});

const crbItems = CROSS_ROLLER.map(crossRollerItem);

export const CROSS_ROLLER_FAMILY: LibraryFamily = {
  id: "cross-roller-bearing",
  name: "Cross-roller bearing",
  category: "bearings",
  standard: "THK RB",
  summary: "Cross-roller bearings RB3010 to RB10016: the output bearing of robot-joint reducers, taking radial, axial and tilting loads.",
  source: "THK cross-roller ring catalogue, RB series boundary dimensions.",
  keywords: ["cross roller", "crossed roller", "rb", "thk", "robot joint", "output bearing", "slewing"],
  frame: "Axis Z on the origin, from z = 0 to the width.",
  material: "Steel",
  pickers: ["Size"],
  variants: [{
    key: "rb", tabName: "Cross-roller bearing", partName: "Cross-roller bearing",
    variables: { ...crbItems[1].vars },
    items: [crbItems[1], ...crbItems.filter((_, i) => i !== 1)],
    features: [{ kind: "script", key: "body", name: "Bearing", source: CRB_BODY, values: values(CRB_PARAMS), operation: "new" }],
  }],
  defaultItem: "rb/RB4010",
  params: CRB_PARAMS,
};

// ------------------------------------------------------------------ Geneva wheels & drive cranks

const GENEVA_WHEEL_PARAMS: ScriptParam[] = [
  cnt("slots", "Slots N", "6"),
  len("center_distance", "Centre distance C", "50.8 mm"),
  len("pin_d", "Drive pin diameter", "6.35 mm"),
  len("clearance", "Slot & locking clearance", "0.33 mm"),
  len("thickness", "Wheel thickness", "6.35 mm"),
  len("bore", "Center bore diameter", "6.528 mm"),
];

const GENEVA_WHEEL_BODY = source(
  GENEVA_WHEEL_PARAMS,
  `const g = genevaCalc(p.slots, p.center_distance, p.pin_d, p.clearance);
const cuts = [translate([0, 0, -1], cylinder({ d: p.bore, h: p.thickness + 2 }))];
for (let i = 0; i < g.N; i++) {
  const a = (2 * Math.PI * i) / g.N;
  cuts.push(translate([0, 0, -1], extrude({ height: p.thickness + 2 }, genevaSlotPoly(a, g.Rroot, g.Rout + p.pin_d + 2, g.rSlot))));
  const sa = a + Math.PI / g.N;
  cuts.push(translate([p.center_distance * Math.cos(sa), p.center_distance * Math.sin(sa), -1], cylinder({ r: g.Rscal, h: p.thickness + 2 })));
}
return difference(cylinder({ r: g.Rout, h: p.thickness }), cuts);`,
  GENEVA_JS,
);

export function genevaWheelItem(slots: number, C: number, pinD: number, clearance: number, thickness: number, bore: number): LibraryItem {
  const d = genevaDimensions({ slots, centerDistance: C, pinDiameter: pinD, clearance, thickness, bore });
  return {
    config: `${d.slots} slots · C${f2(C)} · pin Ø${f2(pinD)} · ${f2(thickness)} mm`,
    choice: { Slots: `${d.slots} slots`, Size: `C${f2(C)} × ${f2(thickness)} mm` },
    vars: {
      slots: String(d.slots),
      center_distance: `${C} mm`,
      pin_d: `${pinD} mm`,
      clearance: `${clearance} mm`,
      thickness: `${thickness} mm`,
      bore: `${bore} mm`,
    },
    designation: `Geneva wheel ${d.slots}-slot C${f2(C)}`,
    description: `${d.slots}-slot external Geneva wheel, OD Ø${f2(d.wheelOuterRadius * 2)} mm, centre distance ${f2(C)} mm, pin Ø${f2(pinD)} mm, thickness ${f2(thickness)} mm`,
  };
}

const genevaWheelItems = [
  genevaWheelItem(6, 50.8, 6.35, 0.33, 6.35, 6.528),
  genevaWheelItem(4, 50, 6, 0.25, 6, 6),
  genevaWheelItem(6, 60, 6, 0.25, 6, 6),
  genevaWheelItem(8, 70, 6, 0.25, 6, 8),
];

export const GENEVA_WHEEL_FAMILY: LibraryFamily = {
  id: "geneva-wheel",
  name: "Geneva wheel",
  category: "motion",
  summary: "Parametric N-slot external Geneva indexing wheel with radial pin slots and concave locking scallops.",
  source: "External Geneva geometry: R_pin = C·sin(π/N), R_out = C·cos(π/N), locking scallops matched to drive crescent.",
  keywords: ["geneva", "geneva wheel", "indexing", "intermittent", "maltese cross", "ime 146"],
  frame: "Axis Z through the wheel centre from z = 0 to thickness; slot 0 points along +X and scallops sit at ±180°/N.",
  material: "Polycarbonate",
  pickers: ["Slots", "Size"],
  variants: [{
    key: "wheel",
    tabName: "Geneva wheel",
    partName: "Geneva wheel",
    variables: { ...genevaWheelItems[0].vars },
    items: genevaWheelItems,
    features: [{ kind: "script", key: "body", name: "Geneva Wheel", source: GENEVA_WHEEL_BODY, values: values(GENEVA_WHEEL_PARAMS), operation: "new" }],
  }],
  defaultItem: `wheel/${genevaWheelItems[0].config}`,
  params: GENEVA_WHEEL_PARAMS,
};

const GENEVA_DRIVE_PARAMS: ScriptParam[] = [
  cnt("slots", "Slots N", "6"),
  len("center_distance", "Centre distance C", "50.8 mm"),
  len("pin_d", "Drive pin diameter", "6.35 mm"),
  len("disc_t", "Flange disc thickness", "4.445 mm"),
  len("crescent_h", "Locking crescent height", "6.985 mm"),
  len("bore", "Center bore diameter", "6.528 mm"),
];

const GENEVA_DRIVE_BODY = source(
  GENEVA_DRIVE_PARAMS,
  `const g = genevaCalc(p.slots, p.center_distance, p.pin_d, 0.25);
const discR = g.Rpin + p.pin_d * 1.45;
const cutR = Math.max(g.Rlock * 1.5, g.Rpin * 1.05);
const cutY = g.Rpin * 1.2;
const crescent = difference(
  cylinder({ r: g.Rlock, h: p.crescent_h }),
  translate([0, cutY, -1], cylinder({ r: cutR, h: p.crescent_h + 2 })),
);
const disc = translate([0, 0, p.crescent_h], cylinder({ r: discR, h: p.disc_t }));
const holes = union(
  translate([0, 0, -1], cylinder({ d: p.bore, h: p.crescent_h + p.disc_t + 2 })),
  translate([0, g.Rpin, -1], cylinder({ d: p.pin_d, h: p.crescent_h + p.disc_t + 2 })),
);
return difference(union(crescent, disc), holes);`,
  GENEVA_JS,
);

export function genevaDriveItem(slots: number, C: number, pinD: number, discT: number, crescentH: number, bore: number): LibraryItem {
  const d = genevaDimensions({ slots, centerDistance: C, pinDiameter: pinD, clearance: 0.25, thickness: crescentH, bore });
  return {
    config: `${d.slots} slots · C${f2(C)} · pin Ø${f2(pinD)}`,
    choice: { Slots: `${d.slots} slots`, Size: `C${f2(C)}` },
    vars: {
      slots: String(d.slots),
      center_distance: `${C} mm`,
      pin_d: `${pinD} mm`,
      disc_t: `${discT} mm`,
      crescent_h: `${crescentH} mm`,
      bore: `${bore} mm`,
    },
    designation: `Geneva drive wheel ${d.slots}-slot C${f2(C)}`,
    description: `Matching drive crank for ${d.slots}-slot Geneva wheel: crank radius ${f2(d.crankRadius)} mm, locking crescent R${f2(d.lockRadius)} mm`,
  };
}

const genevaDriveItems = [
  genevaDriveItem(6, 50.8, 6.35, 4.445, 6.985, 6.528),
  genevaDriveItem(4, 50, 6, 4.5, 6.5, 6),
  genevaDriveItem(6, 60, 6, 4.5, 6.5, 6),
  genevaDriveItem(8, 70, 6, 4.5, 6.5, 8),
];

export const GENEVA_DRIVE_FAMILY: LibraryFamily = {
  id: "geneva-drive",
  name: "Geneva drive wheel",
  category: "motion",
  summary: "Parametric Geneva drive crank disc with locking crescent and drive pin bore matched to Geneva wheel.",
  source: "External Geneva crank geometry: R_pin = C·sin(π/N), locking crescent cleared for indexing teeth.",
  keywords: ["geneva", "drive wheel", "crank", "crescent", "indexing", "ime 146"],
  frame: "Axis Z through crank centre; crescent bottom at z = 0, flange disc above z = crescent_h, drive pin hole at (0, R_pin).",
  material: "Aluminium 6061",
  pickers: ["Slots", "Size"],
  variants: [{
    key: "drive",
    tabName: "Geneva drive wheel",
    partName: "Geneva drive wheel",
    variables: { ...genevaDriveItems[0].vars },
    items: genevaDriveItems,
    features: [{ kind: "script", key: "body", name: "Drive Wheel", source: GENEVA_DRIVE_BODY, values: values(GENEVA_DRIVE_PARAMS), operation: "new" }],
  }],
  defaultItem: `drive/${genevaDriveItems[0].config}`,
  params: GENEVA_DRIVE_PARAMS,
};

export const GEAR_TRAIN_FAMILIES = [RING_GEAR_FAMILY, CARRIER_FAMILY, DOWEL_FAMILY, CYCLOID_DISC_FAMILY, PIN_HOUSING_FAMILY, ECCENTRIC_FAMILY, OUTPUT_FLANGE_FAMILY, CROSS_ROLLER_FAMILY, GENEVA_WHEEL_FAMILY, GENEVA_DRIVE_FAMILY];
