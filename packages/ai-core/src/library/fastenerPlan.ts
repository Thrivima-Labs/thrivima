/**
 * Smart fastener insertion as document ops: the screws a suggestion asks for
 * (with their washers and nuts), each held to its part by a fastened mate on the hole's
 * axis, so they follow the part when it moves. One batch, one undo step.
 */
import type { Op } from "../types";
import { resolveItem } from "./catalog";
import { applyM, fastenerTransform, localFrame, rotateM, type FastenerSuggestion, type HoleSite, type M16 } from "./fasteners";
import { planAssemblyInsert, withPlanned, type PlanContext } from "./plan";
import { itemConfig } from "./smartFasteners";

export interface FastenerJob {
  site: HoleSite;
  suggestion: FastenerSuggestion;
  /** The holed part's instance transform. */
  partTransform: M16;
}

export interface FastenerInsertPlan {
  ops: Op[];
  screws: string[];
  nuts: string[];
  washers: string[];
  /** "4× ISO 4762 M3×10" */
  summary: string;
}

const STD = { iso4762: "iso4762", iso7380: "iso7380", iso7045: "iso7045", iso10642: "iso10642" } as const;

/** Screws (with `length`, or each job's suggested length) and, where a stack is open, nuts. */
export function planFastenerInsert(ctx: PlanContext, assemblyTab: string, jobs: readonly FastenerJob[], opts: { length?: number; nuts?: boolean } = {}): FastenerInsertPlan {
  if (!jobs.length) throw new Error("Pick a hole first");
  let doc = ctx.doc;
  const ops: Op[] = [];
  const screws: string[] = [];
  const nuts: string[] = [];
  const washers: string[] = [];
  const counts = new Map<string, number>();
  const mates: Op[] = [];
  // Named as the mate dialog names them: "Fastened 5" after four mates.
  let n = Object.keys(((ctx.doc.tabs[assemblyTab]?.kind as { collections?: Record<string, Record<string, unknown>> })?.collections?.mates) ?? {}).length;
  const mateName = () => `Fastened ${++n}`;
  for (const job of jobs) {
    const s = job.suggestion;
    const length = opts.length ?? s.length;
    const r = s.family ? resolveItem(s.family, itemConfig(s.family, s.size, length)) : resolveItem(STD[s.standard], `${s.size}×${length}`);
    if (!r.pick) throw new Error(r.error);
    const t = fastenerTransform(s.seat, s.axis);
    const plan = planAssemblyInsert({ ...ctx, doc }, assemblyTab, r.pick, [t]);
    ops.push(...plan.ops);
    doc = withPlanned(doc, plan.ops);
    const screw = plan.instances[0].id;
    screws.push(screw);
    counts.set(r.pick.item.designation, (counts.get(r.pick.item.designation) ?? 0) + 1);
    // The part's connector is the screw's frame, expressed in the part's own space.
    const ca = ctx.newId("c"), cb = ctx.newId("c");
    const onPart = localFrame(job.partTransform, applyM(t, [0, 0, 0]), rotateM(t, [1, 0, 0]), rotateM(t, [0, 0, 1]));
    mates.push(
      { op: "set_entry", tab: assemblyTab, collection: "connectors", id: ca, value: { id: ca, instance: job.site.instance, ...onPart } },
      { op: "set_entry", tab: assemblyTab, collection: "connectors", id: cb, value: { id: cb, instance: screw, origin: [0, 0, 0], x_axis: [1, 0, 0], z_axis: [0, 0, 1] } },
    );
    const m = ctx.newId("m");
    mates.push({ op: "set_entry", tab: assemblyTab, collection: "mates", id: m, value: { id: m, name: mateName(), kind: "fastened", a: ca, b: cb, offset: [0, 0, 0], angle_offset: 0, flip: false, limits: [], suppressed: false } });
    if (s.washer) {
      // The washer is held by the part, its underside on the face the screw goes in from.
      const wr = resolveItem("iso7089", s.washer.size);
      if (wr.pick) {
        const wt = fastenerTransform(s.washer.at, s.axis);
        const wp = planAssemblyInsert({ ...ctx, doc }, assemblyTab, wr.pick, [wt]);
        ops.push(...wp.ops);
        doc = withPlanned(doc, wp.ops);
        const washer = wp.instances[0].id;
        washers.push(washer);
        counts.set(wr.pick.item.designation, (counts.get(wr.pick.item.designation) ?? 0) + 1);
        const wa = ctx.newId("c"), wb = ctx.newId("c");
        const onPartW = localFrame(job.partTransform, s.washer.at, rotateM(wt, [1, 0, 0]), rotateM(wt, [0, 0, 1]));
        const wm = ctx.newId("m");
        mates.push(
          { op: "set_entry", tab: assemblyTab, collection: "connectors", id: wa, value: { id: wa, instance: job.site.instance, ...onPartW } },
          { op: "set_entry", tab: assemblyTab, collection: "connectors", id: wb, value: { id: wb, instance: washer, origin: [0, 0, 0], x_axis: [1, 0, 0], z_axis: [0, 0, 1] } },
          { op: "set_entry", tab: assemblyTab, collection: "mates", id: wm, value: { id: wm, name: mateName(), kind: "fastened", a: wa, b: wb, offset: [0, 0, 0], angle_offset: 0, flip: false, limits: [], suppressed: false } },
        );
      }
    }
    if (opts.nuts !== false && s.into.kind === "nut" && s.nutAt) {
      const nr = resolveItem("iso4032", s.size);
      if (!nr.pick) continue;
      const nt = fastenerTransform(s.nutAt, s.axis, false);
      const np = planAssemblyInsert({ ...ctx, doc }, assemblyTab, nr.pick, [nt]);
      ops.push(...np.ops);
      doc = withPlanned(doc, np.ops);
      const nut = np.instances[0].id;
      nuts.push(nut);
      counts.set(nr.pick.item.designation, (counts.get(nr.pick.item.designation) ?? 0) + 1);
      // The nut is held by the screw, at its place along the shank.
      const ka = ctx.newId("c"), kb = ctx.newId("c");
      const onScrew = localFrame(t, s.nutAt, rotateM(nt, [1, 0, 0]), rotateM(nt, [0, 0, 1]));
      const mm = ctx.newId("m");
      mates.push(
        { op: "set_entry", tab: assemblyTab, collection: "connectors", id: ka, value: { id: ka, instance: screw, ...onScrew } },
        { op: "set_entry", tab: assemblyTab, collection: "connectors", id: kb, value: { id: kb, instance: nut, origin: [0, 0, 0], x_axis: [1, 0, 0], z_axis: [0, 0, 1] } },
        { op: "set_entry", tab: assemblyTab, collection: "mates", id: mm, value: { id: mm, name: mateName(), kind: "fastened", a: ka, b: kb, offset: [0, 0, 0], angle_offset: 0, flip: false, limits: [], suppressed: false } },
      );
    }
  }
  const summary = [...counts.entries()].map(([d, k]) => (k > 1 ? `${k}× ${d}` : d)).join(", ");
  return { ops: [...ops, ...mates], screws, nuts, washers, summary };
}
