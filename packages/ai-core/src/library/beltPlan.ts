/**
 * A GT2 belt placed between two pulleys already in an assembly (modelled on
 * SolidWorks' Belt/Chain assembly feature: pick the pulleys, the belt's path
 * and length follow from where they are, instead of being drawn in a
 * sketch). The belt runs exactly round the pulleys as placed, so nothing
 * moves; the nearest stocked closed length and the centre distance it needs
 * are reported beside it. When both pulleys turn on revolute mates, a Belt
 * relation couples them by their tooth counts. One batch, one undo step.
 */
import type { Op } from "../types";
import { familyById } from "./catalog";
import { exactBeltItem, type BeltPlan } from "./families/motion";
import { applyM, rotateM, type M16, type Vec3 } from "./fasteners";
import type { PulleySite } from "./beltSite";
import { planAssemblyInsert, type PlanContext } from "./plan";
import type { LibraryPick } from "./types";

export { pulleySite, type PulleySite } from "./beltSite";

export interface BeltPlacement {
  teeth1: number;
  teeth2: number;
  /** Distance between the axes (mm). */
  centre: number;
  /** Belt transform: pulley 1's axis on its origin, pulley 2's along +X, the band from z = 0 up. */
  transform: M16;
  exact: number;
  length: number;
  stocked: BeltPlan;
  warnings: string[];
}

const sub = (a: readonly number[], b: readonly number[]): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: readonly number[]): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const cross = (a: readonly number[], b: readonly number[]): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const BELT_WIDTH = 6;

/** Where the belt goes round pulleys `a` and `b`, or why it cannot. */
export function placeBelt(a: PulleySite, b: PulleySite): BeltPlacement | { error: string } {
  const za = unit(rotateM(a.transform, [0, 0, 1])), zb = unit(rotateM(b.transform, [0, 0, 1]));
  const par = dot(za, zb);
  if (Math.abs(par) < 0.999) return { error: `${a.name} and ${b.name} turn on axes ${Math.round((Math.acos(Math.min(1, Math.abs(par))) * 180) / Math.PI)}° apart: a belt needs parallel axes.` };
  const ca = applyM(a.transform, [0, 0, 0]), cb = applyM(b.transform, [0, 0, 0]);
  const d = sub(cb, ca);
  const along = dot(d, za);
  const v: Vec3 = [d[0] - za[0] * along, d[1] - za[1] * along, d[2] - za[2] * along];
  const centre = Math.hypot(...v);
  if (centre < 1e-6) return { error: `${a.name} and ${b.name} are on the same axis.` };
  // The band sits 0.5 mm above pulley 1's lower flange (the belt family's frame), on pulley 1's +Z.
  const z0 = a.bandStart + 0.5;
  const warnings: string[] = [];
  // Pulley 2's running section, measured on pulley 1's axis.
  const s2 = par > 0 ? [along + b.bandStart, along + b.bandStart + b.bandWidth] : [along - b.bandStart - b.bandWidth, along - b.bandStart];
  const mid1 = z0 + BELT_WIDTH / 2, mid2 = (s2[0] + s2[1]) / 2;
  const off = mid2 - (a.bandStart + a.bandWidth / 2);
  if (mid1 < s2[0] || mid1 > s2[1] || Math.abs(off) > 0.5) warnings.push(`${b.name}'s teeth are ${Math.round(Math.abs(off) * 10) / 10} mm out of line with ${a.name}'s: the belt follows ${a.name}.`);
  let built: ReturnType<typeof exactBeltItem>;
  try {
    built = exactBeltItem(a.teeth, b.teeth, centre, false);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  const x = unit(v);
  const y = cross(za, x);
  const o: Vec3 = [ca[0] + za[0] * z0, ca[1] + za[1] * z0, ca[2] + za[2] * z0];
  const transform: M16 = [x[0], y[0], za[0], o[0], x[1], y[1], za[1], o[1], x[2], y[2], za[2], o[2], 0, 0, 0, 1];
  return { teeth1: a.teeth, teeth2: b.teeth, centre, transform, exact: built.exact, length: built.length, stocked: built.stocked, warnings };
}

export interface BeltInsertPlan {
  ops: Op[];
  belt: string;
  relation: string | null;
  designation: string;
  /** "Exact 241.3 mm, 120 teeth; the nearest stocked belt is 240 mm at 99.4 mm centres." */
  note: string;
}

interface AsmData {
  connectors?: Record<string, { instance: string }>;
  mates?: Record<string, { id: string; kind: string; a: string; b: string; suppressed?: boolean }>;
  relations?: Record<string, { mate_a: string; mate_b?: string }>;
}

/** The revolute mate a pulley turns on: one of its connectors in a revolute (or cylindrical) mate. */
export function pulleyMate(asm: AsmData, instance: string): string | null {
  const conn = asm.connectors ?? {};
  const m = Object.values(asm.mates ?? {}).find((x) => !x.suppressed && (x.kind === "revolute" || x.kind === "cylindrical") && (conn[x.a]?.instance === instance || conn[x.b]?.instance === instance));
  return m?.id ?? null;
}

/**
 * The belt instance (its library tab created or reused, with this exact
 * configuration) and, when `relate` and both pulleys turn on revolute mates,
 * a Belt relation from pulley 1 (driver) to pulley 2.
 */
export function planBeltInsert(ctx: PlanContext, assemblyTab: string, a: PulleySite, b: PulleySite, opts: { toothed?: boolean; relate?: boolean } = {}): BeltInsertPlan {
  const placed = placeBelt(a, b);
  if ("error" in placed) throw new Error(placed.error);
  const family = familyById("gt2-belt")!;
  const variant = family.variants[0];
  const { item } = exactBeltItem(placed.teeth1, placed.teeth2, placed.centre, !!opts.toothed);
  const pick: LibraryPick = { family, variant, item };
  const plan = planAssemblyInsert(ctx, assemblyTab, pick, [placed.transform]);
  const ops: Op[] = [...plan.ops];
  let relation: string | null = null;
  if (opts.relate !== false) {
    const asm = ((ctx.doc.tabs[assemblyTab]?.kind as { collections?: AsmData })?.collections ?? {}) as AsmData;
    const ma = pulleyMate(asm, a.instance), mb = pulleyMate(asm, b.instance);
    const linked = Object.values(asm.relations ?? {}).some((r) => (r.mate_a === ma && r.mate_b === mb) || (r.mate_a === mb && r.mate_b === ma));
    if (ma && mb && ma !== mb && !linked) {
      relation = ctx.newId("r");
      ops.push({
        op: "set_entry", tab: assemblyTab, collection: "relations", id: relation,
        value: { id: relation, kind: { type: "belt", ratio: placed.teeth1 / placed.teeth2, teeth: [placed.teeth1, placed.teeth2] }, mate_a: ma, mate_b: mb, reverse: false },
      });
    }
  }
  const f = (n: number) => String(Math.round(n * 10) / 10);
  const note = `${f(placed.exact)} mm round the pulleys, ${placed.length / 2} teeth. The nearest stocked belt is ${placed.stocked.length} mm, at ${f(placed.stocked.centre)} mm centres (${placed.stocked.centre >= placed.centre ? "+" : "−"}${f(Math.abs(placed.stocked.centre - placed.centre))} mm).`;
  return { ops, belt: plan.instances[0].id, relation, designation: item.designation, note };
}
