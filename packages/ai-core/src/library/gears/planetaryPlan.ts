/**
 * The planetary-stage wizard as document ops: every part a library part,
 * phased so every mesh is right at home position, joined by revolutes, with
 * the carrier's plates and pins one rigid group, each planet and its bearing
 * one group (the planet turns on its pin), and a Planetary relation
 * (gc-assembly Willis) tying sun, carrier, ring and planets together.
 *
 * Why the planets are not in the carrier's group: a planet fixed to the
 * carrier could not roll on the sun and ring; the carrier group holds the
 * plates and pins, and each planet turns on its pin, coupled by the relation.
 *
 * Layout (the stage's own frame, axis Z): sun, planets and ring from z = 0 to
 * the face width w; carrier plates below (z = −g − t … −g) and above
 * (w + g … w + g + t) with g = 0.5 mm; pins through both plates; each
 * bearing centred in its planet. Every joint's connectors sit on z = 0.
 *
 * The stage's record goes in the assembly's `mechanisms` collection, so the
 * gear-train panel and MCP can find its parts, re-check it, and rebuild it
 * with other tooth counts keeping every id (stages chained to it survive).
 */
import { assemblyData, type M16 } from "../../assembly";
import type { Op } from "../../types";
import { allPicks, familyById } from "../catalog";
import { carrierItem, dowelItem, ringGearItem, ringRim, trainGearItem } from "../families/geartrain";
import { instanceName, planLibraryTab, withPlanned, type PlanContext } from "../plan";
import type { LibraryItem, LibraryPick } from "../types";
import { checkPlanetary, type Member, type PlanetaryCheck } from "./planetary";

export interface PlanetaryOptions {
  module: number;
  pressureAngle?: number;
  sun: number;
  planet: number;
  ring: number;
  planets: number;
  faceWidth: number;
  /** Sun bore (its shaft), mm. */
  bore: number;
  fixed: Member;
  /** Circumferential backlash per mesh, mm (default 0.1). */
  backlash?: number;
  /** Where the stage's axis meets its z = 0 plane (assembly mm). */
  position?: [number, number, number];
  /** Key the sun to the body this joint turns (the previous stage's output): no sun joint of its own. */
  drivenBy?: string;
  name?: string;
}

export const GAP = 0.5;

export interface MechanismRecord {
  id: string;
  name: string;
  kind: "planetary" | "cycloidal";
  relation: string;
  /** What it was built from (the wizard's options, normalised). */
  spec: Record<string, unknown>;
  /** Instance ids by role ("sun", "ring", "planet:0", …). */
  instances: Record<string, string>;
  /** Mate ids by role ("sun", "carrier", "planet:0", …). */
  mates: Record<string, string>;
  connectors: Record<string, string>;
  groups: Record<string, string>;
  /** The joint whose body drives this stage, when chained. */
  driven_by?: string;
  /** The joint the stage turns out (carrier or ring), for chaining the next stage. */
  output?: string;
  /** Stage origin, assembly mm. */
  position: [number, number, number];
  /** Axial extent from the origin, mm: [lowest, highest] z of its parts. */
  span: [number, number];
}

export interface PlanetaryPlan {
  ops: Op[];
  check: PlanetaryCheck;
  record: MechanismRecord;
  /** Parts list: role → designation. */
  parts: { role: string; name: string; designation: string }[];
  /** Plain-words summary. */
  summary: string;
  notes: string[];
}

const T = (at: [number, number, number], deg = 0): M16 => {
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return [c, -s, 0, at[0], s, c, 0, at[1], 0, 0, 1, at[2], 0, 0, 0, 1];
};
const r6 = (n: number) => Math.round(n * 1e6) / 1e6;
const deg = (rad: number) => (rad * 180) / Math.PI;

/** Bearings that fit a planet: the largest deep-groove bearing at most `maxD` across and `maxB` wide. */
export function planetBearing(maxD: number, maxB: number): { pick: LibraryPick; d: number; D: number; B: number } | null {
  const fam = familyById("ball-bearing");
  if (!fam) return null;
  const fits = allPicks(fam)
    .filter((p) => p.variant.key === "deep-groove")
    .map((p) => ({ pick: p, d: parseFloat(p.item.vars.bore), D: parseFloat(p.item.vars.od), B: parseFloat(p.item.vars.width) }))
    .filter((b) => b.D <= maxD + 1e-9 && b.B <= maxB + 1e-9 && b.d >= 2);
  fits.sort((a, b) => b.D - a.D || b.d - a.d);
  return fits[0] ?? null;
}

const DOWELS = [2, 3, 4, 5, 6, 8, 10];

/** Sizes every part of the stage. */
export function planetarySizes(o: PlanetaryOptions) {
  const m = o.module, w = o.faceWidth;
  const t = Math.max(3, Math.round(2 * m * 2) / 2);
  const centre = (m * (o.sun + o.planet)) / 2;
  const rootP = m * (o.planet - 2.5);
  const wall = Math.max(1, 1.25 * m);
  const bearing = planetBearing(rootP - 2 * wall, w);
  const pinD = bearing ? bearing.d : DOWELS.filter((d) => d <= rootP - 2 * wall).pop() ?? 2;
  const planetBore = bearing ? bearing.D : pinD + 0.1;
  const pinLen = r6(w + 2 * GAP + 2 * t);
  const plateOD = r6(2 * centre + pinD + 2 * Math.max(3, pinD));
  const plateBore = o.bore + 2;
  return { m, w, t, centre, bearing, pinD, planetBore, pinLen, plateOD, plateBore, rim: ringRim(m, o.ring) };
}

/** The stage's axial extent from its origin: the carrier plates bound it. */
export function planetarySpan(o: PlanetaryOptions): [number, number] {
  const s = planetarySizes(o);
  return [-GAP - s.t, s.w + GAP + s.t];
}

export function planPlanetary(ctx: PlanContext, assemblyTab: string, o: PlanetaryOptions, existing?: MechanismRecord): PlanetaryPlan {
  if (o.drivenBy && o.fixed === "sun") throw new Error("A stage driven through its sun cannot also hold its sun: hold the ring or the carrier");
  for (const [k, v] of [["sun", o.sun], ["planet", o.planet], ["ring", o.ring], ["planets", o.planets]] as const) {
    if (!Number.isInteger(v) || v < 1) throw new Error(`${k}: a whole number of ${k === "planets" ? "planets" : "teeth"} (got ${v})`);
  }
  if (!(o.module > 0) || !(o.faceWidth > 0) || !(o.bore > 0)) throw new Error("module, face width and bore must be positive");
  const tab = ctx.doc.tabs[assemblyTab];
  if (tab?.kind.type !== "assembly") throw new Error(`${tab?.name ?? assemblyTab} is not an assembly`);
  const d = assemblyData((tab.kind as { collections?: Record<string, Record<string, unknown>> }).collections);
  const bl = o.backlash ?? 0.1, pa = o.pressureAngle ?? 20;
  const check = checkPlanetary({ m: o.module, alpha: pa, zs: o.sun, zp: o.planet, zr: o.ring, n: o.planets, fixed: o.fixed, backlash: bl });
  const S = planetarySizes(o);
  const at = o.position ?? existing?.position ?? [0, 0, 0];
  const lay = check.layout;
  const notes = [...check.notes];
  if (!S.bearing) notes.push(`No ball bearing fits inside a ${o.planet}T m${o.module} planet: the planets run on Ø${S.pinD} pins in plain bores`);

  // Parts, as library picks (each tab planned against the ops so far, so one variant's configurations share a tab).
  let doc = ctx.doc;
  const ops: Op[] = [];
  const tabFor = (familyId: string, item: LibraryItem) => {
    const fam = familyById(familyId)!;
    const pick: LibraryPick = { family: fam, variant: fam.variants[0], item };
    const plan = planLibraryTab({ ...ctx, doc }, pick);
    ops.push(...plan.ops);
    doc = withPlanned(doc, plan.ops);
    return { tab: plan.tabId, part: plan.partId, configuration: plan.configuration, designation: item.designation };
  };
  const half = bl / 2;
  const sunPart = tabFor("spur-gear", trainGearItem(o.module, o.sun, S.w, o.bore, pa, half));
  const planetPart = tabFor("spur-gear", trainGearItem(o.module, o.planet, S.w, r6(S.planetBore), pa, half));
  const ringPart = tabFor("ring-gear", ringGearItem(o.module, o.ring, S.w, S.rim, pa, half));
  const platePart = tabFor("planet-carrier", carrierItem(S.plateOD, S.t, S.plateBore, o.planets, r6(2 * S.centre), S.pinD));
  const pinPart = tabFor("dowel-pin", dowelItem(S.pinD, S.pinLen));
  let bearingPart: ReturnType<typeof tabFor> | null = null;
  if (S.bearing) {
    const b = S.bearing.pick;
    const plan = planLibraryTab({ ...ctx, doc }, b);
    ops.push(...plan.ops);
    doc = withPlanned(doc, plan.ops);
    bearingPart = { tab: plan.tabId, part: plan.partId, configuration: plan.configuration, designation: b.item.designation };
  }

  const ids = {
    inst: { ...(existing?.instances ?? {}) },
    mate: { ...(existing?.mates ?? {}) },
    conn: { ...(existing?.connectors ?? {}) },
    group: { ...(existing?.groups ?? {}) },
  };
  // Every role this plan uses; a rebuild deletes the rest (planets it no longer has).
  const used = { inst: new Set<string>(), mate: new Set<string>(), conn: new Set<string>(), group: new Set<string>() };
  const bagName = (bag: Record<string, string>) => (bag === ids.inst ? "inst" : bag === ids.mate ? "mate" : bag === ids.conn ? "conn" : "group");
  const idOf = (bag: Record<string, string>, role: string, prefix: string) => {
    used[bagName(bag)].add(role);
    return (bag[role] ??= ctx.newId(prefix));
  };
  const taken = Object.values(d.instances).filter((i) => !existing || !Object.values(existing.instances).includes(i.id)).map((i) => i.name);
  const parts: PlanetaryPlan["parts"] = [];
  const fixedRole = o.fixed === "carrier" ? "plate:0" : o.fixed;
  const entry = (collection: string, id: string, value: unknown): Op => ({ op: "set_entry", tab: assemblyTab, collection, id, value });
  const place = (role: string, part: { tab: string; part: string; configuration: string | null; designation: string }, transform: M16) => {
    const id = idOf(ids.inst, role, "i");
    const old = d.instances[id];
    const name = old?.name ?? instanceName(part.designation, taken);
    if (!old) taken.push(name);
    parts.push({ role, name, designation: part.designation });
    ops.push(entry("instances", id, {
      id, name, kind: "part",
      source: { document: ctx.doc.id, tab: part.tab, part: part.part, configuration: part.configuration },
      transform, fixed: role === fixedRole, suppressed: false, hidden: false,
    }));
    return id;
  };
  const z0 = at[2];
  const P = (x: number, y: number, z: number): [number, number, number] => [at[0] + x, at[1] + y, z0 + z];
  const sun = place("sun", sunPart, T(P(0, 0, 0)));
  const ring = place("ring", ringPart, T(P(0, 0, 0), deg(lay.ring)));
  const plate0 = place("plate:0", platePart, T(P(0, 0, -GAP - S.t)));
  const plate1 = place("plate:1", platePart, T(P(0, 0, S.w + GAP)));
  const planets: string[] = [], pins: string[] = [], bearings: string[] = [];
  lay.stations.forEach((phi, k) => {
    const x = S.centre * Math.cos(phi), y = S.centre * Math.sin(phi);
    planets.push(place(`planet:${k}`, planetPart, T(P(x, y, 0), deg(lay.planets[k]))));
    pins.push(place(`pin:${k}`, pinPart, T(P(x, y, -GAP - S.t))));
    if (bearingPart && S.bearing) bearings.push(place(`bearing:${k}`, bearingPart, T(P(x, y, (S.w - S.bearing.B) / 2), deg(lay.planets[k]))));
  });

  // Connectors on z = 0 of the stage, axis +Z.
  const conn = (role: string, instance: string, origin: [number, number, number]) => {
    const id = idOf(ids.conn, role, "c");
    ops.push(entry("connectors", id, { id, instance, origin, x_axis: [1, 0, 0], z_axis: [0, 0, 1] }));
    return id;
  };
  const frameInst = o.fixed === "ring" ? ring : o.fixed === "sun" ? sun : plate0;
  const frameZ = o.fixed === "carrier" ? S.t + GAP : 0;
  const mate = (role: string, a: string, b: string, name: string) => {
    const id = idOf(ids.mate, role, "m");
    ops.push(entry("mates", id, { id, name, kind: "revolute", a, b, offset: [0, 0, 0], angle_offset: 0, flip: false, limits: [], suppressed: false }));
    return id;
  };
  const label = o.name ?? existing?.name ?? nextStageName(d, "Planetary");
  const mates: Record<string, string> = {};
  for (const member of ["sun", "carrier", "ring"] as const) {
    if (member === o.fixed) continue;
    if (member === "sun" && o.drivenBy) continue;
    const inst = member === "sun" ? sun : member === "ring" ? ring : plate0;
    const local: [number, number, number] = [0, 0, member === "carrier" ? S.t + GAP : 0];
    const a = conn(`frame:${member}`, frameInst, [0, 0, frameZ]);
    const b = conn(member, inst, local);
    mates[member] = mate(member, a, b, `${label} ${member}`);
  }
  // Planets on their pins: connector a on the lower plate (the carrier), b at the planet's origin.
  lay.stations.forEach((phi, k) => {
    const a = conn(`pin:${k}`, plate0, [r6(S.centre * Math.cos(phi)), r6(S.centre * Math.sin(phi)), S.t + GAP]);
    const b = conn(`planet:${k}`, planets[k], [0, 0, 0]);
    mates[`planet:${k}`] = mate(`planet:${k}`, a, b, `${label} planet ${k + 1}`);
  });

  // Rigid groups: the carrier (plates and pins); each planet with its bearing.
  const own = new Set([...Object.values(existing?.instances ?? {}), ...Object.values(ids.inst)]);
  const group = (role: string, name: string, members: string[]) => {
    const id = idOf(ids.group, role, "g");
    // Members from elsewhere (the next stage's sun keyed to this carrier) stay in.
    const old = (d.groups as Record<string, { instances?: string[] }>)[id];
    const foreign = (old?.instances ?? []).filter((x) => !own.has(x) && !members.includes(x));
    ops.push(entry("groups", id, { id, name, instances: [...members, ...foreign], suppressed: false }));
  };
  group("carrier", `${label} carrier`, [plate0, plate1, ...pins]);
  if (bearings.length) planets.forEach((p, k) => group(`planet:${k}`, `${label} planet ${k + 1}`, [p, bearings[k]]));
  // Chained: the sun rides on the driving joint's body (joins its group, or makes one with it).
  if (o.drivenBy) {
    const dm = d.mates[o.drivenBy];
    if (!dm) throw new Error(`No joint ${o.drivenBy} to drive the sun`);
    const body = d.connectors[dm.b]?.instance;
    if (!body) throw new Error(`Joint ${dm.name} has no part on its moving side`);
    const groups = Object.values(d.groups as Record<string, { id: string; name: string; instances: string[]; suppressed?: boolean }>);
    const g = groups.find((x) => !x.suppressed && x.instances.includes(body));
    if (g) ops.push(entry("groups", g.id, { ...g, instances: [...g.instances.filter((x) => x !== sun), sun] }));
    else group("sun", `${label} sun`, [body, sun]);
  }

  // A rebuild drops what it no longer has (fewer planets, a member that is now the held one).
  for (const [bag, collection] of [[ids.inst, "instances"], [ids.mate, "mates"], [ids.conn, "connectors"], [ids.group, "groups"]] as const) {
    for (const [role, id] of Object.entries(bag)) {
      if (used[bagName(bag)].has(role)) continue;
      ops.push(entry(collection, id, null));
      delete bag[role];
    }
  }
  const relId = existing?.relation ?? ctx.newId("r");
  const relName = label;
  ops.push(entry("relations", relId, {
    id: relId, name: relName,
    kind: { type: "planetary", sun_teeth: o.sun, ring_teeth: o.ring, ...(mates.ring ? { ring: mates.ring } : {}), planet_teeth: o.planet, planets: lay.stations.map((_, k) => mates[`planet:${k}`]) },
    mate_a: o.drivenBy ?? mates.sun ?? "", mate_b: mates.carrier ?? "", reverse: false, suppressed: false,
  }));
  const output = check.ratio.output === "carrier" ? mates.carrier : check.ratio.output === "ring" ? mates.ring : mates.sun;
  const record: MechanismRecord = {
    id: existing?.id ?? ctx.newId("mech"), name: label, kind: "planetary", relation: relId,
    spec: { module: o.module, pressure_angle: pa, sun: o.sun, planet: o.planet, ring: o.ring, planets: o.planets, face_width: S.w, bore: o.bore, fixed: o.fixed, backlash: bl },
    instances: ids.inst, mates: ids.mate, connectors: ids.conn, groups: ids.group,
    ...(o.drivenBy ? { driven_by: o.drivenBy } : {}),
    ...(output ? { output } : {}),
    position: [r6(at[0]), r6(at[1]), r6(at[2])], span: planetarySpan(o),
  };
  ops.push(entry("mechanisms", record.id, record));
  const r = check.ratio;
  const summary = `${label}: sun ${o.sun}T, ${o.planets} × ${o.planet}T planets, ring ${o.ring}T, m${o.module}; ${r.fixed} held, ${r.input} → ${r.output}, i = ${+r.ratio.toFixed(4)} (${r.formula})`;
  return { ops, check, record, parts, summary, notes };
}

/** "Planetary 2": the next free stage name. */
export function nextStageName(d: { relations: Record<string, { name?: string }> }, base: string): string {
  let n = 0;
  const re = new RegExp(`^${base} (\\d+)$`);
  for (const r of Object.values(d.relations)) {
    const m = re.exec(r.name ?? "");
    if (m) n = Math.max(n, Number(m[1]));
  }
  return `${base} ${n + 1}`;
}

/** The mechanisms recorded in an assembly tab's collections. */
export function mechanismsOf(collections: Record<string, Record<string, unknown>> | undefined): MechanismRecord[] {
  return Object.values((collections?.mechanisms ?? {}) as Record<string, MechanismRecord>);
}
