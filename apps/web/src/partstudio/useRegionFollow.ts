/**
 * Region refs kept pointing at their regions (R5F-19). A feature's profile
 * names a region by its boundary entities; documents saved before the region
 * naming was made stable (or edited so a shared piece of boundary changed
 * hands) can hold an id that no longer matches exactly. When the region is
 * plainly still there (one clear best match, ai-core's `closestRegionId`) the
 * ref is rewritten as one undoable op; when it is truly ambiguous the user is
 * told once, with a way to reselect it.
 */
import { followRegionRefs } from "@graphicad/ai-core/src/regionMatch";
import { useEffect, useRef } from "react";
import type { Op } from "../doc/types";
import { toast } from "../ui";

interface FeatureLike {
  id: string;
  name: string;
  kind: string;
  suppressed?: boolean;
  params: Record<string, { t: string; v?: unknown }>;
}

export interface RegionFollowPlan {
  ops: Op[];
  lost: { feature: FeatureLike; refs: string[] }[];
}

/** The ops that rewrite renamed region refs, and the features left with refs no region clearly matches. */
export function planRegionFollow(
  tab: string,
  features: readonly FeatureLike[],
  regionsOf: (sketch: string) => readonly string[] | null,
  /** The last rebuild's verdict on a feature; only rebuilt features are touched, never one mid-load. */
  statusOf: (feature: string) => { status: string; message?: string } | undefined = () => ({ status: "ok" }),
): RegionFollowPlan {
  const ops: Op[] = [];
  const lost: RegionFollowPlan["lost"] = [];
  for (const f of features) {
    if (f.kind === "sketch" || !statusOf(f.id)) continue;
    const gone: string[] = [];
    for (const [key, v] of Object.entries(f.params)) {
      if (v.t !== "refs" || !Array.isArray(v.v) || !(v.v as string[]).some((r) => r.startsWith("region:"))) continue;
      const r = followRegionRefs(v.v as string[], regionsOf);
      if (r.changed) ops.push({ op: "set_param", tab, feature: f.id, key, value: { t: "refs", v: r.refs } } as Op);
      gone.push(...r.lost);
    }
    // Ambiguous on this side too: say so only when the rebuild failed on it, not while a projection is pending.
    const st = statusOf(f.id);
    if (gone.length && !f.suppressed && st?.status === "error" && /region/i.test(st.message ?? "")) lost.push({ feature: f, refs: gone });
  }
  return { ops, lost };
}

export function useRegionFollow(opts: {
  tab: string;
  enabled: boolean;
  features: readonly FeatureLike[];
  regionsOf: (sketch: string) => readonly string[] | null;
  statusOf: (feature: string) => { status: string; message?: string } | undefined;
  /** A key that changes when sketches or features change. */
  signature: string;
  apply: (op: Op, label: string) => boolean;
  reselect: (featureId: string) => void;
}) {
  const told = useRef(new Set<string>());
  const latest = useRef(opts);
  latest.current = opts;
  useEffect(() => {
    const o = latest.current;
    if (!o.enabled) return;
    const plan = planRegionFollow(o.tab, o.features, o.regionsOf, o.statusOf);
    for (const op of plan.ops) o.apply(op, "Follow renamed region");
    for (const { feature, refs } of plan.lost) {
      const key = `${feature.id}:${refs.join(",")}`;
      if (told.current.has(key)) continue;
      told.current.add(key);
      toast({
        title: `${feature.name} lost ${refs.length === 1 ? "a region" : `${refs.length} regions`}`,
        description: "The sketch changed so that no region clearly matches. Reselect the region to rebuild it.",
        tone: "warning",
        action: { label: "Reselect region", run: () => latest.current.reselect(feature.id) },
      });
    }
  }, [opts.signature, opts.enabled]);
}
