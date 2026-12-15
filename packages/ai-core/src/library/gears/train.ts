/**
 * An assembly's gear train, read from its relations: every rotational stage
 * (gear pair, belt, planetary, cycloidal) with its input and output joints
 * and signed ratio i = ω_in/ω_out, chained input to output into a tree that
 * starts at the joints nothing drives (the motors), each stage checked
 * (can a planetary set be assembled, do its teeth fit the ring). One report
 * for the Gear train panel and the MCP tools, so both say the same.
 *
 * The ratios here are the gc-assembly relation's (RelationResult.mechanism):
 * gear and belt i = 1/(±ratio), planetary from Willis with the held member,
 * cycloidal −lobes/(pins − lobes).
 */
import type { AssemblyData, Relation } from "../../assembly";
import { cycloidalRatio, checkCycloid } from "./cycloid";
import type { GearSpec } from "./involute";
import type { Document } from "../../types";
import type { Instance } from "../../assembly";
import { pickOfTab } from "../plan";
import { libraryMeta } from "../meta";
import { checkPair, type PairCheck } from "./mesh";
import { assemblyCondition, checkPlanetary, planetaryRatio, type Member } from "./planetary";
import type { MechanismRecord } from "./planetaryPlan";

/** The relation kinds as gc-assembly stores them (model.rs `RelationKind`). */
export interface RelationKindData {
  type: string;
  ratio?: number;
  teeth?: [number, number];
  sun_teeth?: number;
  ring_teeth?: number;
  ring?: string;
  planet_teeth?: number;
  planets?: string[];
  pins?: number;
  lobes?: number;
  disc?: string;
}

/** Every mate a relation reads (gear and belt: two; planetary: sun, carrier, ring and planets; cycloidal: + disc). */
export function relationMates(r: { mate_a: string; mate_b?: string; kind: RelationKindData | Relation["kind"] }): string[] {
  const k = r.kind as RelationKindData;
  return [r.mate_a, r.mate_b ?? "", k.ring ?? "", ...(k.planets ?? []), k.disc ?? ""].filter((x) => !!x);
}

export interface Stage {
  relation: string;
  name: string;
  kind: "gear" | "belt" | "planetary" | "cycloidal";
  /** Driving joint (mate id), or null when that member is held and nothing drives it. */
  input: string | null;
  output: string | null;
  /** i = ω_in/ω_out, signed; null for a differential (two inputs). */
  ratio: number | null;
  /** "36/12/60 × 3", "11 lobes / 12 pins", "20:40". */
  teeth: string;
  fixed?: Member;
  /** The mechanism record (wizard stages). */
  mechanism?: MechanismRecord;
  /** The stage cannot work as it is (it cannot be assembled, the counts do not fit). */
  errors: string[];
  warnings: string[];
  suppressed: boolean;
}

const r4 = (n: number) => +n.toFixed(4);

function stageOf(r: Relation, mech: MechanismRecord | undefined): Stage | null {
  const k = r.kind as RelationKindData;
  const s = r.reverse ? -1 : 1;
  const base = { relation: r.id, name: r.name || r.id, mechanism: mech, errors: [] as string[], warnings: [] as string[], suppressed: !!r.suppressed };
  switch (k.type) {
    case "gear":
    case "belt": {
      const ratio = k.ratio ? 1 / (s * k.ratio) : null;
      const teeth = k.teeth ? `${k.teeth[0]}:${k.teeth[1]}` : k.ratio ? `1:${r4(Math.abs(1 / k.ratio))}` : "";
      return { ...base, kind: k.type, input: r.mate_a, output: r.mate_b || null, ratio, teeth };
    }
    case "planetary": {
      const zs = k.sun_teeth ?? 0, zr = k.ring_teeth ?? 0, zp = k.planet_teeth, n = k.planets?.length ?? 0;
      const held = ([["sun", r.mate_a], ["carrier", r.mate_b], ["ring", k.ring ?? ""]] as const).filter(([, m]) => !m).map(([x]) => x as Member);
      const st: Stage = { ...base, kind: "planetary", input: null, output: null, ratio: null, teeth: `${zs}/${zp ?? "?"}/${zr}${n ? ` × ${n}` : ""}` };
      if (!(zs > 0) || !(zr > zs)) {
        st.errors.push(`a planetary stage needs more ring teeth than sun teeth (sun ${zs}, ring ${zr})`);
        return st;
      }
      if (held.length === 1) {
        const pr = planetaryRatio(zs, zr, held[0]);
        const mateOf = (m: Member) => (m === "sun" ? r.mate_a : m === "carrier" ? r.mate_b : k.ring ?? "") || null;
        Object.assign(st, { fixed: held[0], input: mateOf(pr.input), output: mateOf(pr.output), ratio: pr.ratio });
      } else if (held.length === 0) {
        Object.assign(st, { input: r.mate_a, output: r.mate_b });
        st.warnings.push("nothing is held: a differential with two inputs (sun and ring) and the carrier as output");
      } else st.errors.push(`${held.join(" and ")} are held: the stage is locked`);
      if (zp && n) {
        if (zs + 2 * zp !== zr) st.errors.push(`ring ${zr}T ≠ sun ${zs}T + 2 × planet ${zp}T: sun and ring are not concentric with the planets (needs ${zs + 2 * zp}T)`);
        const ac = assemblyCondition(zs, zp, zr, n, Number(mech?.spec.module ?? 1));
        if (!ac.ok) st.errors.push(`cannot be assembled with ${n} evenly spaced planets: ${ac.reason}`);
      }
      if (mech?.kind === "planetary") {
        const sp = mech.spec as { sun?: number; planet?: number; ring?: number; planets?: number };
        if (sp.sun !== zs || sp.ring !== zr || (zp != null && sp.planet !== zp) || (sp.planets != null && sp.planets !== n)) {
          st.warnings.push(`the parts were built for ${sp.sun}/${sp.planet}/${sp.ring} × ${sp.planets}: rebuild the stage to match the relation`);
        }
      }
      return st;
    }
    case "cycloidal": {
      const pins = k.pins ?? 0, lobes = k.lobes ?? pins - 1;
      const st: Stage = { ...base, kind: "cycloidal", input: r.mate_a, output: r.mate_b || null, ratio: null, teeth: `${lobes} lobes / ${pins} pins` };
      if (!(lobes > 0) || !(pins > lobes)) st.errors.push(`a cycloidal stage needs more ring pins than lobes (pins ${pins}, lobes ${lobes})`);
      else {
        st.ratio = s * cycloidalRatio(pins, lobes);
        if (pins - lobes !== 1) st.warnings.push(`${pins} pins and ${lobes} lobes: a disc usually has one lobe fewer than the pins`);
      }
      if (mech?.kind === "cycloidal" && Number(mech.spec.pins) !== pins) st.warnings.push(`the disc was built for ${mech.spec.pins} pins: rebuild the stage to match`);
      return st;
    }
    default:
      return null;
  }
}

export interface ChainNode {
  /** Joint (mate id). */
  joint: string;
  name: string;
  /** Speed relative to the chain's input (input = 1). */
  speed: number;
  /** Ratio from the chain's input to here (ω_input/ω_here). */
  total: number;
  next: { stage: Stage; node: ChainNode }[];
}

export interface GearTrainReport {
  stages: Stage[];
  /** One tree per input joint (a joint some stage reads but none drives). */
  chains: ChainNode[];
  /** Input-to-end totals: every leaf of every chain. */
  totals: { from: string; to: string; ratio: number; stages: string[] }[];
  errors: string[];
}

/** The gear train of an assembly: stages, chains and totals. */
export function gearTrain(d: AssemblyData, mechanisms: MechanismRecord[] = []): GearTrainReport {
  const byRel = new Map(mechanisms.map((m) => [m.relation, m]));
  const stages = Object.values(d.relations).map((r) => stageOf(r, byRel.get(r.id))).filter((s): s is Stage => !!s);
  const live = stages.filter((s) => !s.suppressed && s.input && s.output);
  const name = (id: string) => d.mates[id]?.name ?? id;
  const driven = new Set(live.map((s) => s.output!));
  const inputs = [...new Set(live.map((s) => s.input!))].filter((j) => !driven.has(j));
  const totals: GearTrainReport["totals"] = [];
  const grow = (joint: string, speed: number, total: number, seen: Set<string>, path: string[], root: string): ChainNode => {
    const node: ChainNode = { joint, name: name(joint), speed, total, next: [] };
    for (const s of live.filter((x) => x.input === joint)) {
      if (seen.has(s.output!)) continue;
      const i = s.ratio ?? NaN;
      const child = grow(s.output!, speed / i, total * i, new Set([...seen, s.output!]), [...path, s.name], root);
      node.next.push({ stage: s, node: child });
    }
    if (!node.next.length && path.length) totals.push({ from: name(root), to: node.name, ratio: total, stages: path });
    return node;
  };
  const chains = inputs.map((j) => grow(j, 1, 1, new Set([j]), [], j));
  const errors = stages.flatMap((s) => s.errors.map((e) => `${s.name}: ${e}`));
  return { stages, chains, totals, errors };
}

/** "Motor → Planetary 1 (i = 2.667) → Planetary 2 (i = 2.667) → output: i = 7.111". */
export function chainWords(c: ChainNode): string[] {
  const out: string[] = [];
  const walk = (n: ChainNode, line: string) => {
    if (!n.next.length) {
      out.push(`${line} → ${n.name}: i = ${r4(n.total)}`);
      return;
    }
    for (const { stage, node } of n.next) walk(node, `${line} → ${stage.name} (i = ${stage.ratio == null ? "?" : r4(stage.ratio)})`);
  };
  walk(c, c.name);
  return out;
}

// ------------------------------------------------------------------ mesh checks

export interface MeshRow {
  /** "sun–planet", "planet–ring", "pinion–wheel", "disc–ring pins", "output pins–holes". */
  mesh: string;
  contact_ratio?: number;
  /** Backlash from the involute relations, mm on the operating pitch circle. */
  backlash?: number;
  /** Backlash measured by turning the built outlines until they touch, mm. */
  measured_backlash?: number;
  /** Smallest clearance over the sweep, mm. */
  min_clearance: number;
  /** Deepest penetration over the sweep, mm (0: clean). */
  penetration: number;
  /** Where the worst sample is, degrees of the stage's input over the sweep. */
  worst_at: number;
  /** Pins touching at once (cycloidal). */
  pins_in_contact?: number;
}

export interface MeshReport {
  relation: string;
  name: string;
  kind: Stage["kind"];
  ok: boolean;
  /** What was swept: "one sun tooth", "one output revolution", … */
  sweep: string;
  meshes: MeshRow[];
  errors: string[];
  warnings: string[];
  notes: string[];
}

const rowOf = (mesh: string, p: PairCheck): MeshRow => ({
  mesh, contact_ratio: r4(p.contactRatio), backlash: r4(p.backlash), measured_backlash: r4(p.measuredBacklash),
  min_clearance: r4(p.sweep.minClearance), penetration: r4(p.sweep.penetration), worst_at: r4(p.sweep.worstAt),
});

/** A library gear instance's outline parameters, from its configuration. */
export interface GearPart { spec: GearSpec; at: [number, number]; z: number }

/**
 * Meshing and backlash for one stage: planetary and cycloidal stages from
 * their records (the wizard's dimensions) and the relation's counts; a gear
 * pair from the two parts (`gears`: their library configurations and where
 * their axes are), at the centre distance they sit at.
 */
export function meshCheck(stage: Stage, gears?: [GearPart, GearPart] | null, steps = 24): MeshReport {
  const rep: MeshReport = { relation: stage.relation, name: stage.name, kind: stage.kind, ok: false, sweep: "", meshes: [], errors: [...stage.errors], warnings: [...stage.warnings], notes: [] };
  const mech = stage.mechanism;
  if (stage.kind === "planetary") {
    const sp = (mech?.spec ?? {}) as { module?: number; pressure_angle?: number; sun?: number; planet?: number; ring?: number; planets?: number; backlash?: number; fixed?: Member };
    if (!mech || sp.module == null) {
      rep.errors.push("this planetary relation was not made by the wizard: its module and planet layout are unknown, so its meshes cannot be swept");
      return rep;
    }
    const c = checkPlanetary({ m: sp.module, alpha: sp.pressure_angle, zs: sp.sun!, zp: sp.planet!, zr: sp.ring!, n: sp.planets!, fixed: sp.fixed, backlash: sp.backlash }, steps);
    const bl = sp.backlash ?? 0;
    const sunPlanet = checkPair({ kind: "external", m: sp.module, alpha: sp.pressure_angle, z1: sp.sun!, z2: sp.planet!, thin1: bl / 2, thin2: bl / 2, generated: true, centre: c.concentric.sunPlanet }, 4);
    const planetRing = checkPair({ kind: "internal", m: sp.module, alpha: sp.pressure_angle, z1: sp.planet!, z2: sp.ring!, thin1: bl / 2, thin2: bl / 2, generated: true, centre: c.concentric.ringPlanet }, 4);
    rep.sweep = `one sun tooth (${r4(360 / sp.sun!)}°) in ${steps} steps, every planet`;
    rep.meshes.push({ ...rowOf("sun–planet", sunPlanet), min_clearance: r4(c.sweep.sunPlanet.minClearance), penetration: r4(c.sweep.sunPlanet.penetration), worst_at: r4(c.sweep.sunPlanet.worstAt) });
    rep.meshes.push({ ...rowOf("planet–ring", planetRing), min_clearance: r4(c.sweep.planetRing.minClearance), penetration: r4(c.sweep.planetRing.penetration), worst_at: r4(c.sweep.planetRing.worstAt) });
    if (sp.planets! > 1) rep.meshes.push({ mesh: "planet–planet", min_clearance: r4(c.sweep.planets.minClearance), penetration: r4(c.sweep.planets.penetration), worst_at: r4(c.sweep.planets.worstAt) });
    for (const e of c.errors) if (!rep.errors.some((x) => x.includes(e.slice(0, 40)))) rep.errors.push(e);
    rep.warnings.push(...c.warnings);
    rep.notes.push(...c.notes);
  } else if (stage.kind === "cycloidal") {
    const sp = (mech?.spec ?? {}) as { pins?: number; pin_circle?: number; pin_d?: number; ecc?: number; clearance?: number; output_pins?: number; output_circle?: number; output_pin_d?: number; output_hole?: number; bore?: number };
    if (!mech || sp.pin_circle == null) {
      rep.errors.push("this cycloidal relation was not made by the wizard: its disc's dimensions are unknown, so it cannot be swept");
      return rep;
    }
    const c = checkCycloid({ pins: sp.pins!, R: sp.pin_circle, r: sp.pin_d! / 2, e: sp.ecc!, clearance: sp.clearance }, { count: sp.output_pins!, R: sp.output_circle!, r: sp.output_pin_d! / 2, hole: sp.output_hole! / 2 }, Math.max(12, steps), sp.bore! / 2);
    rep.sweep = `one output revolution (${c.lobes} input turns, ${Math.max(12, steps)} steps a turn)`;
    rep.meshes.push({ mesh: "disc–ring pins", min_clearance: r4(c.sweep.minClearance), penetration: r4(c.sweep.penetration), worst_at: r4(c.sweep.worstAt), pins_in_contact: r4(c.pinsInContact), backlash: r4(2 * (sp.clearance ?? 0)) });
    if (c.outputSweep) rep.meshes.push({ mesh: "output pins–disc holes", min_clearance: r4(c.outputSweep.minClearance), penetration: r4(c.outputSweep.penetration), worst_at: r4(c.outputSweep.worstAt) });
    rep.errors.push(...c.errors);
    rep.warnings.push(...c.warnings);
    rep.notes.push(`K1 = e·N/R = ${r4(c.k1)}; the disc outline is exact to ${c.chordError.toExponential(1)} mm (chords between points on the curve)`);
  } else if (stage.kind === "gear") {
    if (!gears) {
      rep.errors.push("the two gears are not library spur or ring gears, so their profiles are unknown");
      return rep;
    }
    const [a, b] = gears;
    const centre = Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1]);
    const internal = !!(a.spec.internal || b.spec.internal);
    const [p, w] = internal ? (a.spec.internal ? [b, a] : [a, b]) : [a, b];
    if (Math.abs(a.spec.m - b.spec.m) > 1e-9 || (a.spec.alpha ?? 20) !== (b.spec.alpha ?? 20)) {
      rep.errors.push(`module or pressure angle differ (m${a.spec.m}/${a.spec.alpha ?? 20}° and m${b.spec.m}/${b.spec.alpha ?? 20}°): these gears cannot mesh`);
      return rep;
    }
    const pc = checkPair({ kind: internal ? "internal" : "external", m: p.spec.m, alpha: p.spec.alpha, z1: p.spec.z, z2: w.spec.z, x1: p.spec.x, x2: w.spec.x, thin1: p.spec.thin, thin2: w.spec.thin, generated: !!(p.spec.generated || w.spec.generated), centre }, steps);
    rep.sweep = `one tooth of the ${p.spec.z}T in ${steps} steps, at ${r4(centre)} mm centres (standard ${r4(pc.standardCentre)})`;
    rep.meshes.push(rowOf(internal ? "pinion–ring" : "pinion–wheel", pc));
    rep.warnings.push(...pc.warnings);
    rep.notes.push(...pc.notes);
    if (pc.sweep.penetration > 1e-3) rep.errors.push(`the teeth interfere by ${pc.sweep.penetration.toFixed(3)} mm at ${r4(centre)} mm centres`);
    const ratio = Math.abs(stage.ratio ?? 0), want = w.spec.z / p.spec.z;
    if (stage.ratio != null && Math.abs(ratio - want) > 1e-6 && Math.abs(ratio - 1 / want) > 1e-6) rep.warnings.push(`the relation's ratio ${r4(ratio)} is not the teeth's ${p.spec.z}:${w.spec.z}`);
  } else {
    rep.errors.push("belts are not meshes: nothing to sweep");
    return rep;
  }
  rep.ok = !rep.errors.length && rep.meshes.every((m) => m.penetration <= 1e-3);
  return rep;
}

/** A spur or ring gear instance from the library: its outline parameters and where its axis is (assembly XY). */
export function gearPartOf(doc: Document, inst: Pick<Instance, "source" | "transform">): GearPart | null {
  const meta = libraryMeta(doc, inst.source.tab);
  if (meta?.family !== "spur-gear" && meta?.family !== "ring-gear") return null;
  const pick = pickOfTab(doc, inst.source.tab, inst.source.configuration ?? null);
  if (!pick) return null;
  const v = { ...pick.variant.variables, ...pick.item.vars };
  const n = (k: string, d = 0) => (v[k] == null ? d : parseFloat(v[k]));
  const t = inst.transform;
  return {
    spec: { m: n("module", 1), z: Math.round(n("teeth", 20)), alpha: n("pressure_angle", 20), internal: meta.family === "ring-gear", x: n("shift"), thin: n("thin"), generated: n("hobbed") > 0 },
    at: [t[3], t[7]],
    z: t[11],
  };
}
