/**
 * One-click fixes for a cut aimed at the wrong side (R5F-08, R5F-09). The
 * kernel marks such a warning with `data.suggest` ("flip", "symmetric"):
 * material on both sides of the sketch plane, or a remove that took nothing.
 * The dialog shows the fixes beside the warning; a committed feature that
 * comes back with one gets a toast with the same fix, so it is never a
 * silent "ok" (modelled on Fusion 360's flip arrow).
 */
import { useEffect, useRef } from "react";
import type { Op, ParamValue } from "../doc/types";
import { toast } from "../ui";

type Status = { status: string; message?: string; data?: unknown };
type Params = Record<string, ParamValue | undefined>;

const suggests = (st: Status | undefined): string[] => {
  const d = st?.data as { suggest?: unknown } | undefined;
  return st?.status === "warning" && Array.isArray(d?.suggest) ? (d!.suggest as unknown[]).filter((x): x is string => typeof x === "string") : [];
};

/** The fixes a status offers for these params, as labelled actions. */
export function sideFixes(st: Status | undefined, params: Params, set: (key: string, value: ParamValue) => void): { label: string; run(): void }[] {
  const out: { label: string; run(): void }[] = [];
  const s = suggests(st);
  const flip = params.flip;
  if (s.includes("flip") && (!flip || flip.t === "bool")) out.push({ label: "Flip side", run: () => set("flip", { t: "bool", v: !(flip?.t === "bool" && flip.v) }) });
  // Through all stays through all, on both sides: Symmetric would have cut it to the 10 mm depth (usability run, Ex96).
  const end = params.end?.t === "choice" ? params.end.v : null;
  if (s.includes("symmetric") && end && end !== "symmetric" && end !== "through_all_both")
    out.push({ label: "Make symmetric", run: () => set("end", { t: "choice", v: end === "through_all" ? "through_all_both" : "symmetric" }) });
  return out;
}

export function useSideWarnings(o: {
  tab: string;
  features: readonly { id: string; name: string; params: Params }[];
  status: Record<string, Status> | null;
  readOnly: boolean;
  apply(op: Op, label: string): boolean;
}) {
  const told = useRef(new Set<string>());
  const latest = useRef(o);
  latest.current = o;
  const sig = o.status ? JSON.stringify(Object.entries(o.status).filter(([, st]) => suggests(st).length).map(([id, st]) => [id, st.message])) : "";
  useEffect(() => {
    const { status, features, readOnly } = latest.current;
    if (!status || readOnly) return;
    for (const f of features) {
      const st = status[f.id];
      const key = `${f.id}:${st?.message}`;
      if (!suggests(st).length || told.current.has(key)) continue;
      told.current.add(key);
      const fixes = sideFixes(st, f.params, (k, v) => latest.current.apply({ op: "set_param", tab: latest.current.tab, feature: f.id, key: k, value: v } as Op, `${f.name}: ${k === "flip" ? "flip side" : "symmetric"}`));
      toast({ title: `${f.name} needs a look`, description: st!.message ?? "", tone: "warning", action: fixes[0] });
    }
  }, [sig]);
}
