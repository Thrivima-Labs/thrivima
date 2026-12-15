/**
 * Hardware the SO-101 and most printed robots use beyond socket head
 * screws: ISO 7045 pan head screws, thread-forming screws for plastics,
 * hex spacers, and servo horns as parts of their own.
 *
 * Sources:
 * - ISO 7045:2011 pan head screws with type H cross recess (dk, k, recess
 *   size) and its preferred lengths; ISO 261/262 pitches.
 * - ASME B18.6.3 type AB thread-forming tapping screws, pan head (#0-48,
 *   #1-42, #2-32, #4-24: major diameter, head A and H, lengths); pilot holes
 *   for plastics from the screw makers' tables (about 0.8 × major Ø).
 * - Metric thread-forming screws for plastics (EJOT PT® / Delta PT®
 *   style, WN 1411 pan head): pitch about 0.45 d, head about 2 d × 0.75 d,
 *   pilot 0.8 d in ABS, PC and PLA.
 * - Hex spacers: Würth WA-SSTII and Keystone 24xx datasheets (across
 *   flats, male stud length), threads cosmetic (tap drill bores).
 * - Feetech STS3215 metal horns: measured on the SO-101 reference assembly
 *   (driving Ø19.2 × 4.63 mm with a Ø9 hub, idler Ø20 with a Ø6 hub; 4 × M3
 *   on a Ø14 bolt circle at 45°).
 */
import type { ScriptParam } from "../csg";
import { cnt, HEXAGON, len, source } from "../recipe";
import { num, type BoreThread, type FeatureSpec, type LibraryFamily, type LibraryItem, type LibraryVariant } from "../types";

// ------------------------------------------------------------------ pan heads (ISO 7045)

export interface PanSize { size: string; d: number; pitch: number; dk: number; k: number; recess: number; lengths: number[] }

/** ISO 7045 [size, d, pitch, dk, k, cross recess no.] and lengths. */
export const ISO_7045: PanSize[] = [
  { size: "M2", d: 2, pitch: 0.4, dk: 4, k: 1.6, recess: 1, lengths: [3, 4, 5, 6, 8, 10, 12, 16, 20] },
  { size: "M2.5", d: 2.5, pitch: 0.45, dk: 5, k: 2, recess: 1, lengths: [3, 4, 5, 6, 8, 10, 12, 16, 20, 25] },
  { size: "M3", d: 3, pitch: 0.5, dk: 5.6, k: 2.4, recess: 1, lengths: [4, 5, 6, 8, 10, 12, 16, 20, 25, 30] },
  { size: "M4", d: 4, pitch: 0.7, dk: 8, k: 3.1, recess: 2, lengths: [5, 6, 8, 10, 12, 16, 20, 25, 30, 35, 40] },
  { size: "M5", d: 5, pitch: 0.8, dk: 9.5, k: 3.7, recess: 2, lengths: [6, 8, 10, 12, 16, 20, 25, 30, 35, 40, 45, 50] },
  { size: "M6", d: 6, pitch: 1, dk: 12, k: 4.6, recess: 3, lengths: [8, 10, 12, 16, 20, 25, 30, 35, 40, 45, 50, 60] },
];

const PAN_PARAMS: ScriptParam[] = [
  len("d", "Nominal diameter", "3 mm"),
  len("length", "Length", "6 mm", "Under the head"),
  len("head_d", "Head diameter dk", "5.6 mm"),
  len("head_h", "Head height k", "2.4 mm"),
  len("recess_m", "Cross recess diameter", "3 mm"),
  len("tip_l", "Point length", "0 mm", "0: a flat end (machine screw)"),
];

/**
 * A pan head (a cylinder whose rim is 55 % of k high, domed to k) with a
 * cross recess, and the shank down -Z, pointed for thread-forming screws.
 * The shank is the second feature so its cylinder keeps a stable face name.
 */
const PAN_HEAD = source(PAN_PARAMS.filter((p) => ["head_d", "head_h", "recess_m"].includes(p.key)), `
const r = p.head_d / 2, k = p.head_h, a = 0.45 * k;
const R = (r * r + a * a) / (2 * a);
const w = p.recess_m / 4.5, deep = 0.55 * k;
return difference(
  intersection(translate([0, 0, k - R], sphere({ r: R })), cylinder({ r: r, h: k })),
  translate([-p.recess_m / 2, -w / 2, k - deep], cube([p.recess_m, w, deep + 1])),
  translate([-w / 2, -p.recess_m / 2, k - deep], cube([w, p.recess_m, deep + 1])),
);
`);

const PAN_SHANK = source(PAN_PARAMS.filter((p) => ["d", "length", "tip_l"].includes(p.key)), `
const tip = Math.min(p.tip_l, p.length / 2);
const body = translate([0, 0, -p.length + tip], cylinder({ d: p.d, h: p.length - tip + 0.5 }));
return tip > 0 ? union(body, translate([0, 0, -p.length], cylinder({ d1: p.d * 0.35, d2: p.d, h: tip + 0.01 }))) : body;
`);

const SCREW_FRAME = "Axis Z on the origin; the underside of the head is z = 0, the head above it and the shank down to z = -length. Place the origin on a hole's entry with +Z pointing out of the part.";

/** Head, shank and (for machine screws) a cosmetic thread; a thread-forming screw cuts its own, so it has none. */
const panFeatures = (designation: string | null, threadL: string): FeatureSpec[] => [
  { kind: "script", key: "head", name: "Head", source: PAN_HEAD, values: { head_d: "head_d", head_h: "head_h", recess_m: "recess_m" }, operation: "new" },
  { kind: "script", key: "shank", name: "Shank", source: PAN_SHANK, values: { d: "d", length: "length", tip_l: "tip_l" }, operation: "add" },
  ...(designation ? [{ kind: "thread" as const, key: "thread", name: "Thread", faceOf: "shank", designation, length: threadL }] : []),
];

function panVariants(): LibraryVariant[] {
  return ISO_7045.map((z) => {
    const items: LibraryItem[] = z.lengths.map((l) => ({
      config: `${z.size}×${num(l)}`,
      choice: { Size: z.size, Length: `${num(l)} mm` },
      vars: { length: `${l} mm` },
      designation: `ISO 7045 ${z.size}×${num(l)}`,
      description: `Pan head screw ${z.size}×${num(l)}, cross recess H${z.recess} (pitch ${z.pitch} mm), steel 4.8`,
    }));
    const base = items.find((i) => i.config === `${z.size}×6`) ?? items[Math.floor(items.length / 2)];
    return {
      key: z.size,
      tabName: `ISO 7045 ${z.size} pan head screw`,
      partName: `ISO 7045 ${z.size}`,
      variables: { d: `${z.d} mm`, head_d: `${z.dk} mm`, head_h: `${z.k} mm`, recess_m: `${Math.round(z.dk * 0.55 * 100) / 100} mm`, tip_l: "0 mm", ...base.vars },
      items: [base, ...items.filter((i) => i !== base)],
      features: panFeatures(`${z.size}x${z.pitch}`, "length"),
    };
  });
}

export const PAN_FAMILY: LibraryFamily = {
  id: "iso7045",
  name: "Pan head screw",
  category: "fasteners",
  standard: "ISO 7045",
  summary: "Cross recess pan head screws M2 to M6 in the standard lengths, with cosmetic threads: the horn and board screws of the SO-101.",
  source: "ISO 7045:2011 head dimensions and preferred lengths; ISO 261/262 pitches.",
  keywords: ["screw", "pan head", "phillips", "pozi", "cross recess", "iso 7045", "din 7985", "horn screw", "m2.5", "m3", "fastener"],
  frame: SCREW_FRAME,
  material: "Steel",
  pickers: ["Size", "Length"],
  variants: panVariants(),
  defaultItem: "M3/M3×6",
  params: PAN_PARAMS,
};

// ------------------------------------------------------------------ thread-forming screws for plastics

export interface TappingSize {
  /** "#1-42", "PT 30". */
  size: string;
  /** Major diameter, pitch, head diameter and height, mm. */
  d: number;
  pitch: number;
  dk: number;
  k: number;
  /** Pilot hole in plastics, mm. */
  pilot: number;
  /** [label, mm] */
  lengths: [string, number][];
}

const inch = (n: number, d: number): [string, number] => [`${n}/${d}"`, Math.round((25.4 * n * 1000) / d) / 1000];

/** ASME B18.6.3 type AB pan head (A, H) and pilot holes for plastics. */
export const TAPPING_INCH: TappingSize[] = [
  { size: "#0-48", d: 1.524, pitch: 25.4 / 48, dk: 2.95, k: 0.99, pilot: 1.2, lengths: [inch(1, 8), inch(3, 16), inch(1, 4), inch(5, 16), inch(3, 8)] },
  { size: "#1-42", d: 1.854, pitch: 25.4 / 42, dk: 3.61, k: 1.17, pilot: 1.5, lengths: [inch(1, 8), inch(3, 16), inch(1, 4), inch(5, 16), inch(3, 8)] },
  { size: "#2-32", d: 2.184, pitch: 25.4 / 32, dk: 4.24, k: 1.35, pilot: 1.8, lengths: [inch(1, 8), inch(3, 16), inch(1, 4), inch(5, 16), inch(3, 8), inch(1, 2)] },
  { size: "#4-24", d: 2.845, pitch: 25.4 / 24, dk: 5.56, k: 1.73, pilot: 2.4, lengths: [inch(3, 16), inch(1, 4), inch(5, 16), inch(3, 8), inch(1, 2), inch(5, 8), inch(3, 4)] },
];

/** PT-style metric thread-forming screws: [d] → pitch 0.45 d, head 2 d × 0.75 d, pilot 0.8 d. */
export const TAPPING_PT: TappingSize[] = [2, 2.5, 3, 3.5, 4, 5].map((d) => ({
  size: `PT ${num(d * 10)}`,
  d, pitch: Math.round(0.45 * d * 100) / 100, dk: 2 * d, k: Math.round(0.75 * d * 100) / 100, pilot: Math.round(0.8 * d * 100) / 100,
  lengths: [4, 5, 6, 8, 10, 12, 14, 16, 20].filter((l) => l >= 1.5 * d && l <= 8 * d).map((l): [string, number] => [`${l}`, l]),
}));

/** Every thread-forming size, inch then metric. */
export const TAPPING_SCREWS: TappingSize[] = [...TAPPING_INCH, ...TAPPING_PT];

/** A thread-forming screw's item text: "#1-42×3/16\"", "PT 30×8". */
export const tappingConfig = (z: TappingSize, label: string) => `${z.size}×${label}`;

function tappingVariants(): LibraryVariant[] {
  return TAPPING_SCREWS.map((z) => {
    const metric = z.size.startsWith("PT");
    const items: LibraryItem[] = z.lengths.map(([label, l]) => ({
      config: tappingConfig(z, label),
      choice: { Size: z.size, Length: metric ? `${label} mm` : label },
      vars: { length: `${l} mm` },
      designation: metric ? `Thread-forming screw ${z.size}×${label}` : `ASME B18.6.3 ${z.size}×${label}`,
      description: `${metric ? "PT-style" : "Type AB"} thread-forming pan head screw for plastics, Ø${num(z.d)} mm, ${num(Math.round(z.pitch * 1000) / 1000)} mm pitch, ${metric ? `${num(l)} mm` : `${label} (${num(l)} mm)`} long; Ø${num(z.pilot)} mm pilot hole`,
    }));
    const base = items.find((i) => i.config.endsWith('3/16"') || i.config.endsWith("×8")) ?? items[0];
    return {
      key: z.size.replace(/\s+/g, ""),
      tabName: `${metric ? "Thread-forming" : "Tapping"} screw ${z.size}`,
      partName: `${metric ? "Thread-forming" : "Tapping"} screw ${z.size}`,
      variables: { d: `${z.d} mm`, head_d: `${z.dk} mm`, head_h: `${z.k} mm`, recess_m: `${Math.round(z.dk * 0.55 * 100) / 100} mm`, tip_l: `${Math.round(z.d * 0.8 * 100) / 100} mm`, ...base.vars },
      items: [base, ...items.filter((i) => i !== base)],
      features: panFeatures(null, "length"),
    };
  });
}

export const TAPPING_FAMILY: LibraryFamily = {
  id: "tapping-screw",
  name: "Thread-forming screw (plastics)",
  category: "fasteners",
  standard: "ASME B18.6.3",
  summary: "Thread-forming pan head screws that cut their own thread in plastic: #0-48 to #4-24 type AB (the SO-101's servo screws) and PT-style metric sizes, with the pilot hole to print or mould.",
  source: "ASME B18.6.3 type AB pan head dimensions; EJOT PT®/Delta PT®-style metric proportions (pitch 0.45 d); pilot holes for ABS, PC and PLA from the screw makers' tables.",
  keywords: ["screw", "tapping", "self tapping", "self-tapper", "thread forming", "thread-forming", "plastic", "delta pt", "pt screw", "1-42", "0-48", "servo screw", "fastener"],
  frame: SCREW_FRAME,
  material: "Steel",
  pickers: ["Size", "Length"],
  variants: tappingVariants(),
  defaultItem: '#1-42/#1-42×3/16"',
  params: PAN_PARAMS,
};

// ------------------------------------------------------------------ hex spacers

const SPACER_PARAMS: ScriptParam[] = [
  len("across_flats", "Across flats", "5 mm"),
  len("length", "Length", "6 mm", "Body, without the stud"),
  len("bore", "Bore (tap drill)", "2.05 mm"),
  len("stud_d", "Stud diameter", "0 mm", "0: female at both ends"),
  len("stud_l", "Stud length", "0 mm"),
];

const SPACER_BODY = source(SPACER_PARAMS, `
const body = extrude({ height: p.length }, hexagon(p.across_flats));
const stud = p.stud_d > 0 && p.stud_l > 0 ? translate([0, 0, -p.stud_l], cylinder({ d: p.stud_d, h: p.stud_l + 0.01 })) : null;
// Female both ends: one through bore. With a stud: a blind bore from the top, as deep as the stud is long.
const depth = stud ? Math.min(p.length - 0.5, Math.max(p.stud_l, p.length / 2)) : p.length + 2;
const bore = translate([0, 0, stud ? p.length - depth : -1], cylinder({ d: p.bore, h: depth + 1 }));
return difference(stud ? union(body, stud) : body, bore);
`, HEXAGON);

/** [size, across flats, tap drill, male stud length]. */
export const HEX_SPACERS: [string, number, number, number][] = [["M2", 4, 1.6, 4], ["M2.5", 5, 2.05, 5], ["M3", 5.5, 2.5, 6]];
const SPACER_LENGTHS = [5, 6, 8, 10, 12, 15, 20, 25, 30];

function spacerVariants(): LibraryVariant[] {
  return HEX_SPACERS.map(([size, af, tap, stud]) => {
    const d = Number(size.slice(1));
    const items: LibraryItem[] = [];
    for (const kind of ["FF", "MF"] as const) {
      for (const l of SPACER_LENGTHS) {
        items.push({
          config: `${size}×${l} ${kind}`,
          choice: { Size: size, Ends: kind === "FF" ? "Female–female" : "Male–female", Length: `${l} mm` },
          vars: { length: `${l} mm`, stud_d: kind === "MF" ? `${d} mm` : "0 mm", stud_l: kind === "MF" ? `${stud} mm` : "0 mm" },
          designation: `Hex spacer ${size}×${l} ${kind}`,
          description: `Hexagon spacer (standoff) ${size}, ${af} mm across flats, ${l} mm long, ${kind === "FF" ? "female thread at both ends" : `${stud} mm male stud, female thread on top`}, brass`,
        });
      }
    }
    const base = items.find((i) => i.config === `${size}×6 FF`)!;
    const bores: BoreThread[] = [{ diameter: tap, role: "tapped", size, family: "iso7045", screw: `${size}×4` }];
    return {
      key: size,
      tabName: `Hex spacer ${size}`,
      partName: `Hex spacer ${size}`,
      variables: { across_flats: `${af} mm`, bore: `${tap} mm`, ...base.vars },
      items: [base, ...items.filter((i) => i !== base)],
      features: [{ kind: "script", key: "body", name: "Spacer", source: SPACER_BODY, values: Object.fromEntries(SPACER_PARAMS.map((p) => [p.key, p.key])), operation: "new" }],
      bores,
    };
  });
}

export const SPACER_FAMILY: LibraryFamily = {
  id: "hex-spacer",
  name: "Hex spacer",
  category: "fasteners",
  summary: "Hexagon spacers (standoffs) M2, M2.5 and M3, female–female or male–female, 5 to 30 mm: board mounts such as the SO-101's controller.",
  source: "Würth WA-SSTII and Keystone 24xx hex standoff datasheets; threads cosmetic (tap drill bores).",
  keywords: ["spacer", "standoff", "stand-off", "hex spacer", "pcb", "board", "m2.5", "m3", "pillar", "fastener"],
  frame: "Axis Z on the origin; the spacer stands from z = 0 to z = length, a male stud below z = 0.",
  material: "Brass",
  pickers: ["Size", "Ends", "Length"],
  variants: spacerVariants(),
  defaultItem: "M2.5/M2.5×6 FF",
  params: SPACER_PARAMS,
};

// ------------------------------------------------------------------ servo horns

const HORN_PARAMS: ScriptParam[] = [
  len("hub_d", "Hub diameter", "9 mm"),
  len("hub_h", "Hub height", "2.13 mm", "From the face that sits on the servo"),
  len("disc_d", "Disc diameter", "19.2 mm"),
  len("disc_t", "Disc thickness", "2.5 mm"),
  len("boss_d", "Boss diameter", "0 mm", "On top of the disc; 0: none"),
  len("boss_h", "Boss height", "0 mm"),
  len("centre_d", "Centre hole diameter", "3.2 mm"),
  len("bc", "Bolt circle", "14 mm"),
  len("hole_d", "Threaded hole diameter", "2.5 mm", "The tap drill: Ø2.5 takes M3"),
  cnt("holes", "Threaded holes", "4"),
  len("hole_a", "First hole angle", "45 mm", "Degrees from +X"),
];

const HORN_BODY = source(HORN_PARAMS, `
const top = p.hub_h + p.disc_t;
const parts = [cylinder({ d: p.hub_d, h: p.hub_h + 0.01 }), translate([0, 0, p.hub_h], cylinder({ d: p.disc_d, h: p.disc_t }))];
if (p.boss_d > 0 && p.boss_h > 0) parts.push(translate([0, 0, top - 0.01], cylinder({ d: p.boss_d, h: p.boss_h + 0.01 })));
const cuts = [translate([0, 0, -1], cylinder({ d: p.centre_d, h: top + p.boss_h + 2 }))];
for (let i = 0; i < p.holes; i++) {
  const a = ((p.hole_a + (360 * i) / p.holes) * Math.PI) / 180;
  cuts.push(translate([(p.bc / 2) * Math.cos(a), (p.bc / 2) * Math.sin(a), p.hub_h - 1], cylinder({ d: p.hole_d, h: p.disc_t + 2 })));
}
return difference(union(parts), cuts);
`);

const HORN_BORES: BoreThread[] = [{ diameter: 2.5, role: "tapped", size: "M3", family: "iso7045", screw: "M3×6" }];

export const HORN_FAMILY: LibraryFamily = {
  id: "servo-horn",
  name: "Servo horn",
  category: "motors",
  summary: "Feetech STS3215 metal horns as parts of their own: the 25T driving horn and the idler horn, 4 × M3 threaded on a Ø14 bolt circle.",
  source: "Measured on the SO-101 reference assembly's metal horns (金属舵盘 驱动 / 从动) with Thrivima's STEP import.",
  keywords: ["horn", "servo horn", "disc horn", "idler", "driving horn", "sts3215", "so-101", "25t", "metal horn"],
  frame: "Axis Z on the origin; the face that sits on the servo is z = 0 and the horn rises along +Z.",
  material: "Aluminium 6061",
  pickers: ["Horn"],
  variants: [
    {
      key: "sts-driving", tabName: "STS3215 driving horn", partName: "STS3215 driving horn",
      variables: { hub_d: "9 mm", hub_h: "2.13 mm", disc_d: "19.2 mm", disc_t: "2.5 mm", boss_d: "0 mm", boss_h: "0 mm", centre_d: "3.2 mm", bc: "14 mm", hole_d: "2.5 mm", holes: "4", hole_a: "45 mm" },
      items: [{ config: "Default", choice: { Horn: "STS3215 driving (25T)" }, vars: {}, designation: "Feetech STS3215 driving horn", description: "Metal disc horn, 25T spline, Ø19.2 mm, 4 × M3 on Ø14", mass: 0.0021 }],
      features: [{ kind: "script", key: "body", name: "Horn", source: HORN_BODY, values: Object.fromEntries(HORN_PARAMS.map((p) => [p.key, p.key])), operation: "new" }],
      bores: HORN_BORES,
    },
    {
      key: "sts-idler", tabName: "STS3215 idler horn", partName: "STS3215 idler horn",
      variables: { hub_d: "6 mm", hub_h: "1.2 mm", disc_d: "20 mm", disc_t: "2.1 mm", boss_d: "6 mm", boss_h: "0.6 mm", centre_d: "2.5 mm", bc: "14 mm", hole_d: "2.5 mm", holes: "4", hole_a: "45 mm" },
      items: [{ config: "Default", choice: { Horn: "STS3215 idler" }, vars: {}, designation: "Feetech STS3215 idler horn", description: "Metal idler disc for the servo's back, Ø20 mm, 4 × M3 on Ø14", mass: 0.0016 }],
      features: [{ kind: "script", key: "body", name: "Horn", source: HORN_BODY, values: Object.fromEntries(HORN_PARAMS.map((p) => [p.key, p.key])), operation: "new" }],
      bores: HORN_BORES,
    },
  ],
  defaultItem: "sts-driving/Default",
  params: HORN_PARAMS,
};
