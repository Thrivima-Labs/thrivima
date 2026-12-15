/**
 * Drivetrain: wheels (traction, omni, mecanum left and right, pneumatic),
 * hub adapters, planetary DC and BLDC gearmotors with their torque–speed
 * curves, gearmotor L-brackets, robot base plates, swerve turntables, tank
 * track links and track sprockets.
 *
 * Every wheel, hub and sprocket has its spin axis on Z through the origin, so
 * a wheel instance's origin is its centre: the drive kinematics
 * (crates/gc-assembly/src/drive.rs) read wheel positions from there.
 *
 * Sources:
 * - Wheel sizes: the stocked robot-competition ranges (60–152 mm traction,
 *   58–152 mm double-row omni, 60–152 mm mecanum with 45° rollers, 6″–10″
 *   pneumatic). Masses are typical catalogue values for the size.
 * - Mecanum rollers: 45° to the hub axis (Ilon's layout). The left-hand
 *   wheel goes front-left and rear-right, the right-hand one front-right and
 *   rear-left, so the rollers on the ground form an X seen from above.
 * - Gearmotors: planetary gearboxes on RS-385/555/775-class brushed motors
 *   and a 57 mm BLDC. Motor no-load speeds and stall torques are
 *   representative values for each motor class, the gearbox efficiency 90 %
 *   per stage. Use your motor's datasheet numbers (the custom fields) for
 *   real torque budgets.
 * - Track links and sprockets: single-pin rubber-pad links with a centre
 *   window the sprocket teeth drive; sprocket pitch radius p / (2·sin(π/N)).
 */
import type { ScriptParam } from "../csg";
import { cnt, len, nbr, source } from "../recipe";
import { mm, num, type BoreThread, type LibraryFamily, type LibraryItem, type LibraryVariant, type MotorCurve } from "../types";

const all = (params: ScriptParam[]) => Object.fromEntries(params.map((p) => [p.key, p.key]));

/** A barrel roller of radius r and length L along Z, centred on the origin (two cones). */
const BARREL = `function barrel(r, L) {
  return union(translate([0, 0, -L / 2], cylinder({ r1: r * 0.7, r2: r, h: L / 2 + 0.01 })), cylinder({ r1: r, r2: r * 0.7, h: L / 2 }));
}`;

/**
 * Hub bore and the adapter's bolt circle through the hub: holes counterbored
 * from the outer (+Z) face down to 8 mm above the hub face, so a 12 mm cap
 * screw reaches the adapter's flange whatever the wheel's width.
 */
const HUB_CUTS = `function hubCuts(p, h) {
  const cuts = [translate([0, 0, -h - 1], cylinder({ d: p.bore, h: 2 * h + 2 }))];
  const seat = Math.min(8, 2 * h - 1);
  for (let k = 0; k < 4; k++) {
    const a = (k * Math.PI) / 2 + Math.PI / 4, x = (p.bc / 2) * Math.cos(a), y = (p.bc / 2) * Math.sin(a);
    cuts.push(translate([x, y, -h - 1], cylinder({ d: p.bolt_d, h: 2 * h + 2 })));
    cuts.push(translate([x, y, -h + seat], cylinder({ d: p.bolt_d * 1.9, h: 2 * h })));
  }
  return cuts;
}`;

/** Where a wheel's hub screws' heads sit: 8 mm above the hub face (see HUB_CUTS). */
export const WHEEL_SCREW_SEAT = 8;

const WHEEL_FRAME = "Spin axis Z on the origin, the wheel's mid-plane at z = 0 (the origin is the wheel centre). The hub face that bolts to a hub adapter is the −Z face; the adapter's four holes are at 45° on the bolt circle.";

// ------------------------------------------------------------------ traction wheels

const TRACTION_PARAMS: ScriptParam[] = [
  len("d", "Outside diameter", "100 mm"),
  len("w", "Width", "30 mm"),
  len("rim_d", "Rim diameter", "80 mm", "Inside of the tyre"),
  len("hub_d", "Hub diameter", "34 mm"),
  len("web_t", "Web thickness", "6 mm"),
  len("bore", "Bore", "8.2 mm"),
  len("bc", "Bolt circle", "24 mm"),
  len("bolt_d", "Bolt hole diameter", "3.4 mm"),
  len("groove", "Tread groove depth", "1.5 mm", "0: smooth tread"),
];

const TRACTION_BODY = source(TRACTION_PARAMS, `
const R = p.d / 2, h = p.w / 2, ri = p.rim_d / 2, c = Math.min(p.w * 0.15, 3);
const tyre = revolve({}, polygon([[ri - 1, -h], [R - c, -h], [R, -h + c], [R, h - c], [R - c, h], [ri - 1, h]]));
const web = translate([0, 0, -p.web_t / 2], cylinder({ r: ri, h: p.web_t }));
const hub = translate([0, 0, -h], cylinder({ d: p.hub_d, h: p.w }));
const cuts = hubCuts(p, h);
// Five lightening windows in the web.
const rw = (ri + p.hub_d / 2) / 2, dw = Math.max(0, Math.min(ri - p.hub_d / 2 - 6, 2 * rw * Math.sin(Math.PI / 5) - 6));
if (dw > 4) for (let k = 0; k < 5; k++) cuts.push(translate([rw * Math.cos(k * 2 * Math.PI / 5), rw * Math.sin(k * 2 * Math.PI / 5), -h - 1], cylinder({ d: dw, h: p.w + 2 })));
if (p.groove > 0) for (const z of [-p.w / 6, p.w / 6]) cuts.push(revolve({}, polygon([[R - p.groove, z - 1], [R + 1, z - 1], [R + 1, z + 1], [R - p.groove, z + 1]])));
return difference(union(tyre, web, hub), cuts);
`, HUB_CUTS);

/** [diameter, width, rim, hub, bore, bolt circle, bolt hole, kg]. */
const TRACTIONS: [number, number, number, number, number, number, number, number][] = [
  [60, 20, 46, 22, 4.2, 16, 3.4, 0.05], [75, 25, 58, 26, 6.2, 20, 3.4, 0.09], [100, 30, 80, 34, 8.2, 24, 3.4, 0.17],
  [127, 38, 102, 40, 8.2, 28, 4.5, 0.32], [152, 45, 124, 46, 12.2, 32, 4.5, 0.52],
];

const tractionItems: LibraryItem[] = TRACTIONS.map(([d, w, rim, hub, bore, bc, bolt, kg]) => ({
  config: `Ø${d} × ${w}`,
  choice: { Size: `Ø${d} × ${w}` },
  vars: { d: mm(d), w: mm(w), rim_d: mm(rim), hub_d: mm(hub), bore: mm(bore), bc: mm(bc), bolt_d: mm(bolt) },
  designation: `Traction wheel Ø${d} × ${w}`,
  description: `Rubber-tread traction wheel, Ø${d} mm × ${w} mm, ${num(bore)} mm centre bore, 4 × Ø${num(bolt)} on Ø${bc} for a hub adapter`,
  mass: kg,
}));

export const TRACTION_WHEEL_FAMILY: LibraryFamily = {
  id: "traction-wheel",
  name: "Traction wheel",
  category: "drivetrain",
  summary: "Rubber-tread drive wheels Ø60 to Ø152 mm with a web, lightening windows and a hub-adapter bolt circle.",
  source: "Stocked robot-competition traction wheel sizes (Ø60–152 mm); tread grooves simplified to two rings; catalogue masses.",
  keywords: ["wheel", "traction", "drive", "tyre", "tire", "rubber", "robocon", "robot", "skid steer", "differential"],
  frame: WHEEL_FRAME,
  pickers: ["Size"],
  variants: [{
    key: "traction", tabName: "Traction wheel", partName: "Traction wheel",
    variables: { web_t: "6 mm", groove: "1.5 mm", ...tractionItems[2].vars },
    items: [tractionItems[2], ...tractionItems.filter((_, i) => i !== 2)],
    features: [{ kind: "script", key: "body", name: "Wheel", source: TRACTION_BODY, values: all(TRACTION_PARAMS), operation: "new" }],
  }],
  defaultItem: "traction/Ø100 × 30",
  params: TRACTION_PARAMS,
};

// ------------------------------------------------------------------ omni wheels

const OMNI_PARAMS: ScriptParam[] = [
  len("d", "Outside diameter", "100 mm"),
  len("w", "Width", "34 mm"),
  cnt("n", "Rollers per row", "9"),
  len("roller_d", "Roller diameter", "15 mm"),
  len("hub_d", "Hub diameter", "30 mm"),
  len("bore", "Bore", "8.2 mm"),
  len("bc", "Bolt circle", "24 mm"),
  len("bolt_d", "Bolt hole diameter", "3.4 mm"),
];

/** Two staggered rows of barrel rollers, axes tangent to the rim (90° to the hub axis), on a drum. */
const OMNI_BODY = source(OMNI_PARAMS, `
const R = p.d / 2, h = p.w / 2, n = Math.max(3, Math.round(p.n)), rr = Math.min(p.roller_d / 2, p.w / 4), Rc = R - rr;
const L = 2 * Rc * Math.tan(Math.PI / n) * 0.9;
const parts = [translate([0, 0, -h], cylinder({ r: Rc - rr * 0.5, h: p.w })), translate([0, 0, -h], cylinder({ d: p.hub_d, h: p.w }))];
for (let row = 0; row < 2; row++) for (let k = 0; k < n; k++) {
  const phi = ((k + row / 2) * 360) / n, z = row ? p.w / 4 : -p.w / 4;
  parts.push(rotate([0, 0, phi], translate([Rc, 0, z], rotate([90, 0, 0], barrel(rr, L)))));
}
return difference(union(parts), hubCuts(p, h));
`, BARREL, HUB_CUTS);

/** [diameter, width, rollers per row, roller Ø, hub, bore, bolt circle, bolt hole, kg]. */
const OMNIS: [number, number, number, number, number, number, number, number, number][] = [
  [58, 24, 7, 11, 20, 4.2, 16, 3.4, 0.06], [82, 30, 8, 14, 26, 6.2, 20, 3.4, 0.12], [100, 34, 9, 16, 30, 8.2, 24, 3.4, 0.2],
  [127, 40, 10, 19, 36, 8.2, 28, 4.5, 0.36], [152, 46, 11, 22, 44, 12.2, 32, 4.5, 0.55],
];

const omniItems: LibraryItem[] = OMNIS.map(([d, w, n, rd, hub, bore, bc, bolt, kg]) => ({
  config: `Ø${d}`,
  choice: { Size: `Ø${d}` },
  vars: { d: mm(d), w: mm(w), n: String(n), roller_d: mm(rd), hub_d: mm(hub), bore: mm(bore), bc: mm(bc), bolt_d: mm(bolt) },
  designation: `Omni wheel Ø${d}`,
  description: `Double-row omni wheel, Ø${d} mm × ${w} mm, ${2 * n} rollers at 90° to the axis, ${num(bore)} mm bore, 4 × Ø${num(bolt)} on Ø${bc}`,
  mass: kg,
}));

export const OMNI_WHEEL_FAMILY: LibraryFamily = {
  id: "omni-wheel",
  name: "Omni wheel",
  category: "drivetrain",
  summary: "Double-row omni wheels Ø58 to Ø152 mm: rollers at 90° to the axis roll freely sideways, for 3- and 4-wheel holonomic bases.",
  source: "Stocked double-row omni wheel sizes (Ø58–152 mm, 7–11 rollers per row); rollers simplified to barrels; catalogue masses.",
  keywords: ["wheel", "omni", "omniwheel", "holonomic", "kiwi", "roller", "robocon", "robot", "x drive"],
  frame: `${WHEEL_FRAME} Rows at z = ±width/4.`,
  pickers: ["Size"],
  variants: [{
    key: "omni", tabName: "Omni wheel", partName: "Omni wheel",
    variables: { ...omniItems[2].vars },
    items: [omniItems[2], ...omniItems.filter((_, i) => i !== 2)],
    features: [{ kind: "script", key: "body", name: "Omni wheel", source: OMNI_BODY, values: all(OMNI_PARAMS), operation: "new" }],
  }],
  defaultItem: "omni/Ø100",
  params: OMNI_PARAMS,
};

// ------------------------------------------------------------------ mecanum wheels

const MECANUM_PARAMS: ScriptParam[] = [
  len("d", "Outside diameter", "100 mm"),
  len("w", "Width", "45 mm"),
  cnt("n", "Rollers", "10"),
  len("roller_d", "Roller diameter", "18 mm"),
  len("hub_d", "Hub diameter", "30 mm"),
  len("bore", "Bore", "8.2 mm"),
  len("bc", "Bolt circle", "24 mm"),
  len("bolt_d", "Bolt hole diameter", "3.4 mm"),
  nbr("hand", "Hand", "1"),
];

/**
 * Rollers at 45° to the hub axis: roller k's axis is (z + hand·t)/√2, t the
 * rim's counter-clockwise tangent there, so the roller on the ground runs
 * at −45° (hand +1, "left") or +45° (hand −1, "right") from the wheel's axis
 * towards its rolling direction, however the wheel is mounted.
 */
const MECANUM_BODY = source(MECANUM_PARAMS, `
const R = p.d / 2, h = p.w / 2, n = Math.max(4, Math.round(p.n)), rr = p.roller_d / 2, Rc = R - rr;
const hand = p.hand >= 0 ? 1 : -1, L = p.w * Math.SQRT2 * 0.9;
const parts = [translate([0, 0, -h * 0.7], cylinder({ r: Rc - rr * 0.45, h: p.w * 0.7 })), translate([0, 0, -h], cylinder({ d: p.hub_d, h: p.w }))];
// Side plates hold the roller ends.
for (const z of [-h, h - 2]) parts.push(translate([0, 0, z], cylinder({ r: Rc - rr * 0.2, h: 2 })));
for (let k = 0; k < n; k++) parts.push(rotate([0, 0, (k * 360) / n], translate([Rc, 0, 0], rotate([-hand * 45, 0, 0], barrel(rr, L)))));
return difference(intersection(union(parts), translate([0, 0, -h], cylinder({ r: R + 1, h: p.w }))), hubCuts(p, h));
`, BARREL, HUB_CUTS);

/** [diameter, width, rollers, roller Ø, hub, bore, bolt circle, bolt hole, kg]. */
const MECANUMS: [number, number, number, number, number, number, number, number, number][] = [
  [60, 32, 8, 12, 20, 4.2, 16, 3.4, 0.08], [80, 38, 9, 14, 26, 6.2, 20, 3.4, 0.16], [100, 45, 10, 18, 30, 8.2, 24, 3.4, 0.3],
  [127, 52, 10, 22, 36, 8.2, 28, 4.5, 0.5], [152, 60, 12, 26, 44, 12.2, 32, 4.5, 0.8],
];

/** The roller angle a drive records for a mecanum wheel of `hand` (deg): see MECANUM_BODY. */
export const mecanumRollerAngle = (hand: "left" | "right") => (hand === "left" ? -45 : 45);

function mecanumVariant(hand: "left" | "right"): LibraryVariant {
  const Hand = hand === "left" ? "Left" : "Right";
  const items: LibraryItem[] = MECANUMS.map(([d, w, n, rd, hub, bore, bc, bolt, kg]) => ({
    config: `Ø${d}`,
    choice: { Hand: `${Hand} hand`, Size: `Ø${d}` },
    vars: { d: mm(d), w: mm(w), n: String(n), roller_d: mm(rd), hub_d: mm(hub), bore: mm(bore), bc: mm(bc), bolt_d: mm(bolt) },
    designation: `Mecanum wheel Ø${d}, ${hand} hand`,
    description: `Mecanum wheel, Ø${d} mm × ${w} mm, ${n} rollers at 45°, ${hand} hand (fits ${hand === "left" ? "front-left and rear-right" : "front-right and rear-left"}), ${num(bore)} mm bore`,
    mass: kg,
  }));
  return {
    key: hand, tabName: `Mecanum wheel (${hand})`, partName: `Mecanum wheel (${hand})`,
    variables: { hand: hand === "left" ? "1" : "-1", ...items[2].vars },
    items: [items[2], ...items.filter((_, i) => i !== 2)],
    features: [{ kind: "script", key: "body", name: "Mecanum wheel", source: MECANUM_BODY, values: all(MECANUM_PARAMS), operation: "new" }],
  };
}

export const MECANUM_WHEEL_FAMILY: LibraryFamily = {
  id: "mecanum-wheel",
  name: "Mecanum wheel",
  category: "drivetrain",
  summary: "Mecanum wheels Ø60 to Ø152 mm with 45° rollers, left and right hand, for holonomic four-wheel bases.",
  source: "Ilon mecanum layout (rollers at 45° to the hub axis); stocked Ø60–152 mm sizes; rollers simplified to barrels; catalogue masses.",
  keywords: ["wheel", "mecanum", "holonomic", "omnidirectional", "strafe", "roller", "robocon", "robot"],
  frame: `${WHEEL_FRAME} Left hand: front-left and rear-right; right hand: front-right and rear-left.`,
  pickers: ["Hand", "Size"],
  variants: [mecanumVariant("left"), mecanumVariant("right")],
  defaultItem: "left/Ø100",
  params: MECANUM_PARAMS,
};

// ------------------------------------------------------------------ pneumatic wheels

const PNEUMATIC_PARAMS: ScriptParam[] = [
  len("d", "Outside diameter", "203 mm"),
  len("w", "Tyre width", "50 mm"),
  len("tyre_h", "Tyre section height", "50 mm"),
  len("hub_d", "Hub diameter", "40 mm"),
  len("hub_l", "Hub length", "56 mm"),
  len("bore", "Bore", "12.2 mm"),
  len("bc", "Bolt circle", "32 mm"),
  len("bolt_d", "Bolt hole diameter", "4.5 mm"),
];

const PNEUMATIC_BODY = source(PNEUMATIC_PARAMS, `
const R = p.d / 2, h = p.w / 2, th = Math.min(p.tyre_h, R * 0.6), rc = R - th / 2;
// The tyre's section: an ellipse th wide (radially) and w high.
const pts = range(32).map((k) => [rc + (th / 2) * Math.cos((k * Math.PI) / 16), h * Math.sin((k * Math.PI) / 16)]);
const tyre = revolve({}, polygon(pts));
const ri = R - th;
const rim = translate([0, 0, -h * 0.8], cylinder({ r: ri + th * 0.15, h: 1.6 * h }));
const disc = translate([0, 0, -2], cylinder({ r: ri + 2, h: 4 }));
const hub = translate([0, 0, -p.hub_l / 2], cylinder({ d: p.hub_d, h: p.hub_l }));
const cuts = hubCuts(p, p.hub_l / 2);
// Six spokes' windows in the disc.
const rw = (ri + p.hub_d / 2) / 2, dw = Math.min(ri - p.hub_d / 2 - 8, 2 * rw * Math.sin(Math.PI / 6) - 8);
if (dw > 4) for (let k = 0; k < 6; k++) cuts.push(translate([rw * Math.cos(k * Math.PI / 3), rw * Math.sin(k * Math.PI / 3), -5], cylinder({ d: dw, h: 10 })));
// Tread: three shallow rings.
for (const z of [-h / 2, 0, h / 2]) cuts.push(revolve({}, polygon([[R - th * 0.08, z - 1.5], [R + 1, z - 1.5], [R + 1, z + 1.5], [R - th * 0.08, z + 1.5]])));
return difference(union(tyre, rim, disc, hub), cuts);
`, HUB_CUTS);

/** [diameter, tyre width, section height, hub length, bore, kg]. */
const PNEUMATICS: [number, number, number, number, number, number][] = [
  [152, 40, 38, 46, 8.2, 0.55], [203, 50, 50, 56, 12.2, 0.9], [254, 75, 64, 80, 12.2, 1.6],
];

const pneumaticItems: LibraryItem[] = PNEUMATICS.map(([d, w, th, hl, bore, kg]) => {
  const inch = Math.round(d / 25.4);
  return {
    config: `${inch}″ (Ø${d})`,
    choice: { Size: `${inch}″ (Ø${d})` },
    vars: { d: mm(d), w: mm(w), tyre_h: mm(th), hub_l: mm(hl), bore: mm(bore) },
    designation: `Pneumatic wheel ${inch}″ (Ø${d} × ${w})`,
    description: `Pneumatic tyre on a split rim, Ø${d} mm × ${w} mm, ${hl} mm hub, ${num(bore)} mm bore, 4 × Ø4.5 on Ø32`,
    mass: kg,
  };
});

export const PNEUMATIC_WHEEL_FAMILY: LibraryFamily = {
  id: "pneumatic-wheel",
  name: "Pneumatic wheel",
  category: "drivetrain",
  summary: "Pneumatic tyres 6″, 8″ and 10″ on a rim with a long hub, for rough ground and heavy bases.",
  source: "Stocked 6″/8″/10″ pneumatic caster and cart wheels; tyre section modelled as an ellipse; catalogue masses.",
  keywords: ["wheel", "pneumatic", "tyre", "tire", "inflatable", "outdoor", "rough terrain", "robot"],
  frame: WHEEL_FRAME,
  pickers: ["Size"],
  variants: [{
    key: "pneumatic", tabName: "Pneumatic wheel", partName: "Pneumatic wheel",
    variables: { hub_d: "40 mm", bc: "32 mm", bolt_d: "4.5 mm", ...pneumaticItems[1].vars },
    items: [pneumaticItems[1], ...pneumaticItems.filter((_, i) => i !== 1)],
    features: [{ kind: "script", key: "body", name: "Pneumatic wheel", source: PNEUMATIC_BODY, values: all(PNEUMATIC_PARAMS), operation: "new" }],
  }],
  defaultItem: "pneumatic/8″ (Ø203)",
  params: PNEUMATIC_PARAMS,
};

// ------------------------------------------------------------------ hub adapters

const HUB_PARAMS: ScriptParam[] = [
  len("bore", "Shaft bore", "8 mm"),
  len("boss_d", "Boss diameter", "16 mm"),
  len("boss_l", "Boss length", "12 mm"),
  len("flange_d", "Flange diameter", "32 mm"),
  len("flange_t", "Flange thickness", "4 mm"),
  len("bc", "Bolt circle", "24 mm"),
  len("tap_d", "Tapped hole (tap drill)", "2.5 mm"),
];

const HUB_BODY = source(HUB_PARAMS, `
const top = p.boss_l + p.flange_t;
const body = union(cylinder({ d: p.boss_d, h: p.boss_l + 0.01 }), translate([0, 0, p.boss_l], cylinder({ d: p.flange_d, h: p.flange_t })));
const cuts = [translate([0, 0, -1], cylinder({ d: p.bore, h: top + 2 }))];
for (let k = 0; k < 4; k++) {
  const a = (k * Math.PI) / 2 + Math.PI / 4;
  cuts.push(translate([(p.bc / 2) * Math.cos(a), (p.bc / 2) * Math.sin(a), p.boss_l - 1], cylinder({ d: p.tap_d, h: p.flange_t + 2 })));
}
// An M3 set screw across the boss, along +X.
cuts.push(translate([0, 0, p.boss_l / 2], rotate([0, 90, 0], cylinder({ d: 2.5, h: p.boss_d }))));
return difference(body, cuts);
`);

/** [bore, boss Ø, flange Ø, bolt circle, thread]. */
const HUBS: [number, number, number, number, "M3" | "M4"][] = [
  [4, 12, 26, 16, "M3"], [5, 12, 26, 16, "M3"], [6, 14, 30, 20, "M3"], [8, 16, 32, 24, "M3"], [8, 18, 38, 28, "M4"], [10, 20, 40, 32, "M4"], [12, 24, 44, 32, "M4"],
];
const TAP = { M3: 2.5, M4: 3.3 } as const;

const hubItems: LibraryItem[] = HUBS.map(([bore, boss, fl, bc, th]) => ({
  config: `${bore} mm bore · ${th} on Ø${bc}`,
  choice: { Bore: `${bore} mm`, Pattern: `${th} on Ø${bc}` },
  vars: { bore: mm(bore), boss_d: mm(boss), flange_d: mm(fl), bc: mm(bc), tap_d: mm(TAP[th]) },
  designation: `Hub adapter ${bore} mm, 4 × ${th} on Ø${bc}`,
  description: `Clamping hub adapter for a ${bore} mm shaft, Ø${fl} flange with 4 × ${th} tapped on Ø${bc}, M3 set screw`,
}));

export const HUB_FAMILY: LibraryFamily = {
  id: "wheel-hub",
  name: "Hub adapter",
  category: "drivetrain",
  summary: "Flanged hub adapters from 4 to 12 mm shafts to a wheel's 4-hole bolt circle, with a set screw.",
  source: "Common aluminium wheel hub adapters (boss Ø12–24, flange Ø26–44, 4 × M3/M4 on Ø16–32).",
  keywords: ["hub", "adapter", "wheel hub", "coupling", "flange", "shaft", "set screw"],
  frame: "Axis Z on the origin; the boss from z = 0 (the motor side) to its length, then the flange the wheel bolts to. The set screw points along +X.",
  material: "Aluminium 6061",
  pickers: ["Bore", "Pattern"],
  variants: [{
    key: "hub", tabName: "Hub adapter", partName: "Hub adapter",
    variables: { boss_l: "12 mm", flange_t: "4 mm", ...hubItems[3].vars },
    items: [hubItems[3], ...hubItems.filter((_, i) => i !== 3)],
    features: [{ kind: "script", key: "body", name: "Hub adapter", source: HUB_BODY, values: all(HUB_PARAMS), operation: "new" }],
    bores: (["M3", "M4"] as const).map((t): BoreThread => ({ role: "tapped", size: t, family: "iso4762", diameter: TAP[t] })),
  }],
  defaultItem: "hub/8 mm bore · M3 on Ø24",
  params: HUB_PARAMS,
};

// ------------------------------------------------------------------ gearmotors

const GEARMOTOR_PARAMS: ScriptParam[] = [
  len("gb_d", "Gearbox diameter", "36 mm"),
  len("gb_l", "Gearbox length", "40 mm"),
  len("can_d", "Motor diameter", "36 mm"),
  len("can_l", "Motor length", "57 mm"),
  len("pilot_d", "Pilot diameter", "12 mm"),
  len("pilot_h", "Pilot height", "2 mm"),
  len("shaft_d", "Shaft diameter", "8 mm"),
  len("shaft_l", "Shaft length", "20 mm", "From the mounting face"),
  len("flat_depth", "D-flat depth", "0.5 mm"),
  len("face_bc", "Face hole circle", "28 mm"),
  len("face_tap", "Face hole tap drill", "3.3 mm"),
  len("face_depth", "Face hole depth", "6 mm"),
  nbr("bldc", "Brushless (cable instead of terminals)", "0"),
];

const GEARMOTOR_BODY = source(GEARMOTOR_PARAMS, `
const r = p.shaft_d / 2;
const gb = translate([0, 0, -p.gb_l], cylinder({ d: p.gb_d, h: p.gb_l }));
const can = translate([0, 0, -p.gb_l - p.can_l], cylinder({ d: p.can_d, h: p.can_l + 0.01 }));
const shaft = difference(
  cylinder({ d: p.shaft_d, h: p.shaft_l }),
  translate([r - p.flat_depth, -p.shaft_d, p.pilot_h + 1], cube([p.shaft_d, 2 * p.shaft_d, p.shaft_l])),
);
const z0 = -p.gb_l - p.can_l;
const back = p.bldc
  ? translate([p.can_d / 2 - 6, -4, z0 - 8], cube([5, 8, 9]))
  : [translate([-5, -1, z0 - 4], cube([3, 2, 5])), translate([2, -1, z0 - 4], cube([3, 2, 5]))];
const cuts = [];
for (let k = 0; k < 4; k++) {
  const a = (k * Math.PI) / 2 + Math.PI / 4;
  cuts.push(translate([(p.face_bc / 2) * Math.cos(a), (p.face_bc / 2) * Math.sin(a), -p.face_depth], cylinder({ d: p.face_tap, h: p.face_depth + 1 })));
}
return union(difference(union(gb, can), cuts), cylinder({ d: p.pilot_d, h: p.pilot_h + 0.01 }), shaft, back);
`);

interface GearmotorSpec {
  key: string; label: string; voltage: number;
  /** Motor (before the gearbox) no-load rpm and stall torque (N·m). */
  rpm: number; stall: number;
  gbD: number; gbL0: number; gbStage: number; canD: number; canL: number; pilotD: number; shaftD: number; shaftL: number;
  faceBc: number; faceThread: "M3" | "M4"; ratios: number[]; kg0: number; kgStage: number; bldc: boolean;
}

const GEARMOTORS: GearmotorSpec[] = [
  { key: "pg28", label: "28 mm planetary gearmotor", voltage: 12, rpm: 9000, stall: 0.07, gbD: 28, gbL0: 18, gbStage: 8, canD: 28, canL: 40, pilotD: 10, shaftD: 5, shaftL: 16, faceBc: 20, faceThread: "M3", ratios: [5.2, 14, 27, 51, 100], kg0: 0.12, kgStage: 0.03, bldc: false },
  { key: "pg36", label: "36 mm planetary gearmotor", voltage: 12, rpm: 6000, stall: 0.4, gbD: 36, gbL0: 22, gbStage: 9, canD: 36, canL: 57, pilotD: 12, shaftD: 8, shaftL: 20, faceBc: 28, faceThread: "M4", ratios: [3.7, 14, 19.2, 27, 51, 71, 100], kg0: 0.28, kgStage: 0.06, bldc: false },
  { key: "pg42", label: "42 mm planetary gearmotor", voltage: 24, rpm: 7000, stall: 1.2, gbD: 42, gbL0: 26, gbStage: 10, canD: 42, canL: 66, pilotD: 15, shaftD: 8, shaftL: 22, faceBc: 32, faceThread: "M4", ratios: [3.7, 13.7, 19.2, 27, 51, 71], kg0: 0.5, kgStage: 0.09, bldc: false },
  { key: "bldc57", label: "57 mm BLDC planetary gearmotor", voltage: 24, rpm: 4000, stall: 1.0, gbD: 57, gbL0: 32, gbStage: 12, canD: 57, canL: 78, pilotD: 20, shaftD: 12, shaftL: 28, faceBc: 47, faceThread: "M4", ratios: [5, 10, 15, 20, 30], kg0: 1.1, kgStage: 0.2, bldc: true },
];

/** Planetary stages for a ratio (one stage up to about 6:1). */
export const stagesFor = (ratio: number) => (ratio <= 6.5 ? 1 : ratio <= 40 ? 2 : ratio <= 200 ? 3 : 4);
/** Gearbox efficiency: 90 % per planetary stage. */
export const gearboxEfficiency = (ratio: number) => 0.9 ** stagesFor(ratio);

/** The output curve of a motor (no-load rpm, stall N·m) through a gearbox of `ratio`. */
export function geared(motorRpm: number, motorStall: number, ratio: number, voltage: number): MotorCurve {
  return {
    noLoadRpm: Math.round((motorRpm / ratio) * 10) / 10,
    stallTorque: Math.round(motorStall * ratio * gearboxEfficiency(ratio) * 1000) / 1000,
    gearRatio: ratio,
    ratedVoltage: voltage,
  };
}

/** Output torque (N·m) at `rpm` on the linear torque–speed curve (0 past no-load speed). */
export const torqueAt = (c: MotorCurve, rpm: number) => (c.noLoadRpm > 0 ? Math.max(0, c.stallTorque * (1 - Math.abs(rpm) / c.noLoadRpm)) : 0);
/** Speed (rpm) at load `torque` (N·m). */
export const rpmAt = (c: MotorCurve, torque: number) => (c.stallTorque > 0 ? Math.max(0, c.noLoadRpm * (1 - Math.abs(torque) / c.stallTorque)) : 0);
/** Peak mechanical output power (W): at half speed and half torque. */
export const peakPower = (c: MotorCurve) => (c.stallTorque * c.noLoadRpm * (2 * Math.PI) / 60) / 4;

function gearmotorItem(g: GearmotorSpec, ratio: number, curve?: MotorCurve): LibraryItem {
  const c = curve ?? geared(g.rpm, g.stall, ratio, g.voltage);
  const st = stagesFor(ratio);
  return {
    config: `${g.voltage} V · ${num(ratio)}:1`,
    choice: { Size: g.label, Ratio: `${num(ratio)}:1 (${num(Math.round(c.noLoadRpm))} rpm)` },
    vars: { gb_l: mm(g.gbL0 + st * g.gbStage) },
    designation: `${g.label} ${g.voltage} V ${num(ratio)}:1`,
    description: `${g.label.replace(/^(\d+ mm)/, "Ø$1")}, ${g.bldc ? "brushless" : "brushed"}, ${g.voltage} V, ${num(ratio)}:1 (${st}-stage): ${num(Math.round(c.noLoadRpm))} rpm no load, ${num(c.stallTorque)} N·m stall, Ø${g.shaftD} mm D-shaft, 4 × ${g.faceThread} on Ø${g.faceBc}`,
    mass: Math.round((g.kg0 + st * g.kgStage) * 100) / 100,
    motor: c,
  };
}

function gearmotorVariant(g: GearmotorSpec): LibraryVariant {
  const items = g.ratios.map((r) => gearmotorItem(g, r));
  const base = Math.min(2, items.length - 1);
  return {
    key: g.key, tabName: g.label, partName: g.label,
    variables: {
      gb_d: mm(g.gbD), can_d: mm(g.canD), can_l: mm(g.canL), pilot_d: mm(g.pilotD), pilot_h: "2 mm", shaft_d: mm(g.shaftD), shaft_l: mm(g.shaftL),
      flat_depth: "0.5 mm", face_bc: mm(g.faceBc), face_tap: mm(TAP[g.faceThread]), face_depth: "6 mm", bldc: g.bldc ? "1" : "0", ...items[base].vars,
    },
    items: [items[base], ...items.filter((_, i) => i !== base)],
    features: [{ kind: "script", key: "body", name: "Gearmotor", source: GEARMOTOR_BODY, values: all(GEARMOTOR_PARAMS), operation: "new" }],
    bores: [{ role: "tapped", size: g.faceThread, family: "iso4762", diameter: TAP[g.faceThread] }],
  };
}

export const GEARMOTOR_FAMILY: LibraryFamily = {
  id: "gearmotor",
  name: "Planetary gearmotor",
  category: "motors",
  summary: "Brushed DC (28, 36, 42 mm) and BLDC (57 mm) planetary gearmotors, each ratio with its torque–speed curve: no-load rpm, stall torque, gear ratio and rated voltage.",
  source: "Planetary gearmotors on RS-385/555/775-class brushed motors and a 57 mm BLDC; motor no-load speed and stall torque are representative class values, gearbox 90 % per stage. Enter your datasheet's numbers in the custom fields for a real torque budget.",
  keywords: ["motor", "gearmotor", "dc motor", "bldc", "brushless", "planetary", "gearbox", "drive", "wheel motor", "robocon", "torque", "rpm"],
  frame: "Mounting face on the XY plane at z = 0, output shaft along +Z on the origin (D-flat facing +X), gearbox and motor towards −Z; 4 tapped face holes at 45° on the hole circle.",
  pickers: ["Size", "Ratio"],
  variants: GEARMOTORS.map(gearmotorVariant),
  defaultItem: "pg36/12 V · 19.2:1",
  params: GEARMOTOR_PARAMS,
  custom: {
    label: "Your motor's datasheet",
    fields: [
      { key: "size", label: "Frame (28, 36, 42 mm DC or 57 mm BLDC)", unit: "mm", default: 36, min: 28, max: 57, step: 1, options: [28, 36, 42, 57] },
      { key: "ratio", label: "Gear ratio", unit: "", default: 19.2, min: 1, max: 500, step: 0.1 },
      { key: "no_load_rpm", label: "No-load speed (output)", unit: "rpm", default: 312, min: 1, max: 20000, step: 1 },
      { key: "stall_torque", label: "Stall torque (output, N·m)", unit: "", default: 6.2, min: 0.001, max: 500, step: 0.01 },
      { key: "voltage", label: "Rated voltage", unit: "V", default: 12, min: 1, max: 96, step: 0.5 },
    ],
    make(v) {
      const g = GEARMOTORS.find((m) => m.key === ({ 28: "pg28", 36: "pg36", 42: "pg42", 57: "bldc57" } as Record<number, string>)[Math.round(v.size)]);
      if (!g) throw new Error("Pick a 28, 36 or 42 mm DC or a 57 mm BLDC frame");
      const c: MotorCurve = { noLoadRpm: v.no_load_rpm, stallTorque: v.stall_torque, gearRatio: v.ratio, ratedVoltage: v.voltage };
      const item = gearmotorItem({ ...g, voltage: v.voltage }, v.ratio, c);
      return { variant: g.key, item: { ...item, config: `${num(v.voltage)} V · ${num(v.ratio)}:1 · ${num(v.no_load_rpm)} rpm · ${num(v.stall_torque)} N·m` } };
    },
  },
};

export const gearmotorSpec = (key: string) => GEARMOTORS.find((g) => g.key === key);
export const GEARMOTOR_SPECS: readonly GearmotorSpec[] = GEARMOTORS;
export type { GearmotorSpec };

// ------------------------------------------------------------------ gearmotor L-brackets

const BRACKET_PARAMS: ScriptParam[] = [
  len("t", "Thickness", "4 mm"),
  len("w", "Width", "50 mm"),
  len("axis_h", "Axis to the top", "26 mm", "From the motor axis to the flange's top face"),
  len("drop", "Below the axis", "25 mm"),
  len("flange_l", "Flange length", "30 mm"),
  len("pilot_d", "Pilot clearance", "13 mm"),
  len("face_bc", "Face hole circle", "28 mm"),
  len("face_hole", "Face hole diameter", "4.5 mm"),
  len("hole_s", "Flange hole spacing", "30 mm"),
  len("flange_hole", "Flange hole tap drill", "3.3 mm"),
  len("bearing_d", "Bearing pocket diameter", "16.1 mm", "On the outer face, for the shaft's support bearing; 0: none"),
  len("bearing_depth", "Bearing pocket depth", "2 mm"),
];

/**
 * The face plate is z ∈ [0, t] across the motor axis (Z); the motor's face
 * sits on z = 0. The top flange's upper face is y = axis_h, running from
 * z = t back over the motor to z = t − flange_l, with two tapped holes.
 */
const BRACKET_BODY = source(BRACKET_PARAMS, `
const face = translate([-p.w / 2, -p.drop, 0], cube([p.w, p.drop + p.axis_h, p.t]));
const fl = translate([-p.w / 2, p.axis_h - p.t, p.t - p.flange_l], cube([p.w, p.t, p.flange_l]));
const cuts = [translate([0, 0, -1], cylinder({ d: p.pilot_d, h: p.t + 2 }))];
for (let k = 0; k < 4; k++) {
  const a = (k * Math.PI) / 2 + Math.PI / 4;
  cuts.push(translate([(p.face_bc / 2) * Math.cos(a), (p.face_bc / 2) * Math.sin(a), -1], cylinder({ d: p.face_hole, h: p.t + 2 })));
}
for (const x of [-p.hole_s / 2, p.hole_s / 2]) cuts.push(translate([x, p.axis_h + 1, p.t - p.flange_l / 2], rotate([90, 0, 0], cylinder({ d: p.flange_hole, h: p.t + 2 }))));
if (p.bearing_d > 0) cuts.push(translate([0, 0, p.t - p.bearing_depth], cylinder({ d: p.bearing_d, h: p.bearing_depth + 1 })));
return difference(union(face, fl), cuts);
`);

/** The thin 68xx bearing that supports each gearmotor's shaft in its bracket: [designation, bore, OD, width]. */
export const SUPPORT_BEARING: Record<string, [string, number, number, number]> = { pg28: ["685", 5, 11, 5], pg36: ["688", 8, 16, 5], pg42: ["688", 8, 16, 5], bldc57: ["6801", 12, 21, 5] };

/** Bracket dimensions for a gearmotor: clears its body by 3 mm under the plate; `axisH` raises it (swerve modules). */
export function bracketFor(g: GearmotorSpec, axisH?: number) {
  const w = Math.max(g.gbD, g.faceBc + 12) + 8;
  const own = g.canD / 2 + 3 + 4;
  return {
    t: 4, w, axisH: Math.max(own, axisH ?? 0), drop: g.gbD / 2 + 3, flangeL: Math.max(24, Math.round(g.gbL0 * 1.2)),
    pilotD: g.pilotD + 1, faceBc: g.faceBc, faceHole: g.faceThread === "M3" ? 3.4 : 4.5, holeS: Math.round(w * 0.6), flangeHole: 3.3, flangeThread: "M4" as const,
    bearingD: SUPPORT_BEARING[g.key][2] + 0.1, bearingDepth: 2,
  };
}

/** The bracket for gearmotor `g`; a raised one (swerve) is its own configuration. */
export function bracketItem(g: GearmotorSpec, axisH?: number): LibraryItem {
  const b = bracketFor(g, axisH);
  const raised = b.axisH > g.canD / 2 + 7 + 1e-9;
  return {
    config: `${g.label.replace(/ planetary gearmotor$/, "")}${raised ? ` · ${num(b.axisH)} mm high` : ""}`,
    choice: { Motor: g.label },
    vars: { w: mm(b.w), axis_h: mm(b.axisH), drop: mm(b.drop), flange_l: mm(b.flangeL), pilot_d: mm(b.pilotD), face_bc: mm(b.faceBc), face_hole: mm(b.faceHole), hole_s: mm(b.holeS), bearing_d: mm(b.bearingD) },
    designation: `Gearmotor L-bracket for ${g.label}${raised ? ` (${num(b.axisH)} mm)` : ""}`,
    description: `${b.t} mm aluminium L-bracket: ${g.faceThread} face holes on Ø${g.faceBc}, a Ø${b.pilotD} pilot and a pocket for the ${SUPPORT_BEARING[g.key][0]} shaft bearing; top flange ${num(b.axisH)} mm above the axis with 2 × M4 tapped ${b.holeS} mm apart`,
  };
}

const bracketItems = GEARMOTORS.map((g) => bracketItem(g));

export const BRACKET_FAMILY: LibraryFamily = {
  id: "gearmotor-bracket",
  name: "Gearmotor L-bracket",
  category: "drivetrain",
  summary: "Aluminium L-brackets that hang a planetary gearmotor under a base plate, sized to each gearmotor's face.",
  source: "Made to the library gearmotors' faces (pilot, hole circle) with 3 mm body clearance under the plate; 4 mm 6061 plate.",
  keywords: ["bracket", "motor mount", "l bracket", "gearmotor", "mount", "drive", "robot base"],
  frame: "Motor axis Z on the origin; the motor's face sits on z = 0 and the face plate is z = 0 to 4. The top flange's upper face is y = axis height, reaching back over the motor (−Z), with two M4 tapped holes along X.",
  material: "Aluminium 6061",
  pickers: ["Motor"],
  variants: [{
    key: "bracket", tabName: "Gearmotor L-bracket", partName: "Gearmotor L-bracket",
    variables: { t: "4 mm", flange_hole: "3.3 mm", bearing_depth: "2 mm", ...bracketItems[1].vars },
    items: [bracketItems[1], ...bracketItems.filter((_, i) => i !== 1)],
    features: [{ kind: "script", key: "body", name: "L-bracket", source: BRACKET_BODY, values: all(BRACKET_PARAMS), operation: "new" }],
    bores: [{ role: "tapped", size: "M4", family: "iso4762", diameter: 3.3 }],
  }],
  defaultItem: "bracket/36 mm",
  params: BRACKET_PARAMS,
};

// ------------------------------------------------------------------ base plates

const PLATE_PARAMS: ScriptParam[] = [
  len("length", "Length", "400 mm", "Along X (forward)"),
  len("width", "Width", "300 mm", "Along Y"),
  len("t", "Thickness", "5 mm"),
  len("corner_r", "Corner radius", "15 mm"),
  nbr("layout", "Mount layout (0: corners, 1: three at 120°, 2: four at 45°, 3: swerve)", "0"),
  len("hx", "Mount X", "150 mm", "Corners: the mounts' X; radial: the wheel circle's radius (3) or the wheels' X (4); swerve: the steering axes' X"),
  len("hy", "Mount Y", "120 mm", "Corners: the hole rows' Y; radial (4): the wheels' Y; swerve: the steering axes' Y"),
  len("hr", "Mount offset", "-50 mm", "Radial layouts: the hole rows from the wheel centres along the wheels' outward axes"),
  len("hs", "Hole spacing", "30 mm", "Between a mount's two holes"),
  len("hole_d", "Hole diameter", "4.5 mm"),
  len("axis_d", "Steering hole diameter", "13 mm", "Swerve: the steering motor's pilot"),
  len("axis_bc", "Steering hole circle", "28 mm", "Swerve: the steering motor's face holes"),
];

/** Rounded rectangle (a disc for the radial layouts) on z ∈ [0, t], with mount holes made to the layout. */
const PLATE_BODY = source(PLATE_PARAMS, `
const L = p.length, W = p.width, r = Math.min(p.corner_r, L / 2 - 0.1, W / 2 - 0.1);
const layout = Math.round(p.layout);
const outline = layout === 1 || layout === 2
  ? circle({ d: Math.max(L, W) })
  : hull(...[[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([sx, sy]) => translate([sx * (L / 2 - r), sy * (W / 2 - r), 0], circle({ r: r }))));
const plate = extrude({ height: p.t }, outline);
const hole = (x, y, d) => translate([x, y, -1], cylinder({ d: d ?? p.hole_d, h: p.t + 2 }));
const cuts = [];
const pair = (cx, cy, tx, ty) => { cuts.push(hole(cx + tx * p.hs / 2, cy + ty * p.hs / 2), hole(cx - tx * p.hs / 2, cy - ty * p.hs / 2)); };
if (layout === 0) for (const sx of [1, -1]) for (const sy of [1, -1]) pair(sx * p.hx, sy * p.hy, 1, 0);
if (layout === 1 || layout === 2) {
  // Wheel centres: three on a circle of radius hx at 90°, 210° and 330°, or four at (±hx, ±hy); each row hr along its outward axis.
  const centres = layout === 1 ? [90, 210, 330].map((d) => [p.hx * Math.cos((d * Math.PI) / 180), p.hx * Math.sin((d * Math.PI) / 180)]) : [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([sx, sy]) => [sx * p.hx, sy * p.hy]);
  for (const [cx, cy] of centres) {
    const n = Math.hypot(cx, cy) || 1, ux = cx / n, uy = cy / n;
    pair(cx + p.hr * ux, cy + p.hr * uy, -uy, ux);
  }
}
if (layout === 3) for (const sx of [1, -1]) for (const sy of [1, -1]) {
  const cx = sx * p.hx, cy = sy * p.hy;
  cuts.push(hole(cx, cy, p.axis_d));
  for (let k = 0; k < 4; k++) {
    const a = (k * Math.PI) / 2 + Math.PI / 4;
    cuts.push(hole(cx + (p.axis_bc / 2) * Math.cos(a), cy + (p.axis_bc / 2) * Math.sin(a), p.hole_d));
  }
}
// A cable pass-through in the middle.
cuts.push(translate([-15, -10, -1], cube([30, 20, p.t + 2])));
return difference(plate, cuts);
`);

export function plateItem(v: { length: number; width: number; t: number; layout: number; hx: number; hy: number; hr: number; hs: number; holeD: number; axisD?: number; axisBc?: number }): LibraryItem {
  const shape = v.layout === 1 || v.layout === 2 ? `Ø${num(Math.max(v.length, v.width))}` : `${num(v.length)} × ${num(v.width)}`;
  const kind = ["corner mounts", "3 radial mounts", "4 radial mounts", "4 swerve axes"][v.layout] ?? "mounts";
  return {
    config: `${shape} × ${num(v.t)} · ${kind} · ${num(v.hx)}/${num(v.hy)}/${num(v.hr)}/${num(v.hs)}`,
    choice: { Size: `${shape} × ${num(v.t)}` },
    vars: {
      length: mm(v.length), width: mm(v.width), t: mm(v.t), layout: String(v.layout), hx: mm(v.hx), hy: mm(v.hy), hr: mm(v.hr), hs: mm(v.hs), hole_d: mm(v.holeD),
      axis_d: mm(v.axisD ?? 13), axis_bc: mm(v.axisBc ?? 28),
    },
    designation: `Robot base plate ${shape} × ${num(v.t)}`,
    description: `Aluminium base plate ${shape} × ${num(v.t)} mm, rounded corners, ${kind} drilled Ø${num(v.holeD)}, cable pass-through`,
  };
}

const plateDefault = plateItem({ length: 400, width: 300, t: 5, layout: 0, hx: 150, hy: 120, hr: 120, hs: 30, holeD: 4.5 });

export const PLATE_FAMILY: LibraryFamily = {
  id: "base-plate",
  name: "Robot base plate",
  category: "drivetrain",
  summary: "A mobile robot's chassis plate made to size, drilled for gearmotor brackets at the corners, at 120° or 45°, or for four swerve modules.",
  source: "Made to size; 5 mm 6061 plate, Ø4.5 clearance holes for M4.",
  keywords: ["plate", "chassis", "base", "frame", "robot base", "mobile base", "deck"],
  frame: "Top face up: the plate is z = 0 to its thickness, centred on the origin, length along X (forward).",
  material: "Aluminium 6061",
  pickers: ["Size"],
  variants: [{
    key: "plate", tabName: "Robot base plate", partName: "Robot base plate",
    variables: { corner_r: "15 mm", ...plateDefault.vars },
    items: [plateDefault],
    features: [{ kind: "script", key: "body", name: "Base plate", source: PLATE_BODY, values: all(PLATE_PARAMS), operation: "new" }],
  }],
  defaultItem: `plate/${plateDefault.config}`,
  params: PLATE_PARAMS,
  custom: {
    label: "Made to size (corner mounts)",
    fields: [
      { key: "length", label: "Length", unit: "mm", default: 400, min: 100, max: 2000, step: 1 },
      { key: "width", label: "Width", unit: "mm", default: 300, min: 100, max: 2000, step: 1 },
      { key: "t", label: "Thickness", unit: "mm", default: 5, min: 2, max: 20, step: 0.5, options: [3, 4, 5, 6, 8, 10] },
      { key: "hx", label: "Mount X", unit: "mm", default: 150, min: 0, max: 1000, step: 0.5 },
      { key: "hy", label: "Mount Y", unit: "mm", default: 120, min: 0, max: 1000, step: 0.5 },
    ],
    make: (v) => ({ variant: "plate", item: plateItem({ length: v.length, width: v.width, t: v.t, layout: 0, hx: v.hx, hy: v.hy, hr: 0, hs: 30, holeD: 4.5 }) }),
  },
};

// ------------------------------------------------------------------ swerve turntables

const TURNTABLE_PARAMS: ScriptParam[] = [
  len("d", "Diameter", "90 mm"),
  len("t", "Thickness", "5 mm"),
  len("boss_d", "Boss diameter", "20 mm"),
  len("boss_l", "Boss length", "10 mm"),
  len("bore", "Steering shaft bore", "8 mm"),
  len("hy", "Bracket hole row", "10 mm", "Y of the bracket's two holes"),
  len("hs", "Bracket hole spacing", "30 mm"),
  len("hole_d", "Bracket hole diameter", "4.5 mm"),
];

const TURNTABLE_BODY = source(TURNTABLE_PARAMS, `
const body = union(translate([0, 0, -p.t], cylinder({ d: p.d, h: p.t })), cylinder({ d: p.boss_d, h: p.boss_l }));
const cuts = [translate([0, 0, -p.t - 1], cylinder({ d: p.bore, h: p.t + p.boss_l + 2 }))];
for (const x of [-p.hs / 2, p.hs / 2]) cuts.push(translate([x, p.hy, -p.t - 1], cylinder({ d: p.hole_d, h: p.t + 2 })));
// M3 set screw across the boss.
cuts.push(translate([0, 0, p.boss_l / 2], rotate([0, 90, 0], cylinder({ d: 2.5, h: p.boss_d }))));
return difference(body, cuts);
`);

export function turntableItem(v: { d: number; bore: number; hy: number; hs: number }): LibraryItem {
  return {
    config: `Ø${num(v.d)} · ${num(v.bore)} mm bore · ${num(v.hy)}/${num(v.hs)}`,
    choice: { Size: `Ø${num(v.d)}` },
    vars: { d: mm(v.d), bore: mm(v.bore), hy: mm(v.hy), hs: mm(v.hs) },
    designation: `Swerve turntable Ø${num(v.d)}, ${num(v.bore)} mm bore`,
    description: `Swerve module steering plate Ø${num(v.d)} × 5 mm with a clamping boss for a ${num(v.bore)} mm steering shaft and a gearmotor bracket's hole pair`,
  };
}

const turntableDefault = turntableItem({ d: 90, bore: 8, hy: 10, hs: 30 });

export const TURNTABLE_FAMILY: LibraryFamily = {
  id: "swerve-turntable",
  name: "Swerve turntable",
  category: "drivetrain",
  summary: "The steering plate of a swerve module: a disc under the base plate that carries the drive gearmotor's bracket and turns on the steering motor's shaft.",
  source: "Made to the library gearmotor brackets; 5 mm 6061 plate.",
  keywords: ["swerve", "turntable", "steering", "module", "slewing", "robot base"],
  frame: "Steering axis Z on the origin; the disc is z = −5 to 0 (the bracket bolts to its underside), the boss rises from z = 0 to the steering shaft above.",
  material: "Aluminium 6061",
  pickers: ["Size"],
  variants: [{
    key: "turntable", tabName: "Swerve turntable", partName: "Swerve turntable",
    variables: { t: "5 mm", boss_d: "20 mm", boss_l: "10 mm", hole_d: "4.5 mm", ...turntableDefault.vars },
    items: [turntableDefault],
    features: [{ kind: "script", key: "body", name: "Turntable", source: TURNTABLE_BODY, values: all(TURNTABLE_PARAMS), operation: "new" }],
  }],
  defaultItem: `turntable/${turntableDefault.config}`,
  params: TURNTABLE_PARAMS,
};

// ------------------------------------------------------------------ tank tracks

const LINK_PARAMS: ScriptParam[] = [
  len("pitch", "Pitch", "25 mm"),
  len("w", "Width", "60 mm"),
  len("t", "Thickness", "6 mm"),
  len("grouser", "Grouser height", "4 mm"),
  len("window", "Window width", "12 mm", "Across the link; the sprocket tooth drives here"),
];

/**
 * A single-pin link along X from the pin at x = 0 to the next at x = pitch,
 * width along Z (the sprocket axis), the ground side towards −Y with a
 * grouser across it, the sprocket side +Y with the drive window.
 */
const LINK_BODY = source(LINK_PARAMS, `
const P = p.pitch, h = p.w / 2, t = p.t, kr = t / 2;
const pad = translate([kr * 0.6, -t / 2, -h], cube([P - 1.2 * kr, t, p.w]));
const third = p.w / 3;
// Knuckles: the outer thirds at x = 0, the middle third at x = P (the next link's outer knuckles fit round it).
const k0 = [translate([0, 0, -h], cylinder({ r: kr, h: third - 0.5 })), translate([0, 0, h - third + 0.5], cylinder({ r: kr, h: third - 0.5 }))];
const k1 = translate([P, 0, -third / 2], cylinder({ r: kr, h: third }));
const grouser = translate([P / 2 - 2, -t / 2 - p.grouser, -h], cube([4, p.grouser + 0.5, p.w]));
const win = translate([P / 2 - p.window / 2 * 0.6, -t, -p.window / 2], cube([p.window * 0.6, 2 * t, p.window]));
const pins = [translate([0, 0, -h - 1], cylinder({ d: 2.5, h: p.w + 2 }))];
return difference(union(pad, k0, k1, grouser), win, pins);
`);

/** [pitch, width, thickness, grouser, window, kg]. */
const LINKS: [number, number, number, number, number, number][] = [[20, 50, 5, 3, 10, 0.012], [25, 60, 6, 4, 12, 0.02], [32, 80, 8, 5, 16, 0.04]];

const linkItems: LibraryItem[] = LINKS.map(([pitch, w, t, g, win, kg]) => ({
  config: `${pitch} mm pitch × ${w}`,
  choice: { Size: `${pitch} mm pitch × ${w}` },
  vars: { pitch: mm(pitch), w: mm(w), t: mm(t), grouser: mm(g), window: mm(win) },
  designation: `Track link ${pitch} mm pitch × ${w}`,
  description: `Single-pin track link, ${pitch} mm pitch, ${w} mm wide, ${g} mm grouser, centre drive window`,
  mass: kg,
}));

export const TRACK_LINK_FAMILY: LibraryFamily = {
  id: "track-link",
  name: "Track link",
  category: "drivetrain",
  summary: "Single-pin tank track segments, 20, 25 and 32 mm pitch, with a grouser and a centre drive window for the sprocket teeth.",
  source: "Single-pin rubber-pad track link proportions (pad = pitch, knuckles in thirds); catalogue masses.",
  keywords: ["track", "tank", "tread", "crawler", "link", "segment", "caterpillar", "robot"],
  frame: "Pitch line along X from the pin at x = 0 to the next pin at x = pitch; width along Z (parallel to the sprocket axis), centred; the ground side (grouser) towards −Y.",
  material: "Acetal (POM)",
  pickers: ["Size"],
  variants: [{
    key: "link", tabName: "Track link", partName: "Track link",
    variables: { ...linkItems[1].vars },
    items: [linkItems[1], ...linkItems.filter((_, i) => i !== 1)],
    features: [{ kind: "script", key: "body", name: "Track link", source: LINK_BODY, values: all(LINK_PARAMS), operation: "new" }],
  }],
  defaultItem: "link/25 mm pitch × 60",
  params: LINK_PARAMS,
};

const SPROCKET_PARAMS: ScriptParam[] = [
  cnt("teeth", "Teeth", "12"),
  len("pitch", "Track pitch", "25 mm"),
  len("tooth_w", "Tooth width", "10 mm", "Fits the link's window"),
  len("hub_d", "Hub diameter", "30 mm"),
  len("hub_l", "Hub length", "30 mm"),
  len("bore", "Bore", "8.2 mm"),
  len("bc", "Bolt circle", "24 mm"),
  len("bolt_d", "Bolt hole diameter", "3.4 mm"),
];

/** Teeth stand on the pitch circle midway between pins; the links' pins sit on the pitch circle. */
const SPROCKET_BODY = source(SPROCKET_PARAMS, `
const N = Math.max(6, Math.round(p.teeth)), rp = p.pitch / (2 * Math.sin(Math.PI / N));
const root = rp - p.pitch * 0.15, tip = rp + p.pitch * 0.35, half = (Math.PI / N) * 0.45;
const pts = [];
for (let k = 0; k < N; k++) {
  const a = (k * 2 * Math.PI) / N;
  for (const [r, da] of [[root, -Math.PI / N], [root, -half], [tip, -half * 0.45], [tip, half * 0.45], [root, half]]) pts.push([r * Math.cos(a + da), r * Math.sin(a + da)]);
}
const wheel = translate([0, 0, -p.tooth_w / 2], extrude({ height: p.tooth_w }, polygon(pts)));
const flanges = [-1, 1].map((s) => translate([0, 0, s > 0 ? p.tooth_w / 2 : -p.tooth_w / 2 - 3], cylinder({ r: root - 2, h: 3 })));
const hub = translate([0, 0, -p.hub_l / 2], cylinder({ d: p.hub_d, h: p.hub_l }));
return difference(union(wheel, flanges, hub), hubCuts(p, p.hub_l / 2));
`, HUB_CUTS);

/** Pitch radius of a sprocket for a track of `pitch` with `teeth`. */
export const sprocketPitchRadius = (pitch: number, teeth: number) => pitch / (2 * Math.sin(Math.PI / teeth));

const sprocketItems: LibraryItem[] = LINKS.flatMap(([pitch, w]) => [10, 12, 14].map((n): LibraryItem => ({
  config: `${n}T · ${pitch} mm pitch`,
  choice: { Pitch: `${pitch} mm`, Teeth: `${n}T` },
  vars: { teeth: String(n), pitch: mm(pitch), tooth_w: mm(Math.round(w / 5)), hub_l: mm(Math.round(w / 2)) },
  designation: `Track sprocket ${n}T, ${pitch} mm pitch`,
  description: `Drive sprocket for ${pitch} mm pitch track links, ${n} teeth (pitch Ø${num(Math.round(2 * sprocketPitchRadius(pitch, n) * 10) / 10)} mm), 8.2 mm bore, 4 × Ø3.4 on Ø24`,
})));
const sprocketBase = sprocketItems.findIndex((i) => i.config === "12T · 25 mm pitch");

export const SPROCKET_FAMILY: LibraryFamily = {
  id: "track-sprocket",
  name: "Track sprocket",
  category: "drivetrain",
  summary: "Drive and idler sprockets for the track links: 10, 12 and 14 teeth at 20, 25 and 32 mm pitch, with flanges and a hub-adapter bolt circle.",
  source: "Pitch radius p / (2·sin(π/N)); teeth proportioned to the link windows; flanges keep the track on.",
  keywords: ["sprocket", "track", "tank", "drive sprocket", "idler", "crawler", "tread"],
  frame: "Spin axis Z on the origin, the teeth's mid-plane at z = 0 (the origin is the sprocket centre); tooth 0 points along +X. The hub's −Z face bolts to a hub adapter (4 holes at 45° on the bolt circle).",
  material: "Aluminium 6061",
  pickers: ["Pitch", "Teeth"],
  variants: [{
    key: "sprocket", tabName: "Track sprocket", partName: "Track sprocket",
    variables: { hub_d: "30 mm", bore: "8.2 mm", bc: "24 mm", bolt_d: "3.4 mm", ...sprocketItems[sprocketBase].vars },
    items: [sprocketItems[sprocketBase], ...sprocketItems.filter((_, i) => i !== sprocketBase)],
    features: [{ kind: "script", key: "body", name: "Sprocket", source: SPROCKET_BODY, values: all(SPROCKET_PARAMS), operation: "new" }],
  }],
  defaultItem: "sprocket/12T · 25 mm pitch",
  params: SPROCKET_PARAMS,
};

export const DRIVETRAIN_FAMILIES: readonly LibraryFamily[] = [
  TRACTION_WHEEL_FAMILY, OMNI_WHEEL_FAMILY, MECANUM_WHEEL_FAMILY, PNEUMATIC_WHEEL_FAMILY, HUB_FAMILY,
  BRACKET_FAMILY, PLATE_FAMILY, TURNTABLE_FAMILY, TRACK_LINK_FAMILY, SPROCKET_FAMILY,
];
