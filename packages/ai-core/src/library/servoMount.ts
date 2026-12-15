/**
 * The servo mount generator: one feature that cuts a servo's mount into a
 * part, parametric on the servo (gap #3 of the SO-101 report). Pick a flat
 * face, and a round edge, hole or point for the servo's axis; one custom
 * feature replaces the ten or so a bracket needs by hand.
 *
 * Three mounts, as the SO-101's brackets use them:
 * - Case pocket: the servo sunk into the part to its top face (or to its
 *   ears), with clearance all round, and the screw pattern of its underside
 *   (or its ears) drilled for its screws.
 * - Holder plate: a plate over the servo's top: clearance holes on its
 *   top-face screw pattern and a hole the horn passes through.
 * - Horn plate: a bracket bolted to the horn: the horn recess, the bolt
 *   circle as counterbored clearance holes, and a centre bore.
 *
 * It is a GraphiScript feature (the `remove` operation) placed on the face
 * (crates/gc-features: `placement`, `placement_axis`, `placement_angle`,
 * `placement_flip`), so it follows the face when the part changes, and
 * every size is a parameter in its dialog. The servo's dimensions are
 * written in from the library's servo recipe, so the mount and the servo
 * the assembly inserts agree.
 */
import type { Feature, Op, ParamValue } from "../types";
import { recipeValue } from "./preview";
import { len, nbr, source } from "./recipe";
import type { LibraryPick } from "./types";
import type { PlanContext } from "./plan";

export type MountKind = "pocket" | "holder" | "horn";
export const MOUNT_KINDS: { value: MountKind; code: number; label: string; help: string }[] = [
  { value: "pocket", code: 0, label: "Case pocket", help: "The servo sinks into the part to its top face, or to its ears, with its underside's screw holes drilled" },
  { value: "holder", code: 1, label: "Holder plate", help: "A plate over the servo's top: its top-face screw holes and a hole for the horn" },
  { value: "horn", code: 2, label: "Horn plate", help: "A bracket on the horn: the horn recess, its bolt circle counterbored, and a centre bore" },
];

const MOUNT_PARAMS = [
  nbr("mount", "Mount (0 case pocket, 1 holder plate, 2 horn plate)", "0"),
  len("clearance", "Clearance", "0.3 mm", "All round the case, the horn and the ridge"),
  len("depth", "Pocket depth", "0 mm", "0: the servo's whole depth"),
  len("plate", "Plate thickness", "4 mm", "Holder and horn plates: how deep their holes go"),
  len("screw_clear", "Screw clearance Ø", "2.2 mm"),
  len("screw_depth", "Screw hole depth", "6 mm", "Below the pocket floor, or through the plate"),
  len("cbore_d", "Counterbore Ø", "6.5 mm", "Horn plate"),
  len("cbore_depth", "Counterbore depth", "2.5 mm", "Horn plate, from the far face"),
  len("horn_recess", "Horn recess depth", "0 mm", "Horn plate"),
  len("horn_clear", "Horn screw clearance Ø", "3.2 mm"),
  len("centre_d", "Centre bore Ø", "6 mm", "Horn plate"),
  len("case_l", "Case length", "45.4 mm"),
  len("case_w", "Case width", "24.8 mm"),
  len("case_h", "Case height", "28.8 mm"),
  len("out_x", "Output offset", "12.5 mm"),
  len("under", "Below the case", "5 mm", "Covers, pins and idler under the case's bottom face"),
  len("ear_l", "Length over the ears", "0 mm"),
  len("ear_t", "Ear thickness", "0 mm"),
  len("ear_z", "Ear top", "0 mm"),
  len("ear_hole_x", "Ear hole spacing along X", "0 mm"),
  len("ear_hole_y", "Ear hole spacing along Y", "0 mm"),
  len("top_x0", "Top screw holes: first X", "0 mm"),
  len("top_x1", "Top screw holes: second X", "0 mm"),
  len("bot_x0", "Underside screw holes: first X", "0 mm"),
  len("bot_x1", "Underside screw holes: second X", "0 mm"),
  len("hole_y", "Screw hole spacing along Y", "0 mm"),
  len("horn_d", "Horn diameter", "19.2 mm"),
  len("horn_bc", "Horn bolt circle", "14 mm"),
  len("horn_hole_a", "Horn hole angle", "45 mm", "Degrees"),
  len("top_d", "Hole for the horn (holder plate)", "21 mm"),
];

/**
 * In the mount's frame: z = 0 is the picked face, +Z points out of the part,
 * the output axis is the Z axis. The case pocket keeps the servo's own
 * frame (the case below, along -X); the plates see the servo from above,
 * turned over about X, which mirrors Y only, and every pattern is
 * symmetric in Y.
 */
const MOUNT_BODY = source(MOUNT_PARAMS, `
const c = p.clearance, cx = -p.out_x, hw = p.case_w / 2 + c;
const box = (ax, bx, ay, by, az, bz) => translate([ax, ay, az], cube([bx - ax, by - ay, bz - az]));
const holes = (xs, ys, d, z0, z1) => xs.filter((x) => x !== 0).flatMap((x) => ys.map((y) => translate([x, y, z0], cylinder({ d: d, h: z1 - z0 }))));
const ys = p.hole_y > 0 ? [-p.hole_y / 2, p.hole_y / 2] : [0];
const cuts = [];
const kind = Math.round(p.mount);
if (kind === 0) {
  const eared = p.ear_l > p.case_l && p.ear_t > 0;
  // An eared servo hangs from its ears: their underside is on the face.
  const sink = eared ? p.ear_t - p.ear_z : 0;
  const full = p.case_h + p.under;
  const deep = p.depth > 0 ? p.depth : full - sink + c;
  cuts.push(box(cx - p.case_l / 2 - c, cx + p.case_l / 2 + c, -hw, hw, -deep, 1));
  if (eared) {
    const ex = p.ear_hole_x > 0 ? [cx - p.ear_hole_x / 2, cx + p.ear_hole_x / 2] : [];
    const ey = p.ear_hole_y > 0 ? [-p.ear_hole_y / 2, p.ear_hole_y / 2] : [0];
    cuts.push(...holes(ex, ey, p.screw_clear, -p.screw_depth, 0.01));
  } else {
    // The underside's screw holes, from the pocket floor on down, when the pocket takes the whole case.
    if (deep >= p.case_h) cuts.push(...holes([p.bot_x0, p.bot_x1], ys, p.screw_clear, -deep - p.screw_depth, -deep + 0.01));
  }
} else if (kind === 1) {
  cuts.push(...holes([p.top_x0, p.top_x1], ys, p.screw_clear, -p.plate - 1, 1));
  cuts.push(translate([0, 0, -p.plate - 1], cylinder({ d: p.top_d, h: p.plate + 2 })));
} else {
  const r = p.horn_recess;
  if (r > 0) cuts.push(translate([0, 0, -r], cylinder({ d: p.horn_d + 2 * c, h: r + 1 })));
  for (let i = 0; i < 4; i++) {
    const a = ((p.horn_hole_a + 90 * i) * Math.PI) / 180, x = (p.horn_bc / 2) * Math.cos(a), y = (p.horn_bc / 2) * Math.sin(a);
    cuts.push(translate([x, y, -p.plate - 1], cylinder({ d: p.horn_clear, h: p.plate + 2 })));
    if (p.cbore_depth > 0) cuts.push(translate([x, y, -p.plate - 1], cylinder({ d: p.cbore_d, h: p.cbore_depth + 1 })));
  }
  if (p.centre_d > 0) cuts.push(translate([0, 0, -p.plate - 1], cylinder({ d: p.centre_d, h: p.plate + 2 })));
}
return union(cuts);
`);

export interface MountPlacement {
  /** A flat face or a plane: the mount's z = 0. */
  face: string;
  /** A round edge or face, an axis, or a sketch point: where the servo's axis meets the face. */
  axis?: string;
  /** Degrees about the face's normal. */
  angle?: number;
  flip?: boolean;
}

export interface MountOptions {
  kind: MountKind;
  clearance?: number;
  /** Pocket depth (0: the whole servo) or plate thickness, mm. */
  depth?: number;
  plate?: number;
  hornRecess?: number;
}

/** The mount script's values for a library servo pick, from its recipe. */
export function mountValues(pick: LibraryPick, o: MountOptions): Record<string, string> {
  const vars = { ...pick.variant.variables, ...pick.item.vars };
  const v = (k: string, d = 0) => (Object.prototype.hasOwnProperty.call(vars, k) ? recipeValue(vars[k], vars) : d);
  // The screw holes the servo's recipe drills (STS3215's Hole features), as their X positions and Y spacing.
  const pts = (key: string) => {
    const f = pick.variant.features.find((x) => x.kind === "points" && x.key === key);
    return f?.kind === "points" ? f.points : [];
  };
  const top = pts("toppts"), bot = pts("botpts");
  const xsOf = (ps: [number, number][]) => [...new Set(ps.map(([x]) => x))];
  const yOf = (ps: [number, number][]) => (ps.length ? 2 * Math.max(...ps.map(([, y]) => Math.abs(y))) : 0);
  const [tx0 = 0, tx1 = 0] = xsOf(top), [bx0 = 0, bx1 = 0] = xsOf(bot);
  const under = Math.max(v("base_h") + v("conn_h"), v("pin_l"), v("idler_d") > 0 ? v("idler_gap") + v("idler_t") + v("idler_boss_h") : 0);
  const c = o.clearance ?? 0.3;
  const mm = (n: number) => `${Math.round(n * 1000) / 1000} mm`;
  const kind = MOUNT_KINDS.find((k) => k.value === o.kind)!;
  // A screw's clearance: an STS3215's #1 thread-forming screws pass Ø2.2; an eared hobby servo's screws its ear hole.
  const screwClear = top.length || bot.length ? 2.2 : Math.max(1.6, v("ear_hole_d") - 0.4);
  return {
    mount: String(kind.code), clearance: mm(c), depth: mm(o.depth ?? 0), plate: mm(o.plate ?? 4), screw_clear: mm(screwClear), screw_depth: "6 mm",
    cbore_d: "6.5 mm", cbore_depth: mm(Math.min(2.5, (o.plate ?? 4) / 2)), horn_recess: mm(o.hornRecess ?? 0), horn_clear: "3.2 mm",
    centre_d: mm(Math.max(v("spline_d"), 3.2) + 2 * c),
    case_l: mm(v("case_l")), case_w: mm(v("case_w")), case_h: mm(v("case_h")), out_x: mm(v("out_x")), under: mm(under),
    ear_l: mm(v("ear_l")), ear_t: mm(v("ear_t")), ear_z: mm(v("ear_z")), ear_hole_x: mm(v("ear_hole_x")), ear_hole_y: mm(v("ear_hole_y")),
    top_x0: mm(tx0), top_x1: mm(tx1), bot_x0: mm(bx0), bot_x1: mm(bx1), hole_y: mm(yOf(top.length ? top : bot)),
    horn_d: mm(v("horn_d") || v("tower_d")), horn_bc: mm(v("horn_bc", 14)), horn_hole_a: mm(v("horn_hole_a", 45)),
    top_d: mm(Math.max(v("horn_d"), v("tower_d")) + 2 * c + 1),
  };
}

/** The ops that add a servo mount feature to Component `tabId`: one feature, one undo step. */
export function planServoMount(ctx: PlanContext, tabId: string, pick: LibraryPick, at: MountPlacement, o: MountOptions): { ops: Op[]; feature: Feature } {
  const tab = ctx.doc.tabs[tabId];
  if (tab?.kind.type !== "part_studio") throw new Error(`${tab?.name ?? tabId} is not a Component`);
  if (!at.face) throw new Error("Pick a flat face for the mount");
  const ps = tab.kind as { features: Record<string, Feature> };
  const last = Object.values(ps.features).reduce<string | null>((m, f) => (m == null || f.order > m ? f.order : m), null);
  const kind = MOUNT_KINDS.find((k) => k.value === o.kind)!;
  const params: Record<string, ParamValue> = {
    source: { t: "text", v: MOUNT_BODY },
    values: { t: "json", v: mountValues(pick, o) },
    operation: { t: "choice", v: "remove" },
    placement: { t: "refs", v: [at.face] },
    ...(at.axis ? { placement_axis: { t: "refs", v: [at.axis] } } : {}),
    placement_angle: { t: "expr", v: `${at.angle ?? 0} deg` },
    placement_flip: { t: "bool", v: !!at.flip },
  };
  const feature: Feature = { id: ctx.newId("f"), name: `Servo mount (${pick.variant.partName.replace(/ servo$/, "")}, ${kind.label.toLowerCase()})`, order: ctx.between(last, null), kind: "script", suppressed: false, params };
  return { ops: [{ op: "add_feature", tab: tabId, feature }], feature };
}

export { MOUNT_BODY as SERVO_MOUNT_SOURCE, MOUNT_PARAMS as SERVO_MOUNT_PARAMS };
