/**
 * Shared lightweight helpers for non-Component AI agent surfaces (Drawing,
 * Manufacture/CAM, BOM). Keeps each studio surface tiny and consistent with
 * Assembly/Component undo semantics via AgentTransaction.
 */
import type { Document, Op } from "../../doc/types";
import type { RegenResult } from "../../partstudio/regen";
import type { StudioSnapshot } from "../context";
import { docFingerprint, summarizeChanges, type ChangeItem, type ChangeSummary } from "./changes";
import type { AgentHost } from "./host";

export interface CollectionTabHost {
  tabId: string;
  keyPrefix: string;
  tabName(): string;
  doc(): Document;
  apply(op: Op, label?: string): boolean;
  readOnlyReason(): string | null;
  kernelReason?(): string | null;
  regenTab?(tab: string, configuration: string | null): Promise<RegenResult>;
  drawingViews?(drawing: unknown, sheet: string | null, sources: unknown[]): Promise<Record<string, unknown>>;
  dfm?(req: Record<string, unknown>): Promise<Record<string, unknown>>;
  genServer?(): { docId: string; branch: string } | null;
  selection?(): string[];
  nextId(): string;
}

/** Stable content fingerprint of a collection-based tab (for Undo validity on change cards). */
export function tabFingerprint(doc: Document, tabId: string): string {
  const tab = doc.tabs[tabId];
  const collections = (tab?.kind as { collections?: unknown } | undefined)?.collections ?? null;
  return JSON.stringify(collections);
}

/** Build a minimal AgentHost backed by a non-Component tab so AgentTransaction + docTools work directly. */
export function collectionTxHost(h: CollectionTabHost): AgentHost {
  return {
    apply: (op, label) => h.apply(op, label),
    waitIdle: async () => {},
    snapshot: (): StudioSnapshot => ({
      tabId: h.tabId,
      tabName: h.tabName(),
      units: h.doc().units ?? "mm",
      features: [],
      ps: { variables: {}, features: {} } as unknown as StudioSnapshot["ps"],
      result: null,
      selection: h.selection?.() ?? [],
      names: {} as StudioSnapshot["names"],
    }),
    nextId: () => h.nextId(),
    nextName: (label) => label,
    orderAfter: () => "",
    orderKeys: () => [],
    readOnly: !!h.readOnlyReason(),
    doc: () => h.doc(),
    regenTab: h.regenTab ? (tab, configuration) => h.regenTab!(tab, configuration) : undefined,
    drawingViews: h.drawingViews ? (d, s, src) => h.drawingViews!(d, s, src) : undefined,
    dfm: h.dfm ? (req) => h.dfm!(req) : undefined,
    genServer: h.genServer ? () => h.genServer!() : undefined,
    kernelReason: () => h.kernelReason?.() ?? null,
    readOnlyReason: () => h.readOnlyReason(),
    conversationKey: () => `${h.keyPrefix}:${h.doc().id}:${h.tabId}`,
  };
}

/** Human-readable change card summary for a collection-based tab. */
export function summarizeCollectionChanges(
  ops: readonly Op[],
  before: Document,
  after: Document,
  tabId: string,
  nouns: Record<string, [string, string]>,
): ChangeSummary {
  const flat = ops.flatMap((o): Op[] => (o.op === "batch" ? o.ops : [o]));
  const items: ChangeItem[] = [];
  const tally = new Map<string, { verb: string; coll: string; names: string[] }>();
  const oldColls = ((before.tabs[tabId]?.kind as { collections?: Record<string, Record<string, Record<string, unknown>>> } | undefined)?.collections) ?? {};
  for (const op of flat) {
    if (op.op !== "set_entry" || op.tab !== tabId) continue;
    const prev = oldColls[op.collection]?.[op.id];
    const next = op.value as Record<string, unknown> | null;
    const verb = next == null ? "deleted" : prev == null ? "added" : "changed";
    const [one] = nouns[op.collection] ?? [op.collection.replace(/s$/, ""), op.collection];
    const name = String(next?.name ?? prev?.name ?? op.id);
    items.push({ id: op.id, verb, name, kind: one });
    const k = `${verb}:${op.collection}`;
    const entry = tally.get(k) ?? { verb, coll: op.collection, names: [] };
    entry.names.push(name);
    tally.set(k, entry);
  }
  if (!items.length) return { ...summarizeChanges(ops as Op[], before, after, tabId), fingerprint: tabFingerprint(after, tabId), docFingerprint: docFingerprint(after) };
  const phrases = [...tally.values()].map(({ verb, coll, names }) => {
    const [one, many] = nouns[coll] ?? [coll.replace(/s$/, ""), coll];
    return names.length > 1 ? `${verb} ${names.length} ${many}` : `${verb} ${one} ${names[0]}`;
  });
  return { title: `Assistant: ${phrases.join(", ")}`, items, featureIds: [], fingerprint: tabFingerprint(after, tabId), docFingerprint: docFingerprint(after) };
}
