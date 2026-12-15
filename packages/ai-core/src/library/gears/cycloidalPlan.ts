/**
 * The cycloidal-stage wizard as document ops: a pin housing (the frame) with
 * its ring pins, an eccentric input shaft, the disc on its eccentric bearing,
 * an output flange carrying the output pins in the disc's holes, and a
 * cross-roller bearing between flange and housing. Joints: input and output
 * revolutes against the housing, the disc's revolute on the eccentric, and a
 * Cycloidal relation (output = −input/lobes, the disc turning with the
 * output).
 *
 * Layout (the stage's frame, axis Z): housing from z = 0 to H = disc + 2 mm,
 * the disc from z = 1, the flange from H + 0.5 with its pins hanging down
 * through the disc, the eccentric shaft's stub 12 mm below z = 0. At home the
 * eccentric points along +X and the disc has a valley on the pin at (R, 0)
 * (gears/cycloid.ts).
 */
import { assemblyData, type M16 } from "../../assembly";
import type { Op } from "../../types";
import { allPicks, familyById } from "../catalog";
import { CROSS_ROLLER, crossRollerItem, discItem, dowelItem, eccentricItem, flangeItem, housingItem, type DiscSize } from "../families/geartrain";
import { instanceName, planLibraryTab, withPlanned, type PlanContext } from "../plan";
import type { LibraryItem, LibraryPick } from "../types";
import { checkCycloid, type CycloidCheck } from "./cycloid";
import { nextStageName, type MechanismRecord } from "./planetaryPlan";

export interface CycloidalOptions {
  /** Ring pins (the disc gets one lobe fewer). */
  pins: number;
  /** Ring-pin circle radius R, mm. */
  pinCircle: number;
  pinD: number;
  ecc: number;
  /** Profile modification (play), mm. */
  clearance?: number;
  discThickness?: number;
  outputPins?: number;
  outputPinD?: number;
  inputShaftD?: number;
  position?: [number, number, number];
  drivenBy?: string;
  name?: string;
}

export interface CycloidalPlan {
  ops: Op[];
  check: CycloidCheck;
  record: MechanismRecord;
  parts: { role: string; name: string; designation: string }[];
  summary: string;
  notes: string[];
  sizes: ReturnType<typeof cycloidalSizes>;
}

const r6 = (n: number) => Math.round(n * 1e6) / 1e6;
const half = (n: number) => Math.round(n * 2) / 2;
const T = (at: [number, number, number], deg = 0): M16 => {
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return [c, -s, 0, at[0], s, c, 0, at[1], 0, 0, 1, at[2], 0, 0, 0, 1];
};

/** The smallest deep-groove bearing whose bore takes a cam of at least `minBore` and no wider than `maxB`. */
function eccentricBearing(minBore: number, maxB: number): { pick: LibraryPick; d: number; D: number; B: number } | null {
  const fam = familyById("ball-bearing");
  if (!fam) return null;
  const fits = allPicks(fam)
    .filter((p) => p.variant.key === "deep-groove")
    .map((p) => ({ pick: p, d: parseFloat(p.item.vars.bore), D: parseFloat(p.item.vars.od), B: parseFloat(p.item.vars.width) }))
    .filter((b) => b.d >= minBore - 1e-9 && b.B <= maxB + 1e-9);
  fits.sort((a, b) => a.D - b.D || a.d - b.d);
  return fits[0] ?? null;
}

export function cycloidalSizes(o: CycloidalOptions) {
  const c = o.clearance ?? 0.05, t = o.discThickness ?? 6, outN = o.outputPins ?? 6, outPinD = o.outputPinD ?? 4, shaftD = o.inputShaftD ?? 6;
  const H = t + 2;
  const camMin = 2 * (o.ecc + shaftD / 2 + 0.5);
  const bearing = eccentricBearing(camMin, t);
  const bore = bearing ? bearing.D : camMin + 1;
  const minR = o.pinCircle - o.pinD / 2 - o.ecc - c;
  const outHole = r6(outPinD + 2 * o.ecc + 2 * c);
  const outR = half((bore / 2 + minR) / 2);
  const flangeMin = 2 * (outR + outPinD / 2 + 3);
  const crb = CROSS_ROLLER.find(([, d]) => d >= flangeMin) ?? CROSS_ROLLER[CROSS_ROLLER.length - 1];
  const housingOD = Math.ceil(Math.max(2 * (o.pinCircle + o.pinD / 2 + Math.max(5, o.pinD)), crb[2] + 4));
  const disc: DiscSize = { pins: o.pins, R: o.pinCircle, pinD: o.pinD, e: o.ecc, clearance: c, t, bore, outN, outPcd: 2 * outR, outHole };
  return { c, t, H, outN, outPinD, shaftD, bearing, cam: bearing ? bearing.d : camMin, bore, outR, outHole, crb, flangeOD: crb[1], housingOD, disc, flangeT: crb[3] };
}

export function cycloidalSpan(o: CycloidalOptions): [number, number] {
  const s = cycloidalSizes(o);
  return [-12, s.H + 0.5 + s.flangeT + 8];
}

export function planCycloidal(ctx: PlanContext, assemblyTab: string, o: CycloidalOptions, existing?: MechanismRecord): CycloidalPlan {
  if (!Number.isInteger(o.pins) || o.pins < 4) throw new Error(`pins: at least 4 ring pins (got ${o.pins})`);
  if (!(o.pinCircle > 0) || !(o.pinD > 0) || !(o.ecc > 0)) throw new Error("pin circle, pin diameter and eccentricity must be positive");
  const tab = ctx.doc.tabs[assemblyTab];
  if (tab?.kind.type !== "assembly") throw new Error(`${tab?.name ?? assemblyTab} is not an assembly`);
  const d = assemblyData((tab.kind as { collections?: Record<string, Record<string, unknown>> }).collections);
  const S = cycloidalSizes(o);
  const check = checkCycloid({ pins: o.pins, R: o.pinCircle, r: o.pinD / 2, e: o.ecc, clearance: S.c }, { count: S.outN, R: S.outR, r: S.outPinD / 2, hole: S.outHole / 2 }, 36, S.bore / 2);
  const notes: string[] = [];
  if (!S.bearing) notes.push(`No ball bearing takes a Ø${S.cam.toFixed(1)} eccentric within the ${S.t} mm disc: the disc runs on the cam directly`);
  const at = o.position ?? existing?.position ?? [0, 0, 0];
  const P = (x: number, y: number, z: number): [number, number, number] => [at[0] + x, at[1] + y, at[2] + z];

  let doc = ctx.doc;
  const ops: Op[] = [];
  const tabOf = (pick: LibraryPick) => {
    const plan = planLibraryTab({ ...ctx, doc }, pick);
    ops.push(...plan.ops);
    doc = withPlanned(doc, plan.ops);
    return { tab: plan.tabId, part: plan.partId, configuration: plan.configuration, designation: pick.item.designation };
  };
  const lib = (familyId: string, item: LibraryItem) => {
    const fam = familyById(familyId)!;
    return tabOf({ family: fam, variant: fam.variants[0], item });
  };
  const housingP = lib("cycloidal-housing", housingItem(o.pins, o.pinCircle, o.pinD, S.housingOD, S.H));
  const ringPinP = lib("dowel-pin", dowelItem(o.pinD, S.H));
  const discP = lib("cycloidal-disc", discItem(S.disc));
  const shaftLen = 12 + S.H + 2;
  const eccP = lib("eccentric-shaft", eccentricItem(S.shaftD, shaftLen, S.cam, 13, S.t, o.ecc));
  const flangeP = lib("output-flange", flangeItem(S.flangeOD, S.flangeT, S.shaftD + 0.5, S.outN, 2 * S.outR, S.outPinD));
  const outPinLen = r6(S.flangeT + 0.5 + S.t + 1);
  const outPinP = lib("dowel-pin", dowelItem(S.outPinD, outPinLen));
  const crbP = lib("cross-roller-bearing", crossRollerItem(S.crb));
  const bearingP = S.bearing ? tabOf(S.bearing.pick) : null;

  const ids = { inst: { ...(existing?.instances ?? {}) }, mate: { ...(existing?.mates ?? {}) }, conn: { ...(existing?.connectors ?? {}) }, group: { ...(existing?.groups ?? {}) } };
  const used = { inst: new Set<string>(), mate: new Set<string>(), conn: new Set<string>(), group: new Set<string>() };
  type Bag = keyof typeof ids;
  const idOf = (bag: Bag, role: string, prefix: string) => {
    used[bag].add(role);
    return (ids[bag][role] ??= ctx.newId(prefix));
  };
  const entry = (collection: string, id: string, value: unknown): Op => ({ op: "set_entry", tab: assemblyTab, collection, id, value });
  const taken = Object.values(d.instances).filter((i) => !existing || !Object.values(existing.instances).includes(i.id)).map((i) => i.name);
  const parts: CycloidalPlan["parts"] = [];
  const place = (role: string, part: ReturnType<typeof lib>, transform: M16, fixed = false) => {
    const id = idOf("inst", role, "i");
    const old = d.instances[id];
    const name = old?.name ?? instanceName(part.designation, taken);
    if (!old) taken.push(name);
    parts.push({ role, name, designation: part.designation });
    ops.push(entry("instances", id, { id, name, kind: "part", source: { document: ctx.doc.id, tab: part.tab, part: part.part, configuration: part.configuration }, transform, fixed, suppressed: false, hidden: false }));
    return id;
  };
  const housing = place("housing", housingP, T(P(0, 0, 0)), true);
  const ringPins = Array.from({ length: o.pins }, (_, j) => {
    const a = (2 * Math.PI * j) / o.pins;
    return place(`ring_pin:${j}`, ringPinP, T(P(o.pinCircle * Math.cos(a), o.pinCircle * Math.sin(a), 0)));
  });
  const ecc = place("eccentric", eccP, T(P(0, 0, -12)));
  const disc = place("disc", discP, T(P(o.ecc, 0, 1)));
  const eb = bearingP && S.bearing ? place("eccentric_bearing", bearingP, T(P(o.ecc, 0, 1 + (S.t - S.bearing.B) / 2))) : null;
  const flangeZ = S.H + 0.5;
  const flange = place("flange", flangeP, T(P(0, 0, flangeZ)));
  const outPins = Array.from({ length: S.outN }, (_, j) => {
    const a = (2 * Math.PI * j) / S.outN;
    return place(`output_pin:${j}`, outPinP, T(P(S.outR * Math.cos(a), S.outR * Math.sin(a), flangeZ + S.flangeT - outPinLen)));
  });
  const crb = place("cross_roller", crbP, T(P(0, 0, flangeZ)));

  const conn = (role: string, instance: string, origin: [number, number, number]) => {
    const id = idOf("conn", role, "c");
    ops.push(entry("connectors", id, { id, instance, origin, x_axis: [1, 0, 0], z_axis: [0, 0, 1] }));
    return id;
  };
  const label = o.name ?? existing?.name ?? nextStageName(d, "Cycloidal");
  const mate = (role: string, a: string, b: string, name: string) => {
    const id = idOf("mate", role, "m");
    ops.push(entry("mates", id, { id, name, kind: "revolute", a, b, offset: [0, 0, 0], angle_offset: 0, flip: false, limits: [], suppressed: false }));
    return id;
  };
  const mates: Record<string, string> = {};
  if (!o.drivenBy) mates.input = mate("input", conn("frame:input", housing, [0, 0, 0]), conn("input", ecc, [0, 0, 12]), `${label} input`);
  mates.disc = mate("disc", conn("cam", ecc, [o.ecc, 0, 13]), conn("disc", disc, [0, 0, 0]), `${label} disc`);
  mates.output = mate("output", conn("frame:output", housing, [0, 0, flangeZ]), conn("output", flange, [0, 0, 0]), `${label} output`);

  const own = new Set([...Object.values(existing?.instances ?? {}), ...Object.values(ids.inst)]);
  const group = (role: string, name: string, members: string[]) => {
    const id = idOf("group", role, "g");
    const old = (d.groups as Record<string, { instances?: string[] }>)[id];
    const foreign = (old?.instances ?? []).filter((x) => !own.has(x) && !members.includes(x));
    ops.push(entry("groups", id, { id, name, instances: [...members, ...foreign], suppressed: false }));
  };
  group("housing", `${label} housing`, [housing, ...ringPins, crb]);
  group("output", `${label} output`, [flange, ...outPins]);
  if (eb) group("disc", `${label} disc`, [disc, eb]);
  if (o.drivenBy) {
    const dm = d.mates[o.drivenBy];
    if (!dm) throw new Error(`No joint ${o.drivenBy} to drive the input`);
    const body = d.connectors[dm.b]?.instance;
    if (!body) throw new Error(`Joint ${dm.name} has no part on its moving side`);
    const g = Object.values(d.groups as Record<string, { id: string; name: string; instances: string[]; suppressed?: boolean }>).find((x) => !x.suppressed && x.instances.includes(body));
    if (g) ops.push(entry("groups", g.id, { ...g, instances: [...g.instances.filter((x) => x !== ecc), ecc] }));
    else group("input", `${label} input`, [body, ecc]);
  }
  for (const bag of ["inst", "mate", "conn", "group"] as const) {
    const collection = { inst: "instances", mate: "mates", conn: "connectors", group: "groups" }[bag];
    for (const [role, id] of Object.entries(ids[bag])) {
      if (used[bag].has(role)) continue;
      ops.push(entry(collection, id, null));
      delete ids[bag][role];
    }
  }
  const relId = existing?.relation ?? ctx.newId("r");
  ops.push(entry("relations", relId, {
    id: relId, name: label, kind: { type: "cycloidal", pins: o.pins, lobes: o.pins - 1, disc: mates.disc },
    mate_a: o.drivenBy ?? mates.input, mate_b: mates.output, reverse: false, suppressed: false,
  }));
  const record: MechanismRecord = {
    id: existing?.id ?? ctx.newId("mech"), name: label, kind: "cycloidal", relation: relId,
    spec: { pins: o.pins, pin_circle: o.pinCircle, pin_d: o.pinD, ecc: o.ecc, clearance: S.c, disc_thickness: S.t, output_pins: S.outN, output_pin_d: S.outPinD, output_circle: S.outR, output_hole: S.outHole, bore: S.bore, input_shaft_d: S.shaftD },
    instances: ids.inst, mates: ids.mate, connectors: ids.conn, groups: ids.group,
    ...(o.drivenBy ? { driven_by: o.drivenBy } : {}), output: mates.output,
    position: [r6(at[0]), r6(at[1]), r6(at[2])], span: cycloidalSpan(o),
  };
  ops.push(entry("mechanisms", record.id, record));
  const summary = `${label}: ${o.pins} ring pins Ø${o.pinD} on R${o.pinCircle}, ${o.pins - 1}-lobe disc, e = ${o.ecc} mm; input → output i = ${check.ratio} (the output turns the other way)`;
  return { ops, check, record, parts, summary, notes, sizes: S };
}
