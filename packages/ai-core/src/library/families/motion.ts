/**
 * Motion: GT2 pulleys and idlers, closed GT2 belts, involute spur gears and
 * shaft couplers.
 *
 * Sources:
 * - GT2 (2GT, 2 mm pitch): Gates PowerGrip GT2 design manual; pitch
 *   diameter = teeth × 2 / π, outside diameter = pitch diameter − 0.508 mm,
 *   belt back 0.63 mm (1.38 mm overall with 0.75 mm teeth). Hubs, flanges
 *   and bores: the common 3D-printer pulley range (20T: Ø16 hub × 7, 7 mm
 *   tooth width, Ø16 flanges).
 * - Closed belt lengths: the stocked GT2 closed-loop range (even lengths,
 *   100 mm to 1220 mm).
 * - Spur gears: ISO 53 basic rack (20° pressure angle, addendum m, dedendum
 *   1.25 m); ISO 21771 involute geometry (gears/involute.ts). Undercut is
 *   modelled only when `hobbed` is set (gear-train parts set it).
 * - Couplers: the common aluminium flexible coupler range (Ø19/Ø20 × 25 mm).
 */
import type { ScriptParam } from "../csg";
import { cnt, GT2_OUTLINE, len, nbr, source } from "../recipe";
import { num, type LibraryFamily, type LibraryItem } from "../types";
import { INVOLUTE_JS } from "../gears/involute";

// ------------------------------------------------------------------ GT2 pulleys and idlers

const PULLEY_PARAMS: ScriptParam[] = [
  cnt("teeth", "Teeth", "20"),
  nbr("smooth", "Smooth (no teeth)", "0"),
  len("bore", "Bore", "5 mm"),
  len("tooth_w", "Tooth width", "7 mm"),
  len("flange_t", "Flange thickness", "1 mm"),
  len("flange_d", "Flange diameter", "16 mm"),
  len("hub_d", "Hub diameter", "16 mm"),
  len("hub_l", "Hub length", "7 mm", "0: no hub (idlers)"),
];

/** Hub at the bottom (z = 0 to hub_l), then a flange, the teeth and a flange. */
const PULLEY_BODY = source(PULLEY_PARAMS, `
const z1 = p.hub_l, z2 = z1 + p.flange_t, z3 = z2 + p.tooth_w, z4 = z3 + p.flange_t;
const od = (p.teeth * 2) / Math.PI - 0.508;
const teeth = p.smooth ? cylinder({ d: od, h: p.tooth_w }) : extrude({ height: p.tooth_w }, polygon(gt2Outline(p.teeth)));
const parts = [translate([0, 0, z1], cylinder({ d: p.flange_d, h: p.flange_t })), translate([0, 0, z2], teeth), translate([0, 0, z3], cylinder({ d: p.flange_d, h: p.flange_t }))];
if (p.hub_l > 0) parts.push(cylinder({ d: p.hub_d, h: p.hub_l + 0.01 }));
const cuts = [translate([0, 0, -1], cylinder({ d: p.bore, h: z4 + 2 }))];
// An M3 set screw (tap drill) across the hub, along +X.
if (p.hub_l > 0) cuts.push(translate([0, 0, p.hub_l / 2], rotate([0, 90, 0], cylinder({ d: 2.5, h: p.hub_d }))));
return difference(union(parts), cuts);
`, GT2_OUTLINE);

const pitchD = (t: number) => (t * 2) / Math.PI;
const odOf = (t: number) => pitchD(t) - 0.508;

/** [teeth, bores, hub Ø]. */
const PULLEYS: [number, number[], number][] = [[16, [5], 12], [20, [5, 8], 16], [36, [5, 8], 18], [40, [5, 8], 20], [60, [5, 8], 25], [80, [5, 8], 25]];

const pulleyItems: LibraryItem[] = PULLEYS.flatMap(([t, bores, hub]) =>
  bores.map((b) => ({
    config: `${t}T · ${b} mm bore`,
    choice: { Teeth: `${t}T`, Bore: `${b} mm` },
    vars: { teeth: String(t), bore: `${b} mm`, flange_d: `${num(Math.max(Math.round((odOf(t) + 3.8) * 10) / 10, hub))} mm`, hub_d: `${hub} mm` },
    designation: `GT2 pulley ${t}T, ${b} mm bore`,
    description: `GT2 timing pulley, ${t} teeth (pitch Ø${num(pitchD(t))} mm), for 6 mm belt, ${b} mm bore, M3 set screw`,
  })),
);

export const PULLEY_FAMILY: LibraryFamily = {
  id: "gt2-pulley",
  name: "GT2 pulley",
  category: "motion",
  standard: "GT2 (2 mm pitch)",
  summary: "GT2 timing pulleys for 6 mm belts: 16, 20, 36, 40, 60 and 80 teeth, 5 or 8 mm bore, with hub and set screw.",
  source: "Gates PowerGrip GT2 design manual (pitch and outside diameters); hub, flange and bore sizes from the common 3D-printer pulley range.",
  keywords: ["pulley", "gt2", "timing", "belt", "20t", "60t", "2gt", "3d printer"],
  frame: "Axis Z on the origin; hub from z = 0 to 7, then a 1 mm flange, the 7 mm toothed section and a 1 mm flange. The set screw points along +X.",
  material: "Aluminium 6061",
  pickers: ["Teeth", "Bore"],
  variants: [{
    key: "pulley", tabName: "GT2 pulley", partName: "GT2 pulley",
    variables: { smooth: "0", tooth_w: "7 mm", flange_t: "1 mm", hub_l: "7 mm", ...pulleyItems[1].vars },
    items: [pulleyItems[1], ...pulleyItems.filter((_, i) => i !== 1)],
    features: [{ kind: "script", key: "body", name: "Pulley", source: PULLEY_BODY, values: Object.fromEntries(PULLEY_PARAMS.map((p) => [p.key, p.key])), operation: "new" }],
  }],
  defaultItem: "pulley/20T · 5 mm bore",
  params: PULLEY_PARAMS,
};

const idlerItems: LibraryItem[] = [
  ...[3, 5].map((b): LibraryItem => ({
    config: `20T toothed · ${b} mm bore`, choice: { Type: "Toothed 20T", Bore: `${b} mm` },
    vars: { teeth: "20", smooth: "0", bore: `${b} mm`, flange_d: "18 mm" },
    designation: `GT2 idler 20T, ${b} mm bore`, description: `GT2 toothed idler, 20 teeth, bearings inside, ${b} mm bore`,
  })),
  ...[3, 5].map((b): LibraryItem => ({
    config: `Smooth Ø12 · ${b} mm bore`, choice: { Type: "Smooth Ø12", Bore: `${b} mm` },
    vars: { teeth: "20", smooth: "1", bore: `${b} mm`, flange_d: "18 mm" },
    designation: `GT2 smooth idler Ø12, ${b} mm bore`, description: `Smooth idler for the back of a GT2 belt, bearings inside, ${b} mm bore`,
  })),
];

export const IDLER_FAMILY: LibraryFamily = {
  id: "gt2-idler",
  name: "GT2 idler",
  category: "motion",
  standard: "GT2 (2 mm pitch)",
  summary: "Toothed and smooth GT2 idlers with 3 or 5 mm bores, for belt tensioners and returns.",
  source: "Gates PowerGrip GT2 design manual; the common 20T idler range (Ø18 flanges, 3 and 5 mm bores).",
  keywords: ["idler", "gt2", "tensioner", "belt", "pulley", "bearing"],
  frame: "Axis Z on the origin; a 1 mm flange at z = 0, the 7 mm running section and a flange on top (9 mm overall).",
  material: "Aluminium 6061",
  pickers: ["Type", "Bore"],
  variants: [{
    key: "idler", tabName: "GT2 idler", partName: "GT2 idler",
    variables: { tooth_w: "7 mm", flange_t: "1 mm", hub_d: "12 mm", hub_l: "0 mm", ...idlerItems[0].vars },
    items: idlerItems,
    features: [{ kind: "script", key: "body", name: "Idler", source: PULLEY_BODY, values: Object.fromEntries(PULLEY_PARAMS.map((p) => [p.key, p.key])), operation: "new" }],
  }],
  defaultItem: "idler/20T toothed · 5 mm bore",
  params: PULLEY_PARAMS,
};

// ------------------------------------------------------------------ GT2 closed belts

/** Stocked GT2 closed-loop lengths in mm (always an even number: 2 mm per tooth). */
export const GT2_BELT_LENGTHS = [
  100, 110, 112, 120, 122, 140, 158, 160, 180, 188, 200, 202, 210, 220, 232, 240, 250, 252, 258, 260, 268, 280, 288, 300, 302, 310, 320, 330, 348, 350,
  360, 364, 370, 376, 380, 384, 392, 400, 410, 420, 430, 440, 456, 460, 474, 480, 488, 494, 500, 510, 520, 534, 540, 560, 580, 600, 610, 620, 640, 660,
  680, 700, 710, 720, 750, 760, 768, 780, 800, 810, 840, 852, 900, 940, 1000, 1220,
];

/** Pitch length of an open belt round two pulleys (pitch radii r1, r2) with centres `c` apart. */
export function beltLength(r1: number, r2: number, c: number): number {
  const a = Math.asin((r2 - r1) / c);
  return 2 * c * Math.cos(a) + Math.PI * (r1 + r2) + 2 * a * (r2 - r1);
}

/** The centre distance that gives pitch length `l` (bisection: the length grows with the distance). */
export function centreFor(r1: number, r2: number, l: number): number {
  let lo = Math.abs(r2 - r1) + 1e-6, hi = l;
  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2;
    if (beltLength(r1, r2, mid) < l) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export interface BeltPlan {
  teeth1: number;
  teeth2: number;
  /** The distance asked for. */
  wanted: number;
  /** Its exact pitch length. */
  exact: number;
  /** The stocked length chosen: the nearest one. */
  length: number;
  /** The centre distance that length needs. */
  centre: number;
}

/** Snaps a belt round two GT2 pulleys to the nearest stocked closed length and gives the centre distance that fits it. */
export function planBelt(teeth1: number, teeth2: number, centre: number): BeltPlan {
  const r1 = pitchD(teeth1) / 2, r2 = pitchD(teeth2) / 2;
  if (!(centre > Math.abs(r2 - r1) + (odOf(Math.max(teeth1, teeth2)) + odOf(Math.min(teeth1, teeth2))) / 4)) {
    throw new Error(`The pulleys overlap at ${num(centre)} mm: the centres must be more than ${num((odOf(teeth1) + odOf(teeth2)) / 2 + 2)} mm apart`);
  }
  const exact = beltLength(r1, r2, centre);
  const fits = GT2_BELT_LENGTHS.filter((l) => l > Math.PI * (r1 + r2) + 2 * Math.abs(r2 - r1));
  const length = fits.reduce((best, l) => (Math.abs(l - exact) < Math.abs(best - exact) ? l : best), fits[0]);
  return { teeth1, teeth2, wanted: centre, exact, length, centre: centreFor(r1, r2, length) };
}

const BELT_PARAMS: ScriptParam[] = [
  cnt("teeth1", "Pulley 1 teeth", "20"),
  cnt("teeth2", "Pulley 2 teeth", "20"),
  len("centre", "Centre distance", "60 mm"),
  len("width", "Belt width", "6 mm"),
  len("back", "Back thickness", "0.63 mm"),
  nbr("toothed", "Teeth on the inside (0: a smooth band)", "0"),
];

/** The belt's back as a band whose inside runs on both pulleys' outside diameters; the teeth are left out. */
const BELT_BODY = source(BELT_PARAMS, `
const r1 = p.teeth1 / Math.PI - 0.254, r2 = p.teeth2 / Math.PI - 0.254, C = p.centre;
function stadium(a, b, h) {
  const t = Math.acos((a - b) / C);
  const n1 = [Math.cos(t), Math.sin(t)], n2 = [Math.cos(t), -Math.sin(t)];
  const quad = polygon([[a * n2[0], a * n2[1]], [C + b * n2[0], b * n2[1]], [C + b * n1[0], b * n1[1]], [a * n1[0], a * n1[1]]]);
  return union(cylinder({ r: a, h: h }), translate([C, 0, 0], cylinder({ r: b, h: h })), extrude({ height: h }, quad));
}
if (!p.toothed) return difference(stadium(r1 + p.back, r2 + p.back, p.width), translate([0, 0, -1], stadium(r1, r2, p.width + 2)));
// Toothed: the inside follows the pulleys' outside diameters with a 0.75 mm tooth every pitch (a trapezoid: GT2's
// rounded tooth simplified), the pitch spread evenly round the loop so the teeth close up.
function loop(a, b) {
  const t = Math.acos((a - b) / C), ct = Math.cos(t), st = Math.sin(t);
  const l1 = a * (2 * Math.PI - 2 * t), l2 = Math.hypot(C + (b - a) * ct, (a - b) * st), l3 = b * 2 * t;
  const total = l1 + l2 + l3 + l2;
  const at = (s) => {
    s = ((s % total) + total) % total;
    if (s < l1) { const q = t + s / a; return [a * Math.cos(q), a * Math.sin(q), -Math.cos(q), -Math.sin(q)]; }
    s -= l1;
    if (s < l2) { const k = s / l2; return [a * ct + (C + b * ct - a * ct) * k, -a * st + (a * st - b * st) * k, -ct, st]; }
    s -= l2;
    if (s < l3) { const q = -t + s / b; return [C + b * Math.cos(q), b * Math.sin(q), -Math.cos(q), -Math.sin(q)]; }
    s -= l3;
    const k = s / l2;
    return [C + b * ct + (a * ct - C - b * ct) * k, b * st + (a * st - b * st) * k, -ct, -st];
  };
  return { total, at };
}
const inner = loop(r1, r2);
const n = Math.max(3, Math.round(inner.total / 2));
const pitch = inner.total / n;
const prof = [[0, 0], [0.2, 0], [0.35, 1], [0.65, 1], [0.8, 0]];
const pts = [];
for (let i = 0; i < n; i++) {
  for (const [u, d] of prof) {
    const [x, y, nx, ny] = inner.at((i + u) * pitch);
    pts.push([x + nx * 0.75 * d, y + ny * 0.75 * d]);
  }
}
return difference(stadium(r1 + p.back, r2 + p.back, p.width), translate([0, 0, -1], extrude({ height: p.width + 2 }, polygon(pts))));
`);

/** A belt configuration for two pulleys and a wanted centre distance (snapped). */
export function beltItem(teeth1: number, teeth2: number, centre: number): { item: LibraryItem; plan: BeltPlan } {
  const plan = planBelt(teeth1, teeth2, centre);
  const [a, b] = teeth1 <= teeth2 ? [teeth1, teeth2] : [teeth2, teeth1];
  const c = Math.round(plan.centre * 100) / 100;
  return {
    plan,
    item: {
      config: `${plan.length} mm · ${a}T/${b}T`,
      choice: { Length: `${plan.length} mm`, Pulleys: `${a}T and ${b}T` },
      vars: { teeth1: String(teeth1), teeth2: String(teeth2), centre: `${c} mm` },
      designation: `GT2 closed belt ${plan.length} mm, 6 mm wide`,
      description: `GT2 closed loop, ${plan.length / 2} teeth, on ${teeth1}T and ${teeth2}T pulleys ${num(c)} mm apart`,
    },
  };
}

/**
 * A belt that runs exactly round two pulleys `centre` mm apart (no snapping: the pulleys are where they are), with
 * teeth or as a smooth band. Its length is the pitch length rounded to whole teeth (2 mm); `stocked` is the nearest
 * stocked closed length and the centre distance that one needs.
 */
export function exactBeltItem(teeth1: number, teeth2: number, centre: number, toothed: boolean): { item: LibraryItem; exact: number; length: number; stocked: BeltPlan } {
  const r1 = pitchD(teeth1) / 2, r2 = pitchD(teeth2) / 2;
  const stocked = planBelt(teeth1, teeth2, centre);
  const exact = beltLength(r1, r2, centre);
  const length = 2 * Math.round(exact / 2);
  const [a, b] = teeth1 <= teeth2 ? [teeth1, teeth2] : [teeth2, teeth1];
  const c = Math.round(centre * 100) / 100;
  return {
    exact, length, stocked,
    item: {
      config: `${num(c)} mm centres · ${a}T/${b}T${toothed ? " · toothed" : ""}`,
      choice: { Length: `${length} mm`, Pulleys: `${a}T and ${b}T` },
      vars: { teeth1: String(teeth1), teeth2: String(teeth2), centre: `${c} mm`, toothed: toothed ? "1" : "0" },
      designation: `GT2 closed belt ${length} mm, 6 mm wide`,
      description: `GT2 closed loop, ${length / 2} teeth, on ${teeth1}T and ${teeth2}T pulleys ${num(c)} mm apart${toothed ? ", with its teeth" : ""}`,
    },
  };
}

const beltSamples = [[20, 20, 60], [20, 20, 90], [20, 20, 150], [20, 60, 80], [20, 60, 120], [20, 80, 120], [16, 36, 70]].map(([a, b, c]) => beltItem(a, b, c).item);

export const BELT_FAMILY: LibraryFamily = {
  id: "gt2-belt",
  name: "GT2 closed belt",
  category: "motion",
  standard: "GT2 (2 mm pitch)",
  summary: "A closed GT2 belt round two pulleys: give the teeth and the centre distance, and the length is computed and snapped to a stocked length.",
  source: "Gates PowerGrip GT2 design manual (open-belt pitch length); stocked closed-loop lengths.",
  keywords: ["belt", "gt2", "timing belt", "closed loop", "loop", "6mm", "2gt"],
  frame: "Pulley 1's axis on the origin and pulley 2's at (centre, 0) along +X; the belt from z = 0 to its width. Align z = 0 with 0.5 mm above a pulley's lower flange.",
  pickers: ["Pulleys", "Length"],
  variants: [{
    key: "belt", tabName: "GT2 closed belt", partName: "GT2 closed belt",
    variables: { width: "6 mm", back: "0.63 mm", toothed: "0", ...beltSamples[0].vars },
    items: beltSamples,
    features: [{ kind: "script", key: "body", name: "Belt", source: BELT_BODY, values: Object.fromEntries(BELT_PARAMS.map((p) => [p.key, p.key])), operation: "new" }],
  }],
  defaultItem: `belt/${beltSamples[0].config}`,
  params: BELT_PARAMS,
};

// ------------------------------------------------------------------ spur gears

const GEAR_PARAMS: ScriptParam[] = [
  len("module", "Module m", "1 mm"),
  cnt("teeth", "Teeth z", "20"),
  nbr("pressure_angle", "Pressure angle (°)", "20"),
  len("width", "Face width", "8 mm"),
  len("bore", "Bore", "5 mm"),
  nbr("shift", "Profile shift x", "0"),
  len("thin", "Tooth thinning (backlash share)", "0 mm"),
  nbr("hobbed", "Root as hobbed (1: undercut like a real small gear)", "0"),
];

/** The shared involute outline (gears/involute.ts): with no shift, thinning or hobbing it is the original outline. */
const GEAR_BODY = source(GEAR_PARAMS, `
const pts = involuteOutline({ m: p.module, z: p.teeth, alpha: p.pressure_angle, x: p.shift, thin: p.thin, generated: !!p.hobbed });
return difference(extrude({ height: p.width }, polygon(pts)), translate([0, 0, -1], cylinder({ d: p.bore, h: p.width + 2 })));
`, INVOLUTE_JS);

const GEARS: [number, number[], number][] = [
  [0.5, [20, 30, 40, 60, 80], 4],
  [1, [12, 15, 16, 18, 20, 24, 25, 30, 32, 36, 40, 48, 50, 60], 8],
  [1.5, [12, 15, 16, 18, 20, 24, 30, 36, 40], 12],
  [2, [12, 15, 16, 18, 20, 24, 30], 15],
];
const BORES = [2, 3, 4, 5, 6, 8, 10, 12];

/** The largest standard bore that leaves at least 2 modules of material under the teeth. */
export function gearBore(m: number, z: number): number {
  const rf = (m * z) / 2 - 1.25 * m;
  return BORES.filter((b) => b / 2 <= rf - 2 * m).pop() ?? BORES[0];
}

export function gearItem(m: number, z: number, width: number, bore = gearBore(m, z), pa = 20): LibraryItem {
  return {
    config: `m${num(m)} · ${z}T${pa !== 20 ? ` · ${num(pa)}°` : ""}`,
    choice: { Module: `m${num(m)}`, Teeth: `${z}T` },
    vars: { module: `${m} mm`, teeth: String(z), pressure_angle: String(pa), width: `${width} mm`, bore: `${bore} mm` },
    designation: `Spur gear m${num(m)} z${z}`,
    description: `Involute spur gear, module ${num(m)}, ${z} teeth, ${num(pa)}° pressure angle, pitch Ø${num(m * z)} mm, ${width} mm wide, ${bore} mm bore`,
  };
}

const gearItems = GEARS.flatMap(([m, zs, w]) => zs.map((z) => gearItem(m, z, w)));
const gearBase = gearItems.findIndex((i) => i.config === "m1 · 20T");

export const GEAR_FAMILY: LibraryFamily = {
  id: "spur-gear",
  name: "Spur gear",
  category: "motion",
  standard: "ISO 53",
  summary: "Involute spur gears from module, teeth and pressure angle: modules 0.5 to 2, or any combination you type.",
  source: "ISO 53 basic rack and ISO 21771 involute geometry; undercut on small tooth counts is not modelled.",
  keywords: ["gear", "spur", "involute", "module", "pinion", "transmission"],
  frame: "Axis Z on the origin, from z = 0 to the face width; a tooth's centre line on +X.",
  material: "Acetal (POM)",
  pickers: ["Module", "Teeth"],
  variants: [{
    key: "gear", tabName: "Spur gear", partName: "Spur gear",
    variables: { shift: "0", thin: "0 mm", hobbed: "0", ...gearItems[gearBase].vars },
    items: [gearItems[gearBase], ...gearItems.filter((_, i) => i !== gearBase)],
    features: [{ kind: "script", key: "body", name: "Gear", source: GEAR_BODY, values: Object.fromEntries(GEAR_PARAMS.map((p) => [p.key, p.key])), operation: "new" }],
  }],
  defaultItem: "gear/m1 · 20T",
  params: GEAR_PARAMS,
};

// ------------------------------------------------------------------ shaft couplers

const COUPLER_PARAMS: ScriptParam[] = [
  len("od", "Outside diameter", "19 mm"),
  len("length", "Length", "25 mm"),
  len("bore1", "Bore 1 (from z = 0)", "5 mm"),
  len("bore2", "Bore 2", "8 mm"),
];
const COUPLER_BODY = source(COUPLER_PARAMS, `
const L = p.length, h = L / 2;
const screw = (z) => translate([0, 0, z], rotate([0, 90, 0], cylinder({ d: 2.5, h: p.od })));
return difference(
  cylinder({ d: p.od, h: L }),
  translate([0, 0, -1], cylinder({ d: p.bore1, h: h + 1.01 })),
  translate([0, 0, h], cylinder({ d: p.bore2, h: h + 1 })),
  screw(L / 6), screw(L - L / 6),
);
`);
const COUPLERS: [number, number, number][] = [[5, 5, 19], [5, 6.35, 19], [5, 8, 19], [6.35, 8, 19], [8, 8, 20]];
const couplerItems: LibraryItem[] = COUPLERS.map(([a, b, od]) => ({
  config: `${num(a)}×${num(b)} mm`,
  choice: { Bores: `${num(a)} × ${num(b)} mm` },
  vars: { od: `${od} mm`, bore1: `${a} mm`, bore2: `${b} mm` },
  designation: `Shaft coupler ${num(a)}×${num(b)} mm, Ø${od}×25`,
  description: `Aluminium shaft coupler, bores ${num(a)} and ${num(b)} mm, Ø${od} × 25 mm, M3 set screws`,
}));
const couplerBase = couplerItems.findIndex((i) => i.config === "5×8 mm");

export const COUPLER_FAMILY: LibraryFamily = {
  id: "shaft-coupler",
  name: "Shaft coupler",
  category: "motion",
  summary: "Shaft couplers for motor-to-leadscrew joints: 5×5, 5×6.35, 5×8, 6.35×8 and 8×8 mm, with set screws.",
  source: "The common aluminium coupler range, Ø19/Ø20 × 25 mm (flexure slots not modelled).",
  keywords: ["coupler", "coupling", "shaft", "leadscrew", "5x8", "flexible", "rigid"],
  frame: "Axis Z on the origin, from z = 0 (bore 1) to z = 25 (bore 2).",
  material: "Aluminium 6061",
  pickers: ["Bores"],
  variants: [{
    key: "coupler", tabName: "Shaft coupler", partName: "Shaft coupler",
    variables: { length: "25 mm", ...couplerItems[couplerBase].vars },
    items: [couplerItems[couplerBase], ...couplerItems.filter((_, i) => i !== couplerBase)],
    features: [{ kind: "script", key: "body", name: "Coupler", source: COUPLER_BODY, values: Object.fromEntries(COUPLER_PARAMS.map((p) => [p.key, p.key])), operation: "new" }],
  }],
  defaultItem: "coupler/5×8 mm",
  params: COUPLER_PARAMS,
};

// ------------------------------------------------------------------ roller-chain sprockets (chainrings, cassette cogs, jockey wheels)

const SPROCKET_PARAMS: ScriptParam[] = [
  cnt("teeth", "Teeth", "44"),
  len("pitch", "Chain pitch", "12.7 mm"),
  len("roller", "Roller diameter", "7.75 mm"),
  len("tooth_w", "Tooth width", "2 mm"),
  len("bore", "Bore", "22 mm"),
];

/**
 * Tooth seats are arcs of 0.505·d1 on the pitch polygon (ISO 606 minimum seating radius); the tips are flats a
 * third of a pitch outside the pitch circle. The chain's mid-plane is z = tooth_w / 2.
 */
const SPROCKET_BODY = source(SPROCKET_PARAMS, `
const z = p.teeth, step = (2 * Math.PI) / z;
const rp = p.pitch / (2 * Math.sin(Math.PI / z));
const rs = 0.505 * p.roller + 0.069, ra = rp + p.pitch * 0.3;
const pts = [];
for (let i = 0; i < z; i++) {
  const a = i * step, cx = rp * Math.cos(a), cy = rp * Math.sin(a);
  for (let k = 0; k <= 6; k++) {
    const b = a - Math.PI / 2 - (k * Math.PI) / 6;
    pts.push([cx + rs * Math.cos(b), cy + rs * Math.sin(b)]);
  }
  for (const f of [0.42, 0.58]) pts.push([ra * Math.cos(a + step * f), ra * Math.sin(a + step * f)]);
}
return difference(extrude({ height: p.tooth_w }, polygon(pts)), translate([0, 0, -1], cylinder({ d: p.bore, h: p.tooth_w + 2 })));
`);

/** [variant, label, teeth, bore]: road and MTB chainrings, 11-speed cassette cogs, derailleur jockey wheels. */
const SPROCKET_SETS: [string, string, number[], number][] = [
  ["chainring", "Chainring", [34, 36, 38, 39, 40, 42, 44, 46, 48, 50, 52, 53], 60],
  ["cog", "Cassette cog", [11, 12, 13, 14, 15, 16, 17, 19, 21, 23, 25, 28, 32, 34], 34.9],
  ["jockey", "Jockey wheel", [10, 11, 12], 5],
];

const sprocketItems = (label: string, teeth: number[], bore: number): LibraryItem[] =>
  teeth.map((t) => ({
    config: `${t}T`,
    choice: { Teeth: `${t}T` },
    vars: { teeth: String(t), bore: `${num(bore)} mm` },
    designation: `${label} ${t}T, ½" × 3/32" chain`,
    description: `${label} for ½" pitch roller chain (bicycle, ISO 606 081), ${t} teeth, pitch Ø${num(Math.round((12.7 / Math.sin(Math.PI / t)) * 10) / 10)} mm`,
  }));

export const SPROCKET_FAMILY: LibraryFamily = {
  id: "chain-sprocket",
  name: "Chain sprocket",
  category: "motion",
  standard: "ISO 606 (½\" pitch)",
  summary: "Sprockets for ½\" roller chain chosen by tooth count: chainrings 34–53T, cassette cogs 11–34T and 10–12T jockey wheels.",
  source: "ISO 606 seating radius 0.505·d1 with the bicycle chain's 7.75 mm rollers (081, ½\" × 3/32\"); tooth tips simplified to flats, spider arms and spline not modelled.",
  keywords: ["sprocket", "chainring", "cassette", "cog", "chain", "bicycle", "bike", "jockey", "derailleur", "iso 606"],
  frame: "Axis Z on the origin, the plate from z = 0 to the tooth width; the chain runs at mid-width.",
  material: "Steel",
  pickers: ["Teeth"],
  variants: SPROCKET_SETS.map(([key, label, teeth, bore]) => {
    const items = sprocketItems(label, teeth, bore);
    return {
      key, tabName: label, partName: label,
      variables: { pitch: "12.7 mm", roller: "7.75 mm", tooth_w: "2 mm", ...items[0].vars },
      items,
      features: [{ kind: "script" as const, key: "body", name: label, source: SPROCKET_BODY, values: Object.fromEntries(SPROCKET_PARAMS.map((p) => [p.key, p.key])), operation: "new" as const }],
    };
  }),
  defaultItem: "chainring/34T",
  params: SPROCKET_PARAMS,
};

