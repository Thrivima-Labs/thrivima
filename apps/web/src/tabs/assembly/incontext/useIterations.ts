/**
 * Iterations in the assembly (design in context, M1; ADR 0012): the cards for
 * the selected part, trying one on (a preview that writes nothing), keeping
 * it (one op), making a new iteration, and the fit check behind each card.
 * AssemblyStudio draws the preview by reading `tryOn` when it resolves each
 * instance's source.
 *
 * Saved versions are not cards: this document's instances follow its
 * workspace, and another document's part changes version in the Source
 * panel (useInstanceSource.tsx), which checks the switch before saving it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Document, Op } from "../../../doc/types";
import { local } from "../../../kernel/local";
import type { RegenBody } from "../../../partstudio/regen";
import { newTabId } from "../../../shell/tabs";
import { plural, toast } from "../../../ui";
import { isLinked } from "../crossDoc";
import { displayName, type Connector, type Instance, type M16, type Mate } from "../model";
import { distanceToMesh, findClashes, type PlacedMesh } from "./fit";
import { forkIteration, iterationsOf } from "./iterations";
import { withPart, type VariantPart } from "./variants";

export type CardKind = "iteration" | "configuration";

export interface FitInfo {
  clashes: number;
  /** Mates of the tried instances, and how many still sit on the part. */
  matesHeld: number;
  mates: number;
  /** Instances in a clash with the tried part, and the tried instances themselves. */
  clashing: string[];
}

export interface IterationCard {
  key: string;
  kind: CardKind;
  /** "Original", "Iteration B", "Thin". */
  label: string;
  /** Second line: the tab name, "Configuration". */
  detail?: string;
  part: VariantPart;
  current: boolean;
  /** A picture taken when it was last tried on (an object URL). */
  thumb?: string | null;
  fit?: FitInfo | "checking" | null;
  /** Why it cannot be used. */
  problem?: string | null;
  /** The Component to open, for iterations. */
  tab?: string;
}

export interface UseIterationsArgs {
  doc: Document;
  asmTab: string;
  instances: readonly Instance[];
  selected: readonly Instance[];
  readOnly: boolean;
  editReason: string | null;
  apply: (ops: Op[]) => unknown;
  /** The regenerated body for a source: undefined while it loads, null when it failed or has no such part. */
  bodyFor: (inst: Instance) => RegenBody | null | undefined;
  poseOf: (inst: Instance) => M16;
  connectors: Record<string, Connector>;
  mates: readonly Mate[];
  /** Shows a preview of these sources (or ends it with null) without writing anything. */
  setTryOn: (parts: Record<string, VariantPart> | null) => void;
  onOpenTab?: (tab: string) => void;
  /** A small picture of these instances as they are drawn now. */
  capture?: (ids: readonly string[]) => Promise<Blob | null>;
}

const keyOf = (p: VariantPart) => `${p.tab}\u0001${p.configuration ?? ""}`;
export const configsOf = (doc: Document, tab: string) => {
  const k = doc.tabs[tab]?.kind;
  return k?.type === "part_studio" ? Object.keys(k.configurations ?? {}).filter((c) => c !== "") : [];
};

/** Why `inst` has no iterations here, or null. */
export function iterationProblem(doc: Document, inst: Instance | undefined): string | null {
  if (!inst) return "Select a part first";
  if (inst.kind === "assembly") return "A sub-assembly has no iterations: edit it in its own tab";
  if (isLinked(inst.source)) return "Its part comes from another document: change its version in the Source panel";
  if (doc.tabs[inst.source.tab]?.kind.type !== "part_studio") return "Only Component parts have iterations";
  return null;
}

export function useIterations(a: UseIterationsArgs) {
  const [tried, setTried] = useState<IterationCard | null>(null);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const fits = useRef(new Map<string, FitInfo>());

  // The instances the cards act on: the selection, narrowed to those sharing the first one's Component.
  const first = a.selected.find((i) => !iterationProblem(a.doc, i)) ?? a.selected[0];
  const problem = iterationProblem(a.doc, first);
  const targets = useMemo(
    () => (first && !problem ? a.selected.filter((i) => !iterationProblem(a.doc, i) && i.source.tab === first.source.tab) : []),
    [a.selected, first, problem, a.doc],
  );
  const targetKey = targets.map((i) => i.id).join(",");

  /** What the preview overrides, instance id to source. */
  const tryOn = useMemo(() => (tried && targets.length ? Object.fromEntries(targets.map((i) => [i.id, tried.part])) : null), [tried, targetKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => a.setTryOn(tryOn), [tryOn]); // eslint-disable-line react-hooks/exhaustive-deps
  // Leaving the assembly ends any preview.
  useEffect(() => () => a.setTryOn(null), []); // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------- fit of the card being tried on
  const fitOf = (card: IterationCard): FitInfo | "checking" | null => {
    const k = `${keyOf(card.part)}|${targetKey}`;
    const known = fits.current.get(k);
    if (known) return known;
    if (tried?.key !== card.key) return null;
    const bodies = new Map<string, RegenBody>();
    const meshes: PlacedMesh[] = [];
    for (const inst of a.instances) {
      if (inst.suppressed || inst.hidden) continue;
      const view = tryOn?.[inst.id] ? withPart(inst, tryOn[inst.id]) : inst;
      const b = a.bodyFor(view);
      if (b === undefined && tryOn?.[inst.id]) return "checking";
      if (!b || b.kind === "surface") continue;
      bodies.set(inst.id, b);
      meshes.push({ id: inst.id, positions: b.positions, indices: b.indices, transform: a.poseOf(inst) });
    }
    const focus = new Set(targets.map((i) => i.id));
    const found = findClashes(meshes, focus);
    // A mate holds when its connector sits as close to the new shape as it did to the old one.
    let held = 0, total = 0;
    for (const m of a.mates) {
      if (m.suppressed) continue;
      const ends = [a.connectors[m.a], a.connectors[m.b]].filter((c): c is Connector => !!c && focus.has(c.instance));
      if (!ends.length) continue;
      total++;
      const ok = ends.every((c) => {
        const inst = targets.find((i) => i.id === c.instance);
        const before = inst && a.bodyFor(inst), after = bodies.get(c.instance);
        if (!before || !after) return true;
        return Math.abs(distanceToMesh(after.positions, after.indices, c.origin) - distanceToMesh(before.positions, before.indices, c.origin)) <= 0.05;
      });
      if (ok) held++;
    }
    const info: FitInfo = { clashes: found.length, matesHeld: held, mates: total, clashing: [...new Set(found.flatMap((c) => [c.a, c.b]))] };
    fits.current.set(k, info);
    return info;
  };

  // A picture of each card, taken the first time it is tried on and drawn.
  const triedFit = tried ? fitOf(tried) : null;
  useEffect(() => {
    if (!tried || !triedFit || triedFit === "checking" || thumbs[tried.key] || !a.capture) return;
    let alive = true;
    const capture = a.capture;
    const raf = requestAnimationFrame(() => requestAnimationFrame(() => {
      void capture(targets.map((i) => i.id)).then((blob) => {
        if (alive && blob) setThumbs((t) => ({ ...t, [tried.key]: URL.createObjectURL(blob) }));
      });
    }));
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, [tried, triedFit]); // eslint-disable-line react-hooks/exhaustive-deps
  const thumbsRef = useRef(thumbs);
  thumbsRef.current = thumbs;
  useEffect(() => () => Object.values(thumbsRef.current).forEach((u) => URL.revokeObjectURL(u)), []);
  // Fits depend on where everything is: forget them when the assembly changes.
  useEffect(() => fits.current.clear(), [a.instances, a.mates, a.connectors]);

  // ------------------------------------------------------------- cards
  const cards = useMemo((): IterationCard[] => {
    if (!first || problem) return [];
    const src = first.source;
    const out: IterationCard[] = [];
    for (const it of iterationsOf(a.doc, src.tab)) {
      const configuration = configsOf(a.doc, it.tabId).includes(src.configuration ?? "") ? src.configuration ?? null : null;
      out.push({ key: `it:${it.tabId}`, kind: "iteration", label: it.original ? "Original" : `Iteration ${it.label}`, detail: it.name, part: { tab: it.tabId, configuration }, current: src.tab === it.tabId, tab: it.tabId });
    }
    if (!out.length) out.push({ key: `it:${src.tab}`, kind: "iteration", label: "Original", detail: a.doc.tabs[src.tab]?.name, part: { tab: src.tab, configuration: src.configuration ?? null }, current: true, tab: src.tab });
    for (const c of configsOf(a.doc, src.tab).length ? [null, ...configsOf(a.doc, src.tab)] : []) {
      out.push({ key: `cfg:${c ?? ""}`, kind: "configuration", label: c ?? "Default", detail: "Configuration", part: { tab: src.tab, configuration: c }, current: (src.configuration ?? null) === c });
    }
    return out.map((c) => {
      const failed = tried?.key === c.key && a.bodyFor(withPart(first, c.part)) === null;
      return { ...c, thumb: thumbs[c.key] ?? null, fit: c.current ? null : fitOf(c), problem: failed ? "It does not rebuild: open it to see which feature fails, or pick another." : null };
    });
  }, [first, problem, a.doc, thumbs, tried, tryOn, a.instances, a.bodyFor]); // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------- actions
  const keep = (card: IterationCard) => {
    if (a.readOnly || !targets.length) return;
    const before = targets.slice();
    a.apply(before.map((i) => ({ op: "set_entry", tab: a.asmTab, collection: "instances", id: i.id, value: withPart(i, { ...card.part, suppressed: i.suppressed }) })));
    setTried(null);
    const who = before.length === 1 ? displayName(before[0].name) : `${before.length} instances`;
    toast({ title: `${who} uses ${card.label}`, description: card.detail, action: { label: "Undo", run: () => a.apply(before.map((i) => ({ op: "set_entry", tab: a.asmTab, collection: "instances", id: i.id, value: i }))) } });
  };

  const iterateReason = a.editReason ?? problem;

  /** Forks the selected part's Component and switches every instance of it in this assembly to the fork. */
  const newIteration = useCallback((): string | null => {
    if (iterateReason || !first) return null;
    const tabId = newTabId("part_studio");
    const fork = forkIteration(a.doc, first.source.tab, tabId, local.orderKeyBetween);
    if (!fork) return null;
    const users = a.instances.filter((i) => i.source.tab === first.source.tab && !iterationProblem(a.doc, i));
    const ops: Op[] = [...fork.ops, ...users.map((i): Op => ({ op: "set_entry", tab: a.asmTab, collection: "instances", id: i.id, value: withPart(i, { tab: tabId, configuration: i.source.configuration ?? null, suppressed: i.suppressed }) }))];
    a.apply(ops);
    setTried(null);
    toast({
      title: `Made iteration ${fork.label} of ${a.doc.tabs[first.source.tab]?.name ?? "the part"}`,
      description: `${plural(users.length, "instance uses", "instances use")} it now. The original is unchanged.`,
      action: a.onOpenTab ? { label: "Open", run: () => a.onOpenTab!(tabId) } : undefined,
    });
    return tabId;
  }, [iterateReason, first, a.doc, a.instances, a.asmTab, a.apply, a.onOpenTab]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!targets.length) setTried(null);
  }, [targetKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const title = !first ? "" : targets.length > 1 ? `${targets.length} instances of ${displayName(first.name)}` : displayName(first.name);
  const triedInfo = triedFit && triedFit !== "checking" ? triedFit : null;
  return { cards, tried, setTried, triedFit: triedInfo, keep, newIteration, iterateReason, problem, targets, title, first };
}
