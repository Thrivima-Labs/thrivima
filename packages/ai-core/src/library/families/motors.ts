/**
 * Stepper motors (NEMA 14, 17, 23) and servos (Feetech STS3215, TowerPro
 * MG996R and SG90).
 *
 * Sources:
 * - NEMA frame sizes: NEMA ICS 16-2001 (flange size, pilot, hole pattern).
 *   Body lengths, shafts, D-flats and masses: StepperOnline 14HS, 17HS and
 *   23HS datasheets and Oriental Motor PKP series drawings.
 * - STS3215: Feetech's STS3215_03a.step, measured with GraphiCAD's own STEP
 *   import (case 45.4 × 24.8 × 28.8 mm, covers, connector pins, the Ø1.5
 *   screw pilots top and bottom, the output 12.5 mm from the case centre),
 *   and the SO-101 assembly's metal horns (Ø19.2, 4 × M3 on Ø14).
 * - MG996R and SG90: TowerPro datasheets (case, ear spacing, output position).
 */
import type { ScriptParam } from "../csg";
import { CHAMFERED_SQUARE, len, source } from "../recipe";
import type { ParamValue } from "../../types";
import { pc, pe, pt, type BoreThread, type FeatureSpec, type HoleThread, type LibraryFamily, type LibraryItem, type LibraryVariant } from "../types";

// ------------------------------------------------------------------ NEMA steppers

const NEMA_PARAMS: ScriptParam[] = [
  len("body_w", "Body width", "42.3 mm"),
  len("body_l", "Body length", "48 mm"),
  len("chamfer", "Corner chamfer", "4 mm"),
  len("flange_t", "Flange thickness", "0 mm", "0: no separate flange (NEMA 14 and 17)"),
  len("body_chamfer", "Body corner chamfer behind the flange", "4 mm"),
  len("pilot_d", "Pilot diameter", "22 mm"),
  len("pilot_h", "Pilot height", "2 mm"),
  len("shaft_d", "Shaft diameter", "5 mm"),
  len("shaft_l", "Shaft length", "24 mm", "From the mounting face"),
  len("flat_depth", "D-flat depth", "0.5 mm"),
  len("flat_l", "D-flat length", "15 mm"),
  len("conn_w", "Connector width", "16 mm"),
  len("conn_h", "Connector height", "8 mm"),
  len("conn_d", "Connector depth", "4 mm"),
];

const NEMA_BODY = source(NEMA_PARAMS, `
const fl = Math.min(p.flange_t, p.body_l);
const body = fl > 0
  ? [translate([0, 0, -fl], extrude({ height: fl }, chamferedSquare(p.body_w, p.chamfer))),
     translate([0, 0, -p.body_l], extrude({ height: p.body_l - fl }, chamferedSquare(p.body_w, p.body_chamfer)))]
  : [translate([0, 0, -p.body_l], extrude({ height: p.body_l }, chamferedSquare(p.body_w, p.chamfer)))];
const r = p.shaft_d / 2;
const shaft = difference(
  cylinder({ d: p.shaft_d, h: p.shaft_l }),
  translate([r - p.flat_depth, -p.shaft_d, p.shaft_l - p.flat_l], cube([p.shaft_d, 2 * p.shaft_d, p.flat_l + 1])),
);
// The connector sits on the -Y side near the back; it reaches 1 mm into the body so the part is one solid.
const conn = translate([-p.conn_w / 2, -p.body_w / 2 - p.conn_d, -p.body_l + 2], cube([p.conn_w, p.conn_d + 1, p.conn_h]));
return union(body, cylinder({ d: p.pilot_d, h: p.pilot_h }), shaft, conn);
`, CHAMFERED_SQUARE);

interface NemaSpec {
  key: string; label: string; w: number; chamfer: number; flangeT: number; bodyChamfer: number; pitch: number;
  pilotD: number; pilotH: number; shaftD: number; shaftL: number; flatL: number; conn: [number, number, number];
  holes: { type: "tapped"; size: string; depth: number } | { type: "drilled"; diameter: number; depth: number };
  lengths: [number, number][]; // [mm, kg]
}

const NEMAS: NemaSpec[] = [
  {
    key: "nema14", label: "NEMA 14", w: 35.2, chamfer: 3, flangeT: 0, bodyChamfer: 3, pitch: 26, pilotD: 22, pilotH: 2, shaftD: 5, shaftL: 24, flatL: 15,
    conn: [16, 8, 4], holes: { type: "tapped", size: "M3", depth: 3.5 }, lengths: [[28, 0.15], [34, 0.18], [42, 0.24]],
  },
  {
    key: "nema17", label: "NEMA 17", w: 42.3, chamfer: 4, flangeT: 0, bodyChamfer: 4, pitch: 31, pilotD: 22, pilotH: 2, shaftD: 5, shaftL: 24, flatL: 15,
    conn: [16, 8, 4], holes: { type: "tapped", size: "M3", depth: 4.5 }, lengths: [[34, 0.23], [40, 0.28], [48, 0.36], [60, 0.5]],
  },
  {
    key: "nema23", label: "NEMA 23", w: 56.4, chamfer: 3, flangeT: 5, bodyChamfer: 14, pitch: 47.14, pilotD: 38.1, pilotH: 1.6, shaftD: 6.35, shaftL: 21, flatL: 15,
    conn: [12, 10, 6], holes: { type: "drilled", diameter: 5.1, depth: 5 }, lengths: [[41, 0.45], [56, 0.7], [76, 1.0]],
  },
];

function nemaVariant(n: NemaSpec): LibraryVariant {
  const base = n.lengths[Math.min(2, n.lengths.length - 1)][0];
  const variables: Record<string, string> = {
    body_w: `${n.w} mm`, body_l: `${base} mm`, chamfer: `${n.chamfer} mm`, flange_t: `${n.flangeT} mm`, body_chamfer: `${n.bodyChamfer} mm`,
    pilot_d: `${n.pilotD} mm`, pilot_h: `${n.pilotH} mm`, shaft_d: `${n.shaftD} mm`, shaft_l: `${n.shaftL} mm`, flat_depth: "0.5 mm", flat_l: `${n.flatL} mm`,
    conn_w: `${n.conn[0]} mm`, conn_h: `${n.conn[1]} mm`, conn_d: `${n.conn[2]} mm`, hole_depth: `${n.holes.depth} mm`,
  };
  const h = n.pitch / 2;
  const hole: Record<string, ParamValue> = n.holes.type === "tapped"
    ? { type: pc("tapped"), standard: pc("iso"), size: pt(n.holes.size), end: pc("blind"), depth: pe("hole_depth"), thread_depth: pe("hole_depth"), thread_class: pt("6H"), thread_representation: pc("cosmetic") }
    : { type: pc("drilled"), diameter: pe(`${n.holes.diameter} mm`), end: pc("blind"), depth: pe("hole_depth"), tip_angle: pe("180 deg") };
  const items: LibraryItem[] = n.lengths.map(([l, kg]) => ({
    config: `${l} mm`,
    choice: { Size: n.label, Length: `${l} mm` },
    vars: { body_l: `${l} mm` },
    designation: `${n.label} stepper motor (${l} mm)`,
    description: `${n.label} hybrid stepper, ${n.w} mm square, ${l} mm body, Ø${n.shaftD} mm shaft with D-flat, ${n.holes.type === "tapped" ? `4× ${n.holes.size} tapped` : `4× Ø${n.holes.diameter}`} on ${n.pitch} mm`,
    mass: kg,
  }));
  return {
    key: n.key,
    tabName: `${n.label} stepper motor`,
    partName: `${n.label} stepper motor`,
    variables,
    items,
    features: [
      { kind: "script", key: "body", name: "Motor body", source: NEMA_BODY, values: Object.fromEntries(NEMA_PARAMS.map((p) => [p.key, p.key])), operation: "new" },
      { kind: "points", key: "holepts", name: "Mounting hole centres", plane: "plane:top", points: [[h, h], [-h, h], [-h, -h], [h, -h]] },
      { kind: "hole", key: "holes", name: "Mounting holes", sketch: "holepts", params: { style: pc("simple"), ...hole } },
    ],
  };
}

export const NEMA_FAMILY: LibraryFamily = {
  id: "nema-stepper",
  name: "NEMA stepper motor",
  category: "motors",
  standard: "NEMA ICS 16",
  summary: "Hybrid stepper motors in NEMA 14, 17 and 23 frames, with D-flat shafts, pilot bosses, mounting holes and a connector.",
  source: "NEMA ICS 16-2001 frame dimensions; lengths, shafts and masses from StepperOnline 14HS/17HS/23HS and Oriental Motor PKP datasheets.",
  keywords: ["stepper", "motor", "nema", "17hs", "nema17", "nema 17", "nema14", "nema23", "3d printer", "cnc", "robot"],
  frame: "Mounting face on the XY plane at z = 0, shaft along +Z on the origin, body towards -Z, connector on the -Y side, D-flat facing +X.",
  pickers: ["Size", "Length"],
  variants: NEMAS.map(nemaVariant),
  defaultItem: "nema17/48 mm",
  params: NEMA_PARAMS,
};

// ------------------------------------------------------------------ servos

const SERVO_PARAMS: ScriptParam[] = [
  len("case_l", "Case length", "40.7 mm"),
  len("case_w", "Case width", "19.7 mm"),
  len("case_h", "Case height", "37.2 mm", "Below the top face at z = 0"),
  len("out_x", "Output offset", "10.15 mm", "From the case centre to the output axis, along X"),
  len("corner_r", "Back corner radius", "0 mm", "The vertical edges at the case's back end"),
  len("ear_l", "Length over the ears", "54 mm"),
  len("ear_t", "Ear thickness", "2.5 mm"),
  len("ear_z", "Ear top", "-8.2 mm", "Height of the ears' top face"),
  len("ear_hole_d", "Ear hole diameter", "4.4 mm"),
  len("ear_hole_x", "Ear hole spacing along X", "49.5 mm"),
  len("ear_hole_y", "Ear hole spacing along Y", "10 mm", "0: one hole per ear"),
  len("top_cap_h", "Top cover height", "0 mm", "The raised cover over the back of the case; 0: none"),
  len("top_cap_end", "Top cover front end", "0 mm", "X of its front edge"),
  len("top_cap_r", "Top cover clearance radius", "0 mm", "Its front is cut round the output axis"),
  len("top_cap2_h", "Top ridge height", "0 mm", "A second step on the cover; 0: none"),
  len("top_cap2_w", "Top ridge width", "0 mm"),
  len("top_cap2_back", "Top ridge inset from the back", "0 mm"),
  len("top_cap2_r", "Top ridge clearance radius", "0 mm"),
  len("base_h", "Bottom cover height", "0 mm", "Below the case's bottom face; 0: none"),
  len("base_end", "Bottom cover front end", "0 mm", "X of its front edge"),
  len("foot_x0", "Bottom pad start", "0 mm", "Pads round the front bottom screw holes, from X"),
  len("foot_x1", "Bottom pad end", "0 mm", "to X; equal: none"),
  len("foot_y", "Bottom pad inner edge", "0 mm", "|Y| from which the pads reach the case side"),
  len("conn_x0", "Connector block start", "0 mm"),
  len("conn_x1", "Connector block end", "0 mm", "Equal to the start: none"),
  len("conn_w", "Connector block width", "0 mm"),
  len("conn_h", "Connector block height", "0 mm", "Below the bottom cover"),
  len("pin_x", "Pin row X", "0 mm"),
  len("pin_d", "Pin diameter", "0 mm", "0: no pins"),
  len("pin_l", "Pin length", "0 mm", "Below the case's bottom face"),
  len("pin_y0", "First pin |Y|", "0 mm"),
  len("pin_pitch", "Pin pitch", "0 mm"),
  len("pin_n", "Pins each side", "0 mm"),
  len("tower_d", "Output tower diameter", "13 mm"),
  len("tower_h", "Output tower height", "1.8 mm"),
  len("horn_d", "Horn diameter", "0 mm", "0: no horn"),
  len("horn_t", "Horn thickness", "2.5 mm"),
  len("horn_bc", "Horn bolt circle", "14 mm"),
  len("horn_hole_d", "Horn hole diameter", "2.5 mm", "The tap drill of the horn's thread"),
  len("horn_hole_a", "Horn hole angle", "45 mm", "Of the first hole from +X, degrees"),
  len("spline_d", "Output spline diameter", "5.8 mm"),
  len("spline_h", "Output spline height", "3.9 mm", "Above the horn, or the tower without one"),
  len("spline_bore", "Spline screw hole diameter", "0 mm"),
  len("idler_d", "Idler horn diameter", "0 mm", "On the back face; 0: none"),
  len("idler_t", "Idler horn thickness", "2.1 mm"),
  len("idler_gap", "Idler horn gap", "1.2 mm", "Between the case's bottom face and the idler horn"),
  len("idler_hub_d", "Idler hub diameter", "6 mm"),
  len("idler_boss_d", "Idler boss diameter", "6 mm"),
  len("idler_boss_h", "Idler boss height", "0.6 mm"),
  len("idler_hole_d", "Idler centre hole diameter", "2.5 mm"),
];

/**
 * A servo in its output frame. Units are mm; `horn_hole_a` is degrees (it
 * is declared as a length so the old variable style keeps working).
 */
const SERVO_BODY = source(SERVO_PARAMS, `
const cx = -p.out_x, x0 = cx - p.case_l / 2, x1 = cx + p.case_l / 2, hw = p.case_w / 2;
const box = (ax, bx, ay, by, az, bz) => translate([ax, ay, az], cube([bx - ax, by - ay, bz - az]));
const r = Math.min(p.corner_r, hw, p.case_l / 2);
// The case's outline (back corners rounded) from z0, h high.
const plan = (z0, h) => {
  if (!(r > 0)) return box(x0, x1, -hw, hw, z0, z0 + h);
  const corner = (sy) => difference(
    box(x0 - 1, x0 + r, sy > 0 ? hw - r : -hw - 1, sy > 0 ? hw + 1 : -hw + r, z0 - 1, z0 + h + 1),
    translate([x0 + r, sy * (hw - r), z0 - 2], cylinder({ r: r, h: h + 4 })),
  );
  return difference(box(x0, x1, -hw, hw, z0, z0 + h), corner(1), corner(-1));
};
const round = (rr, z0, h) => translate([0, 0, z0 - 1], cylinder({ r: rr, h: h + 2 }));
const parts = [plan(-p.case_h, p.case_h)];
if (p.ear_l > p.case_l) parts.push(translate([cx - p.ear_l / 2, -p.case_w / 2, p.ear_z - p.ear_t], cube([p.ear_l, p.case_w, p.ear_t])));
if (p.top_cap_h > 0) {
  let cap = intersection(plan(-0.01, p.top_cap_h + 0.01), box(x0, Math.min(p.top_cap_end, x1), -hw, hw, -0.01, p.top_cap_h));
  if (p.top_cap_r > 0) cap = difference(cap, round(p.top_cap_r, 0, p.top_cap_h));
  parts.push(cap);
  if (p.top_cap2_h > 0 && p.top_cap2_w > 0) {
    let ridge = box(x0 + p.top_cap2_back, Math.min(p.top_cap_end, x1), -p.top_cap2_w / 2, p.top_cap2_w / 2, p.top_cap_h - 0.01, p.top_cap_h + p.top_cap2_h);
    if (p.top_cap2_r > 0) ridge = difference(ridge, round(p.top_cap2_r, p.top_cap_h, p.top_cap2_h));
    parts.push(ridge);
  }
}
const zb = -p.case_h;
if (p.base_h > 0) parts.push(intersection(plan(zb - p.base_h, p.base_h + 0.01), box(x0, Math.min(p.base_end, x1), -hw, hw, zb - p.base_h, zb + 0.01)));
if (p.base_h > 0 && p.foot_x1 > p.foot_x0) {
  for (const sy of [-1, 1]) parts.push(box(p.foot_x0, p.foot_x1, sy > 0 ? p.foot_y : -hw, sy > 0 ? hw : -p.foot_y, zb - p.base_h, zb + 0.01));
}
if (p.conn_x1 > p.conn_x0 && p.conn_h > 0) parts.push(box(p.conn_x0, p.conn_x1, -p.conn_w / 2, p.conn_w / 2, zb - p.base_h - p.conn_h, zb - p.base_h + 0.01));
if (p.pin_d > 0 && p.pin_l > 0) {
  for (let k = 0; k < Math.round(p.pin_n); k++) for (const sy of [-1, 1]) {
    parts.push(translate([p.pin_x, sy * (p.pin_y0 + k * p.pin_pitch), zb - p.pin_l], cylinder({ d: p.pin_d, h: p.pin_l + 0.01 })));
  }
}
parts.push(translate([0, 0, -0.01], cylinder({ d: p.tower_d, h: p.tower_h + 0.01 })));
const zs = p.tower_h + (p.horn_d > 0 ? p.horn_t : 0);
if (p.horn_d > 0) parts.push(translate([0, 0, p.tower_h - 0.01], cylinder({ d: p.horn_d, h: p.horn_t + 0.01 })));
if (p.spline_h > 0) parts.push(translate([0, 0, zs - 0.01], cylinder({ d: p.spline_d, h: p.spline_h + 0.01 })));
const zi = zb - p.idler_gap;
if (p.idler_d > 0) {
  parts.push(translate([0, 0, zi - 0.01], cylinder({ d: p.idler_hub_d, h: p.idler_gap + 0.02 })));
  parts.push(translate([0, 0, zi - p.idler_t], cylinder({ d: p.idler_d, h: p.idler_t + 0.01 })));
  if (p.idler_boss_h > 0) parts.push(translate([0, 0, zi - p.idler_t - p.idler_boss_h], cylinder({ d: p.idler_boss_d, h: p.idler_boss_h + 0.01 })));
}
const cuts = [];
if (p.ear_l > p.case_l && p.ear_hole_d > 0) {
  const ys = p.ear_hole_y > 0 ? [-p.ear_hole_y / 2, p.ear_hole_y / 2] : [0];
  for (const sx of [-1, 1]) for (const y of ys) {
    cuts.push(translate([cx + (sx * p.ear_hole_x) / 2, y, p.ear_z - p.ear_t - 1], cylinder({ d: p.ear_hole_d, h: p.ear_t + 2 })));
  }
}
// The horn's threaded holes, and the idler's: the same bolt circle on both.
const ring = (z0, h) => [0, 1, 2, 3].map((i) => {
  const a = ((p.horn_hole_a + 90 * i) * Math.PI) / 180, rr = p.horn_bc / 2;
  return translate([rr * Math.cos(a), rr * Math.sin(a), z0 - 1], cylinder({ d: p.horn_hole_d, h: h + 2 }));
});
if (p.horn_d > 0 && p.horn_hole_d > 0) cuts.push(ring(p.tower_h, p.horn_t));
if (p.spline_bore > 0 && p.spline_h > 0) cuts.push(translate([0, 0, zs + 0.3], cylinder({ d: p.spline_bore, h: p.spline_h })));
if (p.idler_d > 0) {
  if (p.horn_hole_d > 0) cuts.push(ring(zi - p.idler_t, p.idler_t));
  const low = zi - p.idler_t - p.idler_boss_h;
  if (p.idler_hole_d > 0) cuts.push(translate([0, 0, low - 1], cylinder({ d: p.idler_hole_d, h: zb - low + 1 })));
}
return cuts.length ? difference(union(parts), cuts) : union(parts);
`);

/** Every servo parameter at zero (or its idle value), so a model sets only what it has. */
const SERVO_ZERO: Record<string, number> = Object.fromEntries(SERVO_PARAMS.map((p) => [p.key, 0]));

interface ServoSpec {
  key: string; label: string; designation: string; description: string; mass: number;
  v: Record<string, number>;
  /** Extra configurations: name, overrides, designation, description. */
  configs?: { config: string; vars: Record<string, number>; designation: string; description: string }[];
  features?: FeatureSpec[];
  bores?: BoreThread[];
  baseConfig?: string;
}

/** Feetech STS3215's case screws: #1 thread-forming screws into Ø1.5 pilots in the plastic case (the SO-101's 1-42 × 3/16" tapping screws). */
const STS_PILOT: HoleThread = { role: "pilot", size: "#1-42", family: "tapping-screw", screw: "#1-42×3/16\"" };
const pilotHole = (key: string, name: string, sketch: string): FeatureSpec => ({
  kind: "hole", key, name, sketch, thread: STS_PILOT,
  params: { style: pc("simple"), type: pc("drilled"), diameter: pe("1.5 mm"), end: pc("blind"), depth: pe("6 mm"), tip_angle: pe("118 deg") },
});

const SERVOS: ServoSpec[] = [
  {
    // Case, covers, pins, the screw-hole pattern and the output axis from Feetech's STS3215_03a.step, measured with
    // GraphiCAD's own STEP import (45.4 × 24.8 × 39.6 mm overall). The metal horn is the SO-101 assembly's
    // (Ø19.2, top face 4.66 mm above the case's top face, 4 × M3 on a Ø14 bolt circle at 45°); the idler is the STEP's.
    key: "sts3215", label: "Feetech STS3215", designation: "Feetech STS3215 servo", mass: 0.055, baseConfig: "With horns",
    description: "Serial bus servo, 12-bit magnetic encoder (SO-100/SO-101 arms), with its metal driving and idler horns",
    v: {
      ...SERVO_ZERO, case_l: 45.4, case_w: 24.8, case_h: 28.8, out_x: 12.5, corner_r: 2,
      top_cap_h: 1.5, top_cap_end: -6, top_cap_r: 11, top_cap2_h: 1.1, top_cap2_w: 14, top_cap2_back: 0.6, top_cap2_r: 10.5,
      base_h: 1.5, base_end: -16.55, foot_x0: -11.55, foot_x1: -5.3, foot_y: 8.3,
      conn_x0: -29.9, conn_x1: -17.9, conn_w: 17.2, conn_h: 1.8,
      pin_x: -14.05, pin_d: 2, pin_l: 5, pin_y0: 2.8, pin_pitch: 2.4, pin_n: 3,
      tower_d: 9, tower_h: 2.16, horn_d: 19.2, horn_t: 2.5, horn_bc: 14, horn_hole_d: 2.5, horn_hole_a: 45,
      spline_d: 5.3, spline_h: 1.14, spline_bore: 2.5,
      idler_d: 20, idler_t: 2.1, idler_gap: 1.2, idler_hub_d: 6, idler_boss_d: 6, idler_boss_h: 0.6, idler_hole_d: 2.5,
      ear_t: 2.5,
    },
    configs: [{
      config: "Body only", vars: { horn_d: 0, idler_d: 0, tower_h: 0.3, spline_d: 5.9, spline_h: 4 },
      designation: "Feetech STS3215 servo (no horns)", description: "STS3215 bus servo without horns: add the library's driving and idler horns as parts",
    }],
    features: [
      { kind: "plane", key: "topplane", name: "Top cover", offset: "top_cap_h" },
      { kind: "points", key: "toppts", name: "Top screw hole centres", plane: "@topplane", points: [[-8.3, 10.25], [-8.3, -10.25], [-29, 10.25], [-29, -10.25]] },
      pilotHole("topholes", "Top screw holes", "toppts"),
      { kind: "plane", key: "botplane", name: "Bottom cover", offset: "-case_h - base_h", flip: true },
      // The bottom plane is turned over about X, so its Y runs the other way; the pattern is symmetric.
      { kind: "points", key: "botpts", name: "Bottom screw hole centres", plane: "@botplane", points: [[-8.3, 10.25], [-8.3, -10.25], [-32.8, 10.25], [-32.8, -10.25]] },
      pilotHole("botholes", "Bottom screw holes", "botpts"),
    ],
    bores: [{ diameter: 2.5, role: "tapped", size: "M3", family: "iso7045", screw: "M3×6" }],
  },
  {
    key: "mg996r", label: "TowerPro MG996R", designation: "TowerPro MG996R servo", mass: 0.055,
    description: "Standard-size metal-gear hobby servo, 25T spline",
    v: { ...SERVO_ZERO, case_l: 40.7, case_w: 19.7, case_h: 37.2, out_x: 10.15, ear_l: 54, ear_t: 2.5, ear_z: -8.2, ear_hole_d: 4.4, ear_hole_x: 49.5, ear_hole_y: 10,
      tower_d: 13, tower_h: 1.8, spline_d: 5.8, spline_h: 3.9, horn_t: 2.5, horn_bc: 14, horn_hole_d: 2.5, horn_hole_a: 45, idler_t: 2.1, idler_gap: 1.2 },
  },
  {
    key: "sg90", label: "TowerPro SG90", designation: "TowerPro SG90 micro servo", mass: 0.009,
    description: "Micro hobby servo, 21T spline",
    v: { ...SERVO_ZERO, case_l: 22.2, case_w: 11.8, case_h: 22.7, out_x: 5.15, ear_l: 32.2, ear_t: 2.5, ear_z: -4.3, ear_hole_d: 2, ear_hole_x: 27.6, ear_hole_y: 0,
      tower_d: 11.8, tower_h: 4.3, spline_d: 4.8, spline_h: 4, horn_t: 2.5, horn_bc: 14, horn_hole_d: 2.5, horn_hole_a: 45, idler_t: 2.1, idler_gap: 1.2 },
  },
];

const unitOf = (k: string, n: number) => (k === "pin_n" ? `${n}` : `${n} mm`);

function servoVariant(s: ServoSpec): LibraryVariant {
  const variables = Object.fromEntries(Object.entries(s.v).map(([k, n]) => [k, unitOf(k, n)]));
  const base: LibraryItem = { config: s.baseConfig ?? "Default", choice: { Model: s.label, Horns: s.baseConfig ?? "No horn" }, vars: {}, designation: s.designation, description: s.description, mass: s.mass };
  const extra: LibraryItem[] = (s.configs ?? []).map((c) => ({
    config: c.config, choice: { Model: s.label, Horns: c.config }, vars: Object.fromEntries(Object.entries(c.vars).map(([k, n]) => [k, unitOf(k, n)])),
    designation: c.designation, description: c.description, mass: s.mass,
  }));
  return {
    key: s.key,
    tabName: `${s.label} servo`,
    partName: `${s.label} servo`,
    variables,
    items: [base, ...extra],
    features: [{ kind: "script", key: "body", name: "Servo", source: SERVO_BODY, values: Object.fromEntries(SERVO_PARAMS.map((p) => [p.key, p.key])), operation: "new" }, ...(s.features ?? [])],
    ...(s.bores ? { bores: s.bores } : {}),
  };
}

export const SERVO_FAMILY: LibraryFamily = {
  id: "servo",
  name: "Servo",
  category: "motors",
  summary: "The Feetech STS3215 bus servo used by the SO-101 arm (with its horns and real screw holes), and the MG996R and SG90 hobby servos: case, ears, output spline and screw holes.",
  source: "Feetech STS3215_03a.step (measured with Thrivima's STEP import) and the SO-101 assembly's metal horns; TowerPro MG996R and SG90 datasheet drawings.",
  keywords: ["servo", "sts3215", "feetech", "so-101", "so101", "so-100", "mg996r", "sg90", "hobby", "rc", "robot arm"],
  frame: "Output axis on the origin along +Z; the case's top face is z = 0 and the case hangs below it, along -X from the output. STS3215: the top cover rises 1.5 mm (2.6 mm at its ridge), the horn's top face is z = 4.66.",
  pickers: ["Model", "Horns"],
  variants: SERVOS.map(servoVariant),
  defaultItem: "sts3215/With horns",
  params: SERVO_PARAMS,
};
