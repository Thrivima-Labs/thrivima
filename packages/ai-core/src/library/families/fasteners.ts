/**
 * Fasteners: ISO 4762 socket head cap screws, ISO 7380-1 button head
 * screws, ISO 10642 countersunk head screws (R8-A), ISO 4032 hex nuts, ISO 7089 washers and heat-set inserts.
 *
 * Screws come in one Component per thread size, with a configuration per
 * length, so each tab's cosmetic thread (a real Thread feature on the shank)
 * carries the right designation. Threads are cosmetic: the shank is modelled
 * at the nominal diameter.
 *
 * Sources:
 * - ISO 4762:2004 (dk, k, s, t, b) and its preferred length series.
 * - ISO 7380-1:2011 (dk, k, s, t).
 * - ISO 4032:2012 (s, m), ISO 7089:2000 (d1, d2, h).
 * - ISO 261/262 coarse pitches (gc-core standards.rs).
 * - Heat-set inserts: Ruthex RX and CNC Kitchen datasheets (knurl outside
 *   and root Ø, length, lead-in, and the recommended hole Ø in printed parts).
 */
import type { ScriptParam } from "../csg";
import { cnt, HEXAGON, len, RING, source } from "../recipe";
import { num, type LibraryFamily, type LibraryItem, type LibraryVariant } from "../types";

export interface ScrewSize {
  size: string;
  d: number;
  pitch: number;
  /** Head diameter, head height, socket across flats, socket depth. */
  dk: number;
  k: number;
  s: number;
  t: number;
  /** Thread length for long screws (reference). */
  b: number;
  lengths: number[];
}

export const ISO_4762: ScrewSize[] = [
  { size: "M2", d: 2, pitch: 0.4, dk: 3.8, k: 2, s: 1.5, t: 1, b: 16, lengths: [3, 4, 5, 6, 8, 10, 12, 16, 20] },
  { size: "M2.5", d: 2.5, pitch: 0.45, dk: 4.5, k: 2.5, s: 2, t: 1.1, b: 17, lengths: [4, 5, 6, 8, 10, 12, 16, 20, 25] },
  { size: "M3", d: 3, pitch: 0.5, dk: 5.5, k: 3, s: 2.5, t: 1.3, b: 18, lengths: [4, 5, 6, 8, 10, 12, 14, 16, 18, 20, 25, 30, 35, 40] },
  { size: "M4", d: 4, pitch: 0.7, dk: 7, k: 4, s: 3, t: 2, b: 20, lengths: [5, 6, 8, 10, 12, 14, 16, 18, 20, 25, 30, 35, 40, 45, 50] },
  { size: "M5", d: 5, pitch: 0.8, dk: 8.5, k: 5, s: 4, t: 2.5, b: 22, lengths: [6, 8, 10, 12, 14, 16, 18, 20, 25, 30, 35, 40, 45, 50, 55, 60] },
  { size: "M6", d: 6, pitch: 1, dk: 10, k: 6, s: 5, t: 3, b: 24, lengths: [8, 10, 12, 14, 16, 18, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70] },
  { size: "M8", d: 8, pitch: 1.25, dk: 13, k: 8, s: 6, t: 4, b: 28, lengths: [10, 12, 14, 16, 18, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80] },
  { size: "M10", d: 10, pitch: 1.5, dk: 16, k: 10, s: 8, t: 5, b: 32, lengths: [16, 20, 25, 30, 35, 40, 45, 50, 60, 70, 80, 90, 100] },
  { size: "M12", d: 12, pitch: 1.75, dk: 18, k: 12, s: 10, t: 6, b: 36, lengths: [20, 25, 30, 35, 40, 45, 50, 60, 70, 80, 90, 100] },
  { size: "M16", d: 16, pitch: 2, dk: 24, k: 16, s: 14, t: 8, b: 44, lengths: [25, 30, 35, 40, 50, 60, 70, 80, 90, 100] },
];

export const ISO_7380: ScrewSize[] = [
  { size: "M3", d: 3, pitch: 0.5, dk: 5.7, k: 1.65, s: 2, t: 1.04, b: 18, lengths: [4, 5, 6, 8, 10, 12, 16, 20] },
  { size: "M4", d: 4, pitch: 0.7, dk: 7.6, k: 2.2, s: 2.5, t: 1.3, b: 20, lengths: [5, 6, 8, 10, 12, 16, 20, 25, 30] },
  { size: "M5", d: 5, pitch: 0.8, dk: 9.5, k: 2.75, s: 3, t: 1.56, b: 22, lengths: [6, 8, 10, 12, 16, 20, 25, 30, 35, 40] },
  { size: "M6", d: 6, pitch: 1, dk: 10.5, k: 3.3, s: 4, t: 2.08, b: 24, lengths: [8, 10, 12, 16, 20, 25, 30, 35, 40] },
  { size: "M8", d: 8, pitch: 1.25, dk: 14, k: 4.4, s: 5, t: 2.6, b: 28, lengths: [10, 12, 16, 20, 25, 30, 35, 40] },
  { size: "M10", d: 10, pitch: 1.5, dk: 17.5, k: 5.5, s: 6, t: 3.12, b: 32, lengths: [16, 20, 25, 30, 35, 40, 45, 50, 60] },
  { size: "M12", d: 12, pitch: 1.75, dk: 21, k: 6.6, s: 8, t: 4.16, b: 36, lengths: [20, 25, 30, 35, 40, 45, 50, 60] },
  { size: "M16", d: 16, pitch: 2, dk: 28, k: 8.8, s: 10, t: 5.2, b: 44, lengths: [25, 30, 35, 40, 50, 60] },
];

const SCREW_PARAMS: ScriptParam[] = [
  len("d", "Nominal diameter", "3 mm"),
  len("length", "Length", "10 mm", "Under the head"),
  len("head_d", "Head diameter dk", "5.5 mm"),
  len("head_h", "Head height k", "3 mm"),
  len("socket_s", "Socket across flats s", "2.5 mm"),
  len("socket_t", "Socket depth t", "1.3 mm"),
  len("thread_l", "Thread length", "10 mm"),
];

const HEAD_PARAMS = SCREW_PARAMS.filter((p) => ["head_d", "head_h", "socket_s", "socket_t"].includes(p.key));
const SHANK_PARAMS = SCREW_PARAMS.filter((p) => ["d", "length"].includes(p.key));

const CAP_HEAD = source(HEAD_PARAMS, `
return difference(
  cylinder({ d: p.head_d, h: p.head_h }),
  translate([0, 0, p.head_h - p.socket_t], extrude({ height: p.socket_t + 1 }, hexagon(p.socket_s))),
);
`, HEXAGON);

/** ISO 7380 dome: a spherical cap through the head's rim at z = 0 and its top at z = k. */
const BUTTON_HEAD = source(HEAD_PARAMS, `
const r = p.head_d / 2, k = p.head_h;
const R = (r * r + k * k) / (2 * k);
return difference(
  intersection(translate([0, 0, k - R], sphere({ r: R })), cylinder({ r: r, h: k })),
  translate([0, 0, k - p.socket_t], extrude({ height: p.socket_t + 1 }, hexagon(p.socket_s))),
);
`, HEXAGON);

/** The shank is its own feature so its cylinder keeps a stable face name for the cosmetic thread; it reaches 0.5 mm into the head. */
const SHANK = source(SHANK_PARAMS, `
return translate([0, 0, -p.length], cylinder({ d: p.d, h: p.length + 0.5 }));
`);

function screwVariants(standard: string, kind: string, table: ScrewSize[], head: string): LibraryVariant[] {
  return table.map((z) => {
    const items: LibraryItem[] = z.lengths.map((l) => ({
      config: `${z.size}×${num(l)}`,
      choice: { Size: z.size, Length: `${num(l)} mm` },
      vars: { length: `${l} mm`, thread_l: `${Math.min(l, z.b)} mm` },
      designation: `${standard} ${z.size}×${num(l)}`,
      description: `${kind} ${z.size}×${num(l)} (pitch ${z.pitch} mm), steel 12.9`,
    }));
    const base = items.find((i) => i.config === `${z.size}×10`) ?? items[Math.floor(items.length / 2)];
    return {
      key: z.size,
      tabName: `${standard} ${z.size} ${kind.toLowerCase()}`,
      partName: `${standard} ${z.size}`,
      variables: { d: `${z.d} mm`, head_d: `${z.dk} mm`, head_h: `${z.k} mm`, socket_s: `${z.s} mm`, socket_t: `${z.t} mm`, ...base.vars },
      items: [base, ...items.filter((i) => i !== base)],
      features: [
        { kind: "script", key: "head", name: "Head", source: head, values: Object.fromEntries(HEAD_PARAMS.map((p) => [p.key, p.key])), operation: "new" },
        { kind: "script", key: "shank", name: "Shank", source: SHANK, values: { d: "d", length: "length" }, operation: "add" },
        { kind: "thread", key: "thread", name: "Thread", faceOf: "shank", designation: `${z.size}x${z.pitch}`, length: "thread_l" },
      ],
    };
  });
}

const SCREW_FRAME = "Axis Z on the origin; the underside of the head is z = 0, the head above it and the shank down to z = -length. Place the origin on a hole's entry with +Z pointing out of the part.";

export const SHCS_FAMILY: LibraryFamily = {
  id: "iso4762",
  name: "Socket head cap screw",
  category: "fasteners",
  standard: "ISO 4762",
  summary: "Hexagon socket head cap screws M2 to M16 in the standard lengths, with cosmetic threads.",
  source: "ISO 4762:2004 head dimensions and preferred lengths; ISO 261/262 pitches.",
  keywords: ["screw", "bolt", "shcs", "cap screw", "socket head", "allen", "din 912", "iso 4762", "m3", "m4", "m5", "m6", "m8", "m10", "m12", "m16", "fastener"],
  frame: SCREW_FRAME,
  material: "Steel",
  pickers: ["Size", "Length"],
  variants: screwVariants("ISO 4762", "Socket head cap screw", ISO_4762, CAP_HEAD),
  defaultItem: "M3/M3×10",
  params: SCREW_PARAMS,
};

export const BHCS_FAMILY: LibraryFamily = {
  id: "iso7380",
  name: "Button head screw",
  category: "fasteners",
  standard: "ISO 7380-1",
  summary: "Hexagon socket button head screws M3 to M16 with cosmetic threads.",
  source: "ISO 7380-1:2011 head dimensions; ISO 261/262 pitches.",
  keywords: ["screw", "button head", "bhcs", "iso 7380", "low profile", "fastener"],
  frame: SCREW_FRAME,
  material: "Steel",
  pickers: ["Size", "Length"],
  variants: screwVariants("ISO 7380", "Button head screw", ISO_7380, BUTTON_HEAD),
  defaultItem: "M3/M3×10",
  params: SCREW_PARAMS,
};

// ------------------------------------------------------------------ countersunk (R8-A)

/**
 * ISO 10642 hexagon socket countersunk head screws (90°): theoretical head
 * diameter dk (the countersink the Hole wizard cuts), head height
 * k = (dk − d) / 2, socket s and t; lengths are overall, head included.
 */
export const ISO_10642: ScrewSize[] = [
  { size: "M3", d: 3, pitch: 0.5, dk: 6.72, k: 1.86, s: 2, t: 1.1, b: 18, lengths: [8, 10, 12, 16, 20, 25, 30] },
  { size: "M4", d: 4, pitch: 0.7, dk: 8.96, k: 2.48, s: 2.5, t: 1.5, b: 20, lengths: [8, 10, 12, 16, 20, 25, 30, 35, 40] },
  { size: "M5", d: 5, pitch: 0.8, dk: 11.2, k: 3.1, s: 3, t: 1.9, b: 22, lengths: [10, 12, 16, 20, 25, 30, 35, 40, 45, 50] },
  { size: "M6", d: 6, pitch: 1, dk: 13.44, k: 3.72, s: 4, t: 2.2, b: 24, lengths: [10, 12, 16, 20, 25, 30, 35, 40, 45, 50, 55, 60] },
  { size: "M8", d: 8, pitch: 1.25, dk: 17.92, k: 4.96, s: 5, t: 3, b: 28, lengths: [12, 16, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 80] },
  { size: "M10", d: 10, pitch: 1.5, dk: 22.4, k: 6.2, s: 6, t: 3.8, b: 32, lengths: [16, 20, 25, 30, 35, 40, 45, 50, 60, 70, 80, 90, 100] },
  { size: "M12", d: 12, pitch: 1.75, dk: 26.88, k: 7.44, s: 8, t: 4.6, b: 36, lengths: [20, 25, 30, 35, 40, 45, 50, 60, 70, 80, 90, 100] },
  { size: "M16", d: 16, pitch: 2, dk: 33.6, k: 8.8, s: 10, t: 5.3, b: 44, lengths: [25, 30, 35, 40, 50, 60, 70, 80, 90, 100] },
];

/** The 90° cone from dk at z = 0 (flush with the part) down to d at z = −k, with its socket from the top. */
const FLAT_HEAD = source(HEAD_PARAMS, `
const d = p.head_d - 2 * p.head_h;
return difference(
  translate([0, 0, -p.head_h], cylinder({ d1: d, d2: p.head_d, h: p.head_h })),
  translate([0, 0, -p.socket_t], extrude({ height: p.socket_t + 1 }, hexagon(p.socket_s))),
);
`, HEXAGON);

const FLAT_SHANK_PARAMS = SCREW_PARAMS.filter((p) => ["d", "length", "head_h"].includes(p.key));
/** Overall length: the shank runs from the head's bottom (reaching 0.5 mm into it) to z = −length. */
const FLAT_SHANK = source(FLAT_SHANK_PARAMS, `
return translate([0, 0, -p.length], cylinder({ d: p.d, h: p.length - p.head_h + 0.5 }));
`);

function flatVariants(): LibraryVariant[] {
  return screwVariants("ISO 10642", "Countersunk head screw", ISO_10642, FLAT_HEAD).map((v) => ({
    ...v,
    features: v.features.map((f) => (f.key === "shank" ? { ...f, source: FLAT_SHANK, values: { d: "d", length: "length", head_h: "head_h" } } : f)),
  }));
}

export const CSK_FAMILY: LibraryFamily = {
  id: "iso10642",
  name: "Countersunk head screw",
  category: "fasteners",
  standard: "ISO 10642",
  summary: "Hexagon socket countersunk (90°) head screws M3 to M16 in the standard lengths, with cosmetic threads; they sit flush in standard ISO 10642 countersunk holes.",
  source: "ISO 10642:2004 head dimensions (theoretical dk) and preferred lengths; ISO 261/262 pitches.",
  keywords: ["screw", "countersunk", "flat head", "csk", "iso 10642", "din 7991", "fastener"],
  frame: "Axis Z on the origin; the top of the head is z = 0 (flush with the countersunk face), the shank down to z = -length (length is overall). Place the origin on a countersink's entry with +Z pointing out of the part.",
  material: "Steel",
  pickers: ["Size", "Length"],
  variants: flatVariants(),
  defaultItem: "M3/M3×10",
  params: SCREW_PARAMS,
};

// ------------------------------------------------------------------ hexagon head machine screws (ISO 4017)

/** ISO 4017 hexagon head screws (full thread): [size, d, pitch, head_s (AF), head_h k, lengths]. */
export const ISO_4017: ScrewSize[] = [
  { size: "M2", d: 2, pitch: 0.4, dk: 4, k: 1.4, s: 4, t: 0, b: 16, lengths: [4, 5, 6, 8, 10, 12, 16] },
  { size: "8BA", d: 2.2, pitch: 0.43, dk: 3.86, k: 1.65, s: 3.86, t: 0, b: 16, lengths: [6, 8, 10, 12, 16] },
  { size: "M2.5", d: 2.5, pitch: 0.45, dk: 5, k: 1.7, s: 5, t: 0, b: 17, lengths: [5, 6, 8, 10, 12, 16, 20] },
  { size: "M3", d: 3, pitch: 0.5, dk: 5.5, k: 2, s: 5.5, t: 0, b: 18, lengths: [5, 6, 8, 10, 12, 16, 20, 25] },
  { size: "M3.5", d: 3.5, pitch: 0.6, dk: 6, k: 2.4, s: 6, t: 0, b: 19, lengths: [6, 8, 10, 12, 16, 20, 25] },
  { size: "M4", d: 4, pitch: 0.7, dk: 7, k: 2.8, s: 7, t: 0, b: 20, lengths: [6, 8, 10, 12, 16, 20, 25, 30] },
  { size: "M5", d: 5, pitch: 0.8, dk: 8, k: 3.5, s: 8, t: 0, b: 22, lengths: [8, 10, 12, 16, 20, 25, 30, 35, 40] },
  { size: "M6", d: 6, pitch: 1, dk: 10, k: 4, s: 10, t: 0, b: 24, lengths: [8, 10, 12, 16, 20, 25, 30, 35, 40] },
  { size: "M8", d: 8, pitch: 1.25, dk: 13, k: 5.3, s: 13, t: 0, b: 28, lengths: [10, 12, 16, 20, 25, 30, 35, 40, 50] },
  { size: "M10", d: 10, pitch: 1.5, dk: 16, k: 6.4, s: 16, t: 0, b: 32, lengths: [16, 20, 25, 30, 35, 40, 45, 50, 60, 70, 80, 90, 100] },
  { size: "M12", d: 12, pitch: 1.75, dk: 18, k: 7.5, s: 18, t: 0, b: 36, lengths: [20, 25, 30, 35, 40, 45, 50, 60, 70, 80, 90, 100] },
  { size: "M16", d: 16, pitch: 2, dk: 24, k: 10, s: 24, t: 0, b: 44, lengths: [25, 30, 35, 40, 50, 60, 70, 80, 90, 100] },
];

const HEX_HEAD_PARAMS = SCREW_PARAMS.filter((p) => ["socket_s", "head_h"].includes(p.key));
const HEX_HEAD = source(HEX_HEAD_PARAMS, `
return extrude({ height: p.head_h }, hexagon(p.socket_s));
`, HEXAGON);

function hexScrewVariants(): LibraryVariant[] {
  return screwVariants("ISO 4017", "Hexagon head screw", ISO_4017, HEX_HEAD).map((v) => {
    const row = ISO_4017.find((x) => x.size === v.key)!;
    const des = row.size.endsWith("BA") ? row.size : `${row.size}x${row.pitch}`;
    return {
      ...v,
      features: v.features.map((f) => {
        if (f.key === "head") return { ...f, source: HEX_HEAD, values: { socket_s: "socket_s", head_h: "head_h" } };
        if (f.key === "thread") return { ...f, designation: des };
        return f;
      }),
    };
  });
}

export const HEX_SCREW_FAMILY: LibraryFamily = {
  id: "iso4017",
  name: "Hexagon head screw",
  category: "fasteners",
  standard: "ISO 4017",
  summary: "Hexagon head machine screws M2 to M16 (including M3.5 and 8BA) in standard lengths, with cosmetic threads.",
  source: "ISO 4017:2014 (hexagon across flats s, head height k) and BS 93 (8BA).",
  keywords: ["hex", "hhms", "hex bolt", "hex screw", "machine screw", "iso 4017", "din 933", "ba", "fastener"],
  frame: SCREW_FRAME,
  material: "Steel",
  pickers: ["Size", "Length"],
  variants: hexScrewVariants(),
  defaultItem: "M4/M4×10",
  params: SCREW_PARAMS,
};

// ------------------------------------------------------------------ nuts

const NUT_PARAMS: ScriptParam[] = [
  len("across_flats", "Across flats s", "5.5 mm"),
  len("nut_height", "Height m", "2.4 mm"),
  len("bore", "Bore (minor diameter)", "2.5 mm"),
];

/** A hex prism with the usual 30° chamfer on both faces (a double cone through dw = 0.95 s). */
const NUT_BODY = source(NUT_PARAMS, `
const s = p.across_flats, m = p.nut_height;
const e = (s / Math.sqrt(3)) * 2;
const rw = 0.475 * s, re = e / 2 + 0.05, c = (re - rw) * Math.tan(Math.PI / 6);
const chamfer = revolve({}, polygon([[0, 0], [rw, 0], [re, c], [re, m - c], [rw, m], [0, m]]));
return difference(
  intersection(extrude({ height: m }, hexagon(s)), chamfer),
  translate([0, 0, -1], cylinder({ d: p.bore, h: m + 2 })),
);
`, HEXAGON);

/** [size, d, s, m, tap drill]. */
export const ISO_4032: [string, number, number, number, number][] = [
  ["M2", 2, 4, 1.6, 1.6], ["M2.5", 2.5, 5, 2, 2.05], ["M3", 3, 5.5, 2.4, 2.5], ["M4", 4, 7, 3.2, 3.3], ["M5", 5, 8, 4.7, 4.2],
  ["M6", 6, 10, 5.2, 5], ["M8", 8, 13, 6.8, 6.8], ["M10", 10, 16, 8.4, 8.5], ["M12", 12, 18, 10.8, 10.2], ["M16", 16, 24, 14.8, 14],
];

const nutItems: LibraryItem[] = ISO_4032.map(([size, , s, m, tap]) => ({
  config: size,
  choice: { Size: size },
  vars: { across_flats: `${s} mm`, nut_height: `${m} mm`, bore: `${tap} mm` },
  designation: `ISO 4032 ${size}`,
  description: `Hexagon nut ${size}, ${s} mm across flats, ${m} mm high, steel class 8`,
}));
nutItems.sort((a, b) => (a.config === "M3" ? -1 : b.config === "M3" ? 1 : 0));

export const NUT_FAMILY: LibraryFamily = {
  id: "iso4032",
  name: "Hex nut",
  category: "fasteners",
  standard: "ISO 4032",
  summary: "Hexagon nuts M2 to M16 with chamfered faces.",
  source: "ISO 4032:2012 (s, m); the bore is the tap drill (ISO 261), threads cosmetic.",
  keywords: ["nut", "hex nut", "iso 4032", "din 934", "m3", "fastener"],
  frame: "Axis Z on the origin, from z = 0 to z = m.",
  material: "Steel",
  pickers: ["Size"],
  variants: [{
    key: "nut", tabName: "ISO 4032 hex nut", partName: "ISO 4032 hex nut", variables: { ...nutItems[0].vars }, items: nutItems,
    features: [{ kind: "script", key: "body", name: "Nut", source: NUT_BODY, values: { across_flats: "across_flats", nut_height: "nut_height", bore: "bore" }, operation: "new" }],
  }],
  defaultItem: "nut/M3",
  params: NUT_PARAMS,
};

// ------------------------------------------------------------------ washers

const WASHER_PARAMS: ScriptParam[] = [len("d1", "Inside diameter d1", "3.2 mm"), len("d2", "Outside diameter d2", "7 mm"), len("thickness", "Thickness h", "0.5 mm")];
const WASHER_BODY = source(WASHER_PARAMS, "return ring(p.d1 / 2, p.d2 / 2, p.thickness);", RING);

/** [size, d1, d2, h]. */
export const ISO_7089: [string, number, number, number][] = [
  ["M2", 2.2, 5, 0.3], ["M2.5", 2.7, 6, 0.5], ["M3", 3.2, 7, 0.5], ["M4", 4.3, 9, 0.8], ["M5", 5.3, 10, 1], ["M6", 6.4, 12, 1.6], ["M8", 8.4, 16, 1.6],
  ["M10", 10.5, 20, 2], ["M12", 13, 24, 2.5], ["M16", 17, 30, 3],
];
const washerItems: LibraryItem[] = ISO_7089.map(([size, d1, d2, h]) => ({
  config: size,
  choice: { Size: size },
  vars: { d1: `${d1} mm`, d2: `${d2} mm`, thickness: `${h} mm` },
  designation: `ISO 7089 ${size}`,
  description: `Plain washer for ${size}, ${d1}×${d2}×${h} mm, steel 200 HV`,
}));
washerItems.sort((a, b) => (a.config === "M3" ? -1 : b.config === "M3" ? 1 : 0));

export const WASHER_FAMILY: LibraryFamily = {
  id: "iso7089",
  name: "Washer",
  category: "fasteners",
  standard: "ISO 7089",
  summary: "Plain washers, normal series, M2 to M16.",
  source: "ISO 7089:2000 (d1, d2, h).",
  keywords: ["washer", "flat washer", "iso 7089", "din 125"],
  frame: "Axis Z on the origin, from z = 0 to z = h.",
  material: "Steel",
  pickers: ["Size"],
  variants: [{
    key: "washer", tabName: "ISO 7089 washer", partName: "ISO 7089 washer", variables: { ...washerItems[0].vars }, items: washerItems,
    features: [{ kind: "script", key: "body", name: "Washer", source: WASHER_BODY, values: { d1: "d1", d2: "d2", thickness: "thickness" }, operation: "new" }],
  }],
  defaultItem: "washer/M3",
  params: WASHER_PARAMS,
};

// ------------------------------------------------------------------ heat-set inserts

const INSERT_PARAMS: ScriptParam[] = [
  len("od", "Knurl outside diameter", "4.6 mm"),
  len("length", "Length", "5.7 mm"),
  len("bore", "Bore (minor diameter)", "2.5 mm"),
  len("root_d", "Knurl root diameter", "4.1 mm"),
  len("lead_d", "Lead-in diameter", "3.9 mm", "The plain end that centres the insert in its hole"),
  len("lead_l", "Lead-in length", "1.1 mm"),
  len("groove_l", "Groove length", "0.8 mm", "Between the two knurled bands"),
  cnt("ridges", "Knurl ridges", "18"),
];

/**
 * A Ruthex/CNC Kitchen-style insert: two knurled bands (straight ridges at
 * the real outside and root diameters; the bands' opposed helix is left
 * out to keep rebuilds light) either side of a groove at the root
 * diameter, and a plain lead-in at the bottom.
 */
const INSERT_BODY = source(INSERT_PARAMS, `
const L = p.length, n = Math.max(6, Math.round(p.ridges));
const ro = p.od / 2, ri = p.root_d / 2;
const star = polygon(Array.from({ length: 2 * n }, (_, i) => {
  const a = (i * Math.PI) / n, rr = i % 2 ? ri : ro;
  return [rr * Math.cos(a), rr * Math.sin(a)];
}));
const lead = Math.min(p.lead_l, L / 3), groove = Math.min(p.groove_l, L / 4);
const band = (L - lead - groove) / 2;
return difference(
  union(
    translate([0, 0, -band], extrude({ height: band }, star)),
    translate([0, 0, -band - groove - 0.01], cylinder({ d: p.root_d, h: groove + 0.02 })),
    translate([0, 0, -2 * band - groove], extrude({ height: band }, star)),
    translate([0, 0, -L], cylinder({ d: p.lead_d, h: lead + 0.01 })),
  ),
  translate([0, 0, -L - 1], cylinder({ d: p.bore, h: L + 2 })),
);
`);

/** [size, knurl od, length, bore (minor Ø), recommended hole Ø in plastic]. */
export const INSERTS: [string, number, number, number, number][] = [
  ["M2×3", 3.6, 3, 1.6, 3.2], ["M2.5×4", 4, 4, 2.05, 3.6], ["M3×3", 4.6, 3, 2.5, 4], ["M3×5.7", 4.6, 5.7, 2.5, 4], ["M4×8.1", 6.3, 8.1, 3.3, 5.6], ["M5×9.5", 7.1, 9.5, 4.2, 6.4],
];
const insertItems: LibraryItem[] = INSERTS.map(([size, od, l, bore, hole]) => ({
  config: size,
  choice: { Size: size },
  vars: {
    od: `${od} mm`, length: `${l} mm`, bore: `${bore} mm`, root_d: `${Math.round((od - 0.5) * 100) / 100} mm`, lead_d: `${Math.round((hole - 0.1) * 100) / 100} mm`,
    lead_l: `${Math.round(l * 0.2 * 100) / 100} mm`, groove_l: `${Math.round(l * 0.14 * 100) / 100} mm`, ridges: od < 4.5 ? "15" : od < 6.5 ? "18" : "24",
  },
  designation: `Heat-set insert ${size}`,
  description: `Threaded brass insert ${size} mm, knurl Ø${od} (root Ø${Math.round((od - 0.5) * 100) / 100}), lead-in Ø${Math.round((hole - 0.1) * 100) / 100}; melt into a Ø${hole} mm hole`,
}));
insertItems.sort((a, b) => (a.config === "M3×5.7" ? -1 : b.config === "M3×5.7" ? 1 : 0));

export const INSERT_FAMILY: LibraryFamily = {
  id: "heat-set-insert",
  name: "Heat-set insert",
  category: "fasteners",
  summary: "Brass threaded inserts for 3D-printed parts, M2 to M5, with the hole size to print.",
  source: "Ruthex RX series and CNC Kitchen insert datasheets.",
  keywords: ["insert", "heat set", "threaded insert", "brass", "ruthex", "3d print"],
  frame: "Axis Z on the origin; the top face is z = 0 and the insert goes down to z = -length.",
  material: "Brass",
  pickers: ["Size"],
  variants: [{
    key: "insert", tabName: "Heat-set insert", partName: "Heat-set insert", variables: { ...insertItems[0].vars }, items: insertItems,
    features: [{ kind: "script", key: "body", name: "Insert", source: INSERT_BODY, values: Object.fromEntries(INSERT_PARAMS.map((p) => [p.key, p.key])), operation: "new" }],
    bores: INSERTS.map(([size, , , bore]) => ({ diameter: bore, role: "tapped" as const, size: size.split("×")[0], family: "iso4762" })),
  }],
  defaultItem: "insert/M3×5.7",
  params: INSERT_PARAMS,
};

// ------------------------------------------------------------------ shoulder bolts (ASME B18.3 & ISO 7379)

export interface ShoulderBoltSpec {
  key: string;
  tabName: string;
  partName: string;
  thread: string;
  threadLabel: string;
  /** Shoulder diameter, head diameter, head height, socket across flats, socket depth, thread OD, thread length (all mm). */
  ds: number;
  dk: number;
  k: number;
  s: number;
  t: number;
  dt: number;
  lt: number;
  lengths: { label: string; mm: number }[];
}

const IN_MM = 25.4;
const r3m = (v: number) => Math.round(v * 1000) / 1000;

export const SHOULDER_BOLTS: ShoulderBoltSpec[] = [
  {
    key: "d250-10-24",
    tabName: "ASME B18.3 Ø1/4\" shoulder bolt (#10-24)",
    partName: "Shoulder bolt Ø1/4\" (#10-24)",
    thread: "#10-24x1.058",
    threadLabel: "#10-24 UNC",
    ds: r3m(0.250 * IN_MM),
    dk: r3m(0.375 * IN_MM),
    k: r3m(0.188 * IN_MM),
    s: r3m(0.125 * IN_MM),
    t: r3m(0.094 * IN_MM),
    dt: r3m(0.190 * IN_MM),
    lt: r3m(0.375 * IN_MM),
    lengths: [
      { label: "0.250\"", mm: r3m(0.250 * IN_MM) },
      { label: "0.3125\"", mm: r3m(0.3125 * IN_MM) },
      { label: "0.375\"", mm: r3m(0.375 * IN_MM) },
      { label: "0.500\"", mm: r3m(0.500 * IN_MM) },
      { label: "0.625\"", mm: r3m(0.625 * IN_MM) },
      { label: "0.750\"", mm: r3m(0.750 * IN_MM) },
      { label: "1.000\"", mm: r3m(1.000 * IN_MM) },
    ],
  },
  {
    key: "d187-8-32",
    tabName: "ASME B18.3 Ø3/16\" shoulder bolt (#8-32)",
    partName: "Shoulder bolt Ø3/16\" (#8-32)",
    thread: "#8-32x0.794",
    threadLabel: "#8-32 UNC",
    ds: r3m(0.1875 * IN_MM),
    dk: r3m(0.3125 * IN_MM),
    k: r3m(0.156 * IN_MM),
    s: r3m(0.09375 * IN_MM),
    t: r3m(0.078 * IN_MM),
    dt: r3m(0.164 * IN_MM),
    lt: r3m(0.250 * IN_MM),
    lengths: [
      { label: "0.250\"", mm: r3m(0.250 * IN_MM) },
      { label: "0.375\"", mm: r3m(0.375 * IN_MM) },
      { label: "0.500\"", mm: r3m(0.500 * IN_MM) },
      { label: "0.750\"", mm: r3m(0.750 * IN_MM) },
    ],
  },
  {
    key: "d312-1-4-20",
    tabName: "ASME B18.3 Ø5/16\" shoulder bolt (1/4-20)",
    partName: "Shoulder bolt Ø5/16\" (1/4-20)",
    thread: "1/4-20x1.27",
    threadLabel: "1/4-20 UNC",
    ds: r3m(0.3125 * IN_MM),
    dk: r3m(0.4375 * IN_MM),
    k: r3m(0.219 * IN_MM),
    s: r3m(0.15625 * IN_MM),
    t: r3m(0.110 * IN_MM),
    dt: r3m(0.250 * IN_MM),
    lt: r3m(0.438 * IN_MM),
    lengths: [
      { label: "0.375\"", mm: r3m(0.375 * IN_MM) },
      { label: "0.500\"", mm: r3m(0.500 * IN_MM) },
      { label: "0.750\"", mm: r3m(0.750 * IN_MM) },
      { label: "1.000\"", mm: r3m(1.000 * IN_MM) },
    ],
  },
  {
    key: "Ø6 (M5)",
    tabName: "ISO 7379 Ø6 shoulder bolt (M5)",
    partName: "ISO 7379 Ø6 (M5)",
    thread: "M5x0.8",
    threadLabel: "M5×0.8",
    ds: 6,
    dk: 10,
    k: 4.5,
    s: 3,
    t: 2.4,
    dt: 5,
    lt: 9.5,
    lengths: [
      { label: "8 mm", mm: 8 },
      { label: "10 mm", mm: 10 },
      { label: "12 mm", mm: 12 },
      { label: "16 mm", mm: 16 },
      { label: "20 mm", mm: 20 },
      { label: "25 mm", mm: 25 },
    ],
  },
  {
    key: "Ø8 (M6)",
    tabName: "ISO 7379 Ø8 shoulder bolt (M6)",
    partName: "ISO 7379 Ø8 (M6)",
    thread: "M6x1",
    threadLabel: "M6×1",
    ds: 8,
    dk: 13,
    k: 5.5,
    s: 4,
    t: 3.3,
    dt: 6,
    lt: 11,
    lengths: [
      { label: "10 mm", mm: 10 },
      { label: "12 mm", mm: 12 },
      { label: "16 mm", mm: 16 },
      { label: "20 mm", mm: 20 },
      { label: "25 mm", mm: 25 },
      { label: "30 mm", mm: 30 },
    ],
  },
];

const SHOULDER_PARAMS: ScriptParam[] = [
  len("shoulder_d", "Shoulder diameter", "6.35 mm"),
  len("shoulder_l", "Shoulder length", "12.7 mm", "Under the head"),
  len("thread_d", "Thread major diameter", "4.826 mm"),
  len("thread_l", "Thread length", "9.525 mm"),
  len("head_d", "Head diameter", "9.525 mm"),
  len("head_h", "Head height", "4.775 mm"),
  len("socket_s", "Socket across flats", "3.175 mm"),
  len("socket_t", "Socket depth", "2.388 mm"),
];

const SHOULDER_SHANK = source(
  SHOULDER_PARAMS.filter((p) => ["shoulder_d", "shoulder_l", "thread_d", "thread_l"].includes(p.key)),
  `return union(
    translate([0, 0, -p.shoulder_l], cylinder({ d: p.shoulder_d, h: p.shoulder_l + 0.5 })),
    translate([0, 0, -p.shoulder_l - p.thread_l], cylinder({ d: p.thread_d, h: p.thread_l + 0.5 })),
  );`,
);

export const SHOULDER_BOLT_FAMILY: LibraryFamily = {
  id: "shoulder-bolt",
  name: "Shoulder bolt",
  category: "fasteners",
  standard: "ASME B18.3 / ISO 7379",
  summary: "Precision stripper / shoulder bolts in inch (#8-32, #10-24, 1/4-20) and metric (ISO 7379 M5, M6), for pivots and Geneva mechanisms.",
  source: "ASME B18.3 precision shoulder screws (McMaster 91259A series) and ISO 7379.",
  keywords: ["shoulder bolt", "shoulder screw", "stripper bolt", "pivot", "10-24", "91259a537", "91259a534", "iso 7379", "fastener"],
  frame: "Axis Z on the origin; the underside of the head is z = 0, the head above it, the precision shoulder down to z = -shoulder_l, and the thread below that.",
  material: "Steel",
  pickers: ["Size", "Shoulder"],
  variants: SHOULDER_BOLTS.map((z) => {
    const sizeLabel = z.partName.replace(/^Shoulder bolt /, "");
    const items: LibraryItem[] = z.lengths.map((l) => ({
      config: `${sizeLabel} × ${l.label}`,
      choice: { Size: sizeLabel, Shoulder: l.label },
      vars: { shoulder_l: `${l.mm} mm` },
      designation: `Shoulder bolt ${sizeLabel} × ${l.label}`,
      description: `Socket shoulder bolt, Ø${z.ds} × ${l.label} shoulder, ${z.threadLabel} thread, alloy steel`,
    }));
    const base = items.find((i) => i.config.includes("0.500\"")) ?? items[0];
    return {
      key: z.key,
      tabName: z.tabName,
      partName: z.partName,
      variables: {
        shoulder_d: `${z.ds} mm`,
        thread_d: `${z.dt} mm`,
        thread_l: `${z.lt} mm`,
        head_d: `${z.dk} mm`,
        head_h: `${z.k} mm`,
        socket_s: `${z.s} mm`,
        socket_t: `${z.t} mm`,
        ...base.vars,
      },
      items: [base, ...items.filter((i) => i !== base)],
      features: [
        { kind: "script", key: "head", name: "Head", source: CAP_HEAD, values: Object.fromEntries(HEAD_PARAMS.map((p) => [p.key, p.key])), operation: "new" },
        { kind: "script", key: "shank", name: "Shoulder & thread", source: SHOULDER_SHANK, values: { shoulder_d: "shoulder_d", shoulder_l: "shoulder_l", thread_d: "thread_d", thread_l: "thread_l" }, operation: "add" },
      ],
    };
  }),
  defaultItem: "d250-10-24/Ø1/4\" (#10-24) × 0.500\"",
  params: SHOULDER_PARAMS,
};

// ------------------------------------------------------------------ shim washers (ASME shoulder shims & DIN 988)

export const SHIM_SIZES: { config: string; size: string; thick: string; d1: number; d2: number; h: number }[] = [
  { config: "Ø1/4\" × .015\"", size: "Ø1/4\" (6.35 mm)", thick: ".015\" (0.381 mm)", d1: r3m(0.256 * IN_MM), d2: r3m(0.375 * IN_MM), h: r3m(0.015 * IN_MM) },
  { config: "Ø1/4\" × .030\"", size: "Ø1/4\" (6.35 mm)", thick: ".030\" (0.762 mm)", d1: r3m(0.256 * IN_MM), d2: r3m(0.375 * IN_MM), h: r3m(0.030 * IN_MM) },
  { config: "Ø1/4\" × .060\"", size: "Ø1/4\" (6.35 mm)", thick: ".060\" (1.524 mm)", d1: r3m(0.256 * IN_MM), d2: r3m(0.375 * IN_MM), h: r3m(0.060 * IN_MM) },
  { config: "Ø3/16\" × .030\"", size: "Ø3/16\" (4.76 mm)", thick: ".030\" (0.762 mm)", d1: r3m(0.193 * IN_MM), d2: r3m(0.312 * IN_MM), h: r3m(0.030 * IN_MM) },
  { config: "Ø5/16\" × .030\"", size: "Ø5/16\" (7.94 mm)", thick: ".030\" (0.762 mm)", d1: r3m(0.318 * IN_MM), d2: r3m(0.438 * IN_MM), h: r3m(0.030 * IN_MM) },
  { config: "Ø6 × 0.5", size: "Ø6 mm", thick: "0.5 mm", d1: 6.1, d2: 12, h: 0.5 },
  { config: "Ø8 × 0.5", size: "Ø8 mm", thick: "0.5 mm", d1: 8.1, d2: 14, h: 0.5 },
];

const shimItems: LibraryItem[] = SHIM_SIZES.map((s) => ({
  config: s.config,
  choice: { Bore: s.size, Thickness: s.thick },
  vars: { d1: `${s.d1} mm`, d2: `${s.d2} mm`, thickness: `${s.h} mm` },
  designation: `Shim ${s.config}`,
  description: `Precision shoulder bolt / shaft shim ${s.config} (ID ${s.d1} × OD ${s.d2} × ${s.h} mm), 18-8 stainless`,
}));
const shimDefault = shimItems.find((i) => i.config === "Ø1/4\" × .030\"")!;

export const SHIM_FAMILY: LibraryFamily = {
  id: "shim-washer",
  name: "Shim washer",
  category: "fasteners",
  standard: "ASME / DIN 988",
  summary: "Precision thin shim washers for shoulder bolts and shafts (.015\"/.030\"/.060\" and DIN 988 metric).",
  source: "McMaster-Carr 94773A shoulder bolt shims and DIN 988 metric shims.",
  keywords: ["shim", "spacer washer", "shoulder bolt shim", "94773a741", "din 988", ".030", "fastener"],
  frame: "Axis Z on the origin, from z = 0 to z = thickness.",
  material: "Stainless steel 304",
  pickers: ["Bore", "Thickness"],
  variants: [{
    key: "shim",
    tabName: "Shim washer",
    partName: "Shim washer",
    variables: { ...shimDefault.vars },
    items: [shimDefault, ...shimItems.filter((i) => i !== shimDefault)],
    features: [{ kind: "script", key: "body", name: "Shim", source: WASHER_BODY, values: { d1: "d1", d2: "d2", thickness: "thickness" }, operation: "new" }],
  }],
  defaultItem: "shim/Ø1/4\" × .030\"",
  params: WASHER_PARAMS,
  custom: {
    label: "Any shim size",
    fields: [
      { key: "d1", label: "Inside diameter", unit: "mm", default: r3m(0.256 * IN_MM), min: 1.5, max: 60, step: 0.1 },
      { key: "d2", label: "Outside diameter", unit: "mm", default: r3m(0.375 * IN_MM), min: 3, max: 90, step: 0.1 },
      { key: "h", label: "Thickness", unit: "mm", default: r3m(0.030 * IN_MM), min: 0.05, max: 5, step: 0.05 },
    ],
    make: (v) => ({
      variant: "shim",
      item: {
        config: `Ø${num(v.d1)} × ${num(v.h)}`,
        choice: { Bore: `Ø${num(v.d1)} mm`, Thickness: `${num(v.h)} mm` },
        vars: { d1: `${v.d1} mm`, d2: `${Math.max(v.d2, v.d1 + 1)} mm`, thickness: `${v.h} mm` },
        designation: `Shim Ø${num(v.d1)}×${num(v.d2)}×${num(v.h)}`,
        description: `Custom shim washer ID ${num(v.d1)} × OD ${num(v.d2)} × ${num(v.h)} mm`,
      },
    }),
  },
};

// ------------------------------------------------------------------ ASME B18.3 82° hex flat head screws

export const ASME_FLAT82: { size: string; d: number; dk: number; k: number; s: number; t: number; lengths: { label: string; mm: number }[] }[] = [
  {
    size: "#10-24",
    d: r3m(0.190 * IN_MM),
    dk: r3m(0.385 * IN_MM),
    k: r3m(0.112 * IN_MM),
    s: r3m(0.125 * IN_MM),
    t: r3m(0.078 * IN_MM),
    lengths: [
      { label: "3/8\"", mm: r3m(0.375 * IN_MM) },
      { label: "1/2\"", mm: r3m(0.500 * IN_MM) },
      { label: "5/8\"", mm: r3m(0.625 * IN_MM) },
      { label: "3/4\"", mm: r3m(0.750 * IN_MM) },
      { label: "1\"", mm: r3m(1.000 * IN_MM) },
    ],
  },
  {
    size: "1/4-20",
    d: r3m(0.250 * IN_MM),
    dk: r3m(0.500 * IN_MM),
    k: r3m(0.144 * IN_MM),
    s: r3m(0.15625 * IN_MM),
    t: r3m(0.094 * IN_MM),
    lengths: [
      { label: "3/8\"", mm: r3m(0.375 * IN_MM) },
      { label: "1/2\"", mm: r3m(0.500 * IN_MM) },
      { label: "5/8\"", mm: r3m(0.625 * IN_MM) },
      { label: "3/4\"", mm: r3m(0.750 * IN_MM) },
      { label: "1\"", mm: r3m(1.000 * IN_MM) },
    ],
  },
];

export const ASME_FLAT82_FAMILY: LibraryFamily = {
  id: "asme-flat82",
  name: "Imperial flat head screw (82°)",
  category: "fasteners",
  standard: "ASME B18.3",
  summary: "Hexagon socket 82° flat head countersunk screws (#10-24, 1/4-20) in standard inch lengths.",
  source: "ASME B18.3 82° flat countersunk head cap screws (McMaster 92210A series).",
  keywords: ["flat head", "countersunk", "82", "1/4-20", "10-24", "asme b18.3", "92210a537", "fastener"],
  frame: "Axis Z on the origin; the top of the head is z = 0 (flush with the countersunk face), the shank down to z = -length (overall length).",
  material: "Stainless steel 304",
  pickers: ["Size", "Length"],
  variants: ASME_FLAT82.map((z) => {
    const items: LibraryItem[] = z.lengths.map((l) => ({
      config: `${z.size}×${l.label}`,
      choice: { Size: z.size, Length: l.label },
      vars: { length: `${l.mm} mm` },
      designation: `ASME B18.3 ${z.size}×${l.label}`,
      description: `82° hex flat head screw ${z.size} × ${l.label} (${l.mm} mm overall), 18-8 stainless`,
    }));
    const base = items.find((i) => i.config.endsWith("1/2\"")) ?? items[0];
    return {
      key: z.size.replace("/", "-"),
      tabName: `ASME B18.3 ${z.size} flat head screw`,
      partName: `ASME B18.3 ${z.size}`,
      variables: { d: `${z.d} mm`, head_d: `${z.dk} mm`, head_h: `${z.k} mm`, socket_s: `${z.s} mm`, socket_t: `${z.t} mm`, ...base.vars },
      items: [base, ...items.filter((i) => i !== base)],
      features: [
        { kind: "script", key: "head", name: "Head", source: FLAT_HEAD, values: Object.fromEntries(HEAD_PARAMS.map((p) => [p.key, p.key])), operation: "new" },
        { kind: "script", key: "shank", name: "Shank", source: FLAT_SHANK, values: { d: "d", length: "length", head_h: "head_h" }, operation: "add" },
      ],
    };
  }),
  defaultItem: "1-4-20/1/4-20×1/2\"",
  params: SCREW_PARAMS,
};
