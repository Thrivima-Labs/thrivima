/**
 * The Component side of in-context design (R6): the active context's ghost
 * instances, whether the snapshot is out of date, capturing ghost picks as
 * `ctx:` references, and Update context.
 */
import { useEffect, useMemo, useState } from "react";
import type { Document, Op } from "../../doc/types";
import type { ViewBody } from "../../viewport/types";
import type { RegenBody, RegenProvider } from "../regen";
import {
  captureGeom, captureInstances, ghostRef, IDENTITY, contextsOf, geomLabel, ghostBodies, instancesChanged, parseGhostRef, pointGeom, recapture, refKey, setContextOp,
  type CtxInstance, type StudioContext, type V3,
} from "./context";
import { setActiveContext, useActiveContext } from "./contextState";

const keyOf = (i: Pick<CtxInstance, "source">) => `${i.source.tab}\u0000${i.source.configuration ?? ""}`;

export interface StudioContextApi {
  /** The context being shown, if any. */
  id: string | null;
  context: StudioContext | null;
  /** Every context the Component keeps (the chip's menu lists them). */
  all: Record<string, StudioContext>;
  ghosts: ViewBody[];
  loading: boolean;
  /** The assembly moved, changed configuration or the parts changed since the capture. */
  stale: boolean;
  /** Why it is out of date: "instances" (moved or reconfigured) or "refs:<keys>" (their geometry changed). */
  staleWhy: string;
  /** Capture a ghost pick; returns the `ctx:` ref and the op that stores it, or null. */
  capture(ghostRef: string, at?: V3 | null): { ref: string; op: Op } | null;
  /** Re-capture from the assembly as it is now. */
  update(): { op: Op; moved: number; lost: number } | null;
  show(id: string | null): void;
  label(ctx: string, key: string): string | undefined;
  /** Ghost geometry a field could take, for its keyboard list: flat faces, edges, round edges. */
  candidates(select: "plane" | "path" | "sketch_points"): string[];
  /** A ghost face that a sketch can sit on. */
  isPlanarGhost(ref: string): boolean;
  /** What a ghost pick is: "NEMA 17 · face". */
  describeGhost(ref: string): string | null;
}

export function useStudioContext(doc: Document, tabId: string, regen: RegenProvider): StudioContextApi {
  const active = useActiveContext(tabId);
  const all = contextsOf(doc, tabId);
  const ctx = active ? all[active] ?? null : null;
  // Instances as the snapshot has them, and as the assembly has them now.
  const fresh = useMemo(() => (ctx ? captureInstances(doc, ctx.assembly, tabId, ctx.instance) : []), [doc, ctx, tabId]);
  const wanted = useMemo(() => {
    const m = new Map<string, CtxInstance>();
    for (const i of [...(ctx?.instances ?? []), ...fresh]) m.set(keyOf(i), i);
    return [...m.values()];
  }, [ctx, fresh]);
  // A source studio's own content decides when its geometry is fetched again.
  const sourcesKey = JSON.stringify(wanted.map((i) => [keyOf(i), doc.tabs[i.source.tab]?.kind]));
  const [loaded, setLoaded] = useState<{ key: string; bodies: Map<string, RegenBody[]> } | null>(null);
  useEffect(() => {
    if (regen.noKernel) return;
    if (!wanted.length) {
      setLoaded((cur) => (cur?.key === sourcesKey && cur.bodies.size === 0 ? cur : { key: sourcesKey, bodies: new Map() }));
      return;
    }
    let live = true;
    void Promise.all(
      wanted.map(async (i) => {
        try {
          // Translucent context around the part being edited: a draft mesh, or the finer one already held.
          const r = await regen.regen(doc, i.source.tab, null, i.source.configuration ?? null, { meshQuality: "draft" });
          return [keyOf(i), r.bodies] as const;
        } catch {
          return [keyOf(i), [] as RegenBody[]] as const;
        }
      }),
    ).then((rows) => live && setLoaded({ key: sourcesKey, bodies: new Map(rows) }));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourcesKey]);
  const bodies = loaded?.bodies;
  const partOf = (i: CtxInstance) => bodies?.get(keyOf(i))?.find((b) => b.id === i.source.part);
  const ghosts = useMemo(() => (ctx && active && bodies ? ghostBodies(active, ctx, partOf) : []), [ctx, active, bodies]); // eslint-disable-line react-hooks/exhaustive-deps
  const movedRefs = ctx && bodies ? recapture(ctx, ctx.instances, partOf).moved : [];
  const staleWhy = !ctx || !bodies ? "" : instancesChanged(ctx.instances, fresh) ? "instances" : movedRefs.length ? `refs:${movedRefs.join(",")}` : "";
  const stale = !!staleWhy;

  return {
    id: ctx ? active : null,
    context: ctx,
    all,
    ghosts,
    loading: !!ctx && wanted.length > 0 && loaded?.key !== sourcesKey && !regen.noKernel,
    stale,
    staleWhy,
    capture(ghost, at) {
      const g = parseGhostRef(ghost);
      if (!g || !ctx || !active) return null;
      const inst = ctx.instances.find((i) => i.id === g.instance);
      const body = inst ? partOf(inst) : undefined;
      if (!inst || !body) return null;
      const geom = g.ref.startsWith("vertex:") && at ? pointGeom(at) : captureGeom(body, g.ref, inst.transform);
      if (!geom) return null;
      const key = refKey(ctx, inst.id, g.ref);
      const next: StudioContext = { ...ctx, refs: { ...ctx.refs, [key]: { instance: inst.id, ref: g.ref, label: geomLabel(inst.name, geom), geom } } };
      return { ref: `ctx:${active}:${key}`, op: setContextOp(tabId, active, next) };
    },
    update() {
      if (!ctx || !active) return null;
      const r = recapture(ctx, fresh, partOf);
      return { op: setContextOp(tabId, active, r.context), moved: r.moved.length, lost: r.lost.length };
    },
    show: (id) => setActiveContext(tabId, id),
    label: (c, k) => all[c]?.refs?.[k]?.label,
    candidates(select) {
      if (!ctx) return [];
      const out: string[] = [];
      // Geometry already captured is listed as its capture, so the list shows it ticked.
      const known = (inst: string, ref: string) => {
        for (const [k, r] of Object.entries(ctx.refs ?? {})) if (r.instance === inst && r.ref === ref) return `ctx:${active}:${k}`;
        return null;
      };
      const ghostRefFor = (inst: string, ref: string) => known(inst, ref) ?? ghostRef(inst, ref);
      for (const inst of ctx.instances) {
        const b = partOf(inst);
        if (!b) continue;
        if (select === "plane") for (const f of b.faceInfo) if (f.type.startsWith("plan") && f.normal) out.push(ghostRefFor(inst.id, f.ref));
        if (select === "path") for (const e of b.edges ?? []) out.push(ghostRefFor(inst.id, e.ref));
        if (select === "sketch_points") for (const e of b.edges ?? []) if (captureGeom(b, e.ref, IDENTITY)?.type === "circle") out.push(ghostRefFor(inst.id, e.ref));
      }
      return out;
    },
    isPlanarGhost(ref) {
      const g = parseGhostRef(ref);
      const inst = g && ctx?.instances.find((i) => i.id === g.instance);
      const f = inst ? partOf(inst)?.faceInfo.find((x) => x.ref === g!.ref) : undefined;
      return !!f && f.type.startsWith("plan") && !!f.normal;
    },
    describeGhost(ref) {
      const g = parseGhostRef(ref);
      const inst = g && ctx?.instances.find((i) => i.id === g.instance);
      if (!g || !inst) return null;
      const body = partOf(inst);
      const geom = body && !g.ref.startsWith("vertex:") ? captureGeom(body, g.ref, inst.transform) : null;
      if (geom) return geomLabel(inst.name, geom);
      const noun = g.ref.startsWith("face:") ? "face" : g.ref.startsWith("edge:") ? "edge" : g.ref.startsWith("vertex:") ? "vertex" : "part";
      return `${inst.name} · ${noun}`;
    },
  };
}
