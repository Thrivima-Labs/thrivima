/**
 * Bearings: deep-groove ball bearings (6xx, 60xx, 62xx, 68xx, 69xx and the
 * 68x miniatures), flanged ball bearings (F6xx) and linear ball bushings
 * (LMxUU).
 *
 * Sources:
 * - Boundary dimensions d × D × B: ISO 15:2017 (radial bearings), as listed
 *   in the SKF and NSK rolling bearing catalogues.
 * - Flanged miniatures (flange Ø and thickness): NSK/NMB miniature flanged
 *   bearing tables.
 * - LMxUU (dr, D, L, B, D1, W): THK/Misumi LM linear bushing catalogue.
 */
import type { ScriptParam } from "../csg";
import { len, RING, source } from "../recipe";
import type { LibraryFamily, LibraryItem, LibraryVariant } from "../types";

const BALL_PARAMS: ScriptParam[] = [
  len("bore", "Bore d", "8 mm"),
  len("od", "Outside diameter D", "22 mm"),
  len("width", "Width B", "7 mm"),
  len("seal_depth", "Seal recess depth", "0.4 mm"),
  len("flange_d", "Flange diameter", "0 mm", "0: no flange"),
  len("flange_t", "Flange thickness", "0 mm"),
];

/** Rings and seals as one solid; seals sit 0.4 mm below both faces, between the races. */
const BALL_BODY = source(BALL_PARAMS, `
const d = p.bore, D = p.od, B = p.width;
const body = [ring(d / 2, D / 2, B)];
if (p.flange_d > D && p.flange_t > 0) body.push(ring(D / 2 - 0.5, p.flange_d / 2, p.flange_t));
const si = (d + 0.3 * (D - d)) / 2, so = (D - 0.15 * (D - d)) / 2;
const s = p.seal_depth;
if (s <= 0) return union(body);
return difference(union(body),
  translate([0, 0, -1], ring(si, so, s + 1)),
  translate([0, 0, B - s], ring(si, so, s + 1)));
`, RING);

/** [designation, d, D, B] per ISO 15. */
const DEEP_GROOVE: [string, number, number, number][] = [
  ["623", 3, 10, 4], ["624", 4, 13, 5], ["625", 5, 16, 5], ["626", 6, 19, 6], ["607", 7, 19, 6], ["608", 8, 22, 7], ["609", 9, 24, 7],
  ["685", 5, 11, 5], ["688", 8, 16, 5], ["689", 9, 17, 5],
  ["6000", 10, 26, 8], ["6001", 12, 28, 8], ["6002", 15, 32, 9], ["6003", 17, 35, 10], ["6004", 20, 42, 12], ["6005", 25, 47, 12],
  ["6200", 10, 30, 9], ["6201", 12, 32, 10], ["6202", 15, 35, 11], ["6203", 17, 40, 12], ["6204", 20, 47, 14],
  ["6800", 10, 19, 5], ["6801", 12, 21, 5], ["6802", 15, 24, 5], ["6803", 17, 26, 5], ["6804", 20, 32, 7], ["6805", 25, 37, 7],
  ["6806", 30, 42, 7], ["6807", 35, 47, 7], ["6808", 40, 52, 7],
  ["6900", 10, 22, 6], ["6901", 12, 24, 6], ["6902", 15, 28, 7], ["6903", 17, 30, 7], ["6904", 20, 37, 9], ["6905", 25, 42, 9],
];

/** [designation, d, D, B, flange Ø, flange thickness]. */
const FLANGED: [string, number, number, number, number, number][] = [
  ["F623", 3, 10, 4, 11.5, 1], ["F624", 4, 13, 5, 15, 1], ["F625", 5, 16, 5, 18, 1], ["F688", 8, 16, 5, 18, 1.1], ["F608", 8, 22, 7, 25, 1.5],
];

/** Browsing groups: miniature 6xx and 68x, the 60xx/62xx/68xx/69xx series, flanged F6xx. */
const series = (n: string) => (/^F/.test(n) ? "Flanged F6xx" : n.length === 3 ? (n.startsWith("68") ? "68x miniature" : "6xx miniature") : `${n.slice(0, 2)}xx`);

function ballItem(n: string, d: number, D: number, B: number, flange?: [number, number]): LibraryItem {
  const shield = flange ? "ZZ" : "-2RS";
  return {
    config: n,
    choice: { Series: series(n), Size: `${n} (${d}×${D}×${B})` },
    vars: { bore: `${d} mm`, od: `${D} mm`, width: `${B} mm`, flange_d: `${flange?.[0] ?? 0} mm`, flange_t: `${flange?.[1] ?? 0} mm` },
    designation: `${n}${shield}`,
    description: `${flange ? "Flanged deep-groove" : "Deep-groove"} ball bearing ${d}×${D}×${B} mm${flange ? `, flange Ø${flange[0]} × ${flange[1]}` : ""}, ${flange ? "metal shields" : "rubber seals"}`,
  };
}

const ballVariant = (key: string, tabName: string, items: LibraryItem[]): LibraryVariant => ({
  key,
  tabName,
  partName: tabName,
  variables: { seal_depth: "0.4 mm", ...items[0].vars },
  items,
  features: [{ kind: "script", key: "body", name: "Bearing", source: BALL_BODY, values: Object.fromEntries(BALL_PARAMS.map((p) => [p.key, p.key])), operation: "new" }],
});

const deep = DEEP_GROOVE.map(([n, d, D, B]) => ballItem(n, d, D, B));
// 608 first: the base configuration is the one people reach for.
deep.sort((a, b) => (a.config === "608" ? -1 : b.config === "608" ? 1 : 0));

export const BALL_BEARING_FAMILY: LibraryFamily = {
  id: "ball-bearing",
  name: "Ball bearing",
  category: "bearings",
  standard: "ISO 15",
  summary: "Deep-groove ball bearings (623 to 6905, including 608, 625, 688, 6001 and 6807) and flanged miniatures (F608, F625, F688).",
  source: "ISO 15:2017 boundary dimensions as listed in the SKF and NSK catalogues; flanged sizes from NSK/NMB miniature tables.",
  keywords: ["bearing", "ball", "608", "625", "688", "6807", "6001", "skateboard", "2rs", "zz", "flange", "f608", "deep groove"],
  frame: "Axis Z on the origin; faces at z = 0 and z = B; a flange, when present, at z = 0.",
  material: "Steel",
  pickers: ["Series", "Size"],
  variants: [
    ballVariant("deep-groove", "Deep-groove ball bearing", deep),
    ballVariant("flanged", "Flanged ball bearing", FLANGED.map(([n, d, D, B, fd, ft]) => ballItem(n, d, D, B, [fd, ft]))),
  ],
  defaultItem: "deep-groove/608",
  params: BALL_PARAMS,
};

// ------------------------------------------------------------------ linear bushings

const LM_PARAMS: ScriptParam[] = [
  len("bore", "Shaft diameter dr", "8 mm"),
  len("od", "Outside diameter D", "15 mm"),
  len("length", "Length L", "24 mm"),
  len("groove_span", "Retaining-ring span B", "17.5 mm"),
  len("groove_d", "Groove diameter D1", "14.3 mm"),
  len("groove_w", "Groove width W", "1.1 mm"),
];

const LM_BODY = source(LM_PARAMS, `
const z1 = (p.length - p.groove_span) / 2, z2 = (p.length + p.groove_span) / 2 - p.groove_w;
return difference(
  ring(p.bore / 2, p.od / 2, p.length),
  translate([0, 0, z1], ring(p.groove_d / 2, p.od / 2 + 1, p.groove_w)),
  translate([0, 0, z2], ring(p.groove_d / 2, p.od / 2 + 1, p.groove_w)),
);
`, RING);

const LMS: [string, number, number, number, number, number, number][] = [
  ["LM6UU", 6, 12, 19, 13.5, 11.5, 1.1], ["LM8UU", 8, 15, 24, 17.5, 14.3, 1.1], ["LM10UU", 10, 19, 29, 22, 18, 1.3],
  ["LM12UU", 12, 21, 30, 23, 20, 1.3], ["LM16UU", 16, 28, 37, 26.5, 27, 1.6],
];

const lmItems: LibraryItem[] = LMS.map(([n, dr, D, L, B, D1, W]) => ({
  config: n,
  choice: { Size: `${n} (Ø${dr} shaft)` },
  vars: { bore: `${dr} mm`, od: `${D} mm`, length: `${L} mm`, groove_span: `${B} mm`, groove_d: `${D1} mm`, groove_w: `${W} mm` },
  designation: n,
  description: `Linear ball bushing for a Ø${dr} mm shaft, Ø${D} × ${L} mm`,
}));
lmItems.sort((a, b) => (a.config === "LM8UU" ? -1 : b.config === "LM8UU" ? 1 : 0));

export const LINEAR_BEARING_FAMILY: LibraryFamily = {
  id: "linear-bearing",
  name: "Linear bearing",
  category: "bearings",
  standard: "LM series",
  summary: "Linear ball bushings LM6UU to LM16UU with retaining-ring grooves, for 3D printer and CNC rods.",
  source: "THK and Misumi LM linear bushing catalogue dimensions.",
  keywords: ["linear", "bushing", "lm8uu", "lm6uu", "lm10uu", "lm12uu", "rod", "3d printer"],
  frame: "Axis Z on the origin, from z = 0 to z = L.",
  material: "Steel",
  pickers: ["Size"],
  variants: [{
    key: "lm", tabName: "Linear ball bushing", partName: "Linear ball bushing", variables: { ...lmItems[0].vars }, items: lmItems,
    features: [{ kind: "script", key: "body", name: "Bushing", source: LM_BODY, values: Object.fromEntries(LM_PARAMS.map((p) => [p.key, p.key])), operation: "new" }],
  }],
  defaultItem: "lm/LM8UU",
  params: LM_PARAMS,
};
