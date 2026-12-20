/**
 * A variable's trace: where it is named (its direct uses) and everything a
 * change to it rebuilds (its reach), following Derived, instance,
 * subassembly, drawing, BOM, Manufacture and Simulation links.
 */
import type { Document } from "../types";
import { downstream, type RelEdgeKind, type RelGraph, type RelNodeKind } from "./graph";
import { variableTabs, variableUses, type VarUse } from "./vars";

export interface VariableTrace {
  name: string;
  /** The tab that owns it; none for a document variable. */
  tab?: string;
  expr: string | null;
  uses: VarUse[];
  /** Tabs whose own expressions name it (directly or through document variables). */
  direct: string[];
  /** Everything downstream of those, by node id (including `direct`). */
  reach: string[];
  /** "rebuilds 4 Components, 2 assemblies, 1 drawing". */
  summary: string;
  counts: Partial<Record<RelNodeKind, number>>;
}

const FOLLOW = new Set<RelEdgeKind>(["derived", "instance", "subassembly", "drawing", "bom", "cam", "sim", "context", "uses_this"]);
const WORDS: Partial<Record<RelNodeKind, [string, string]>> = {
  part_studio: ["Component", "Components"],
  assembly: ["assembly", "assemblies"],
  drawing: ["drawing", "drawings"],
  bom: ["bill of materials", "bills of materials"],
  cam: ["Manufacture tab", "Manufacture tabs"],
  sim: ["simulation", "simulations"],
  canvas: ["canvas", "canvases"],
  consumer: ["other document", "other documents"],
};

export function variableTrace(doc: Document, g: RelGraph, name: string, tab?: string): VariableTrace {
  const expr = tab ? ((doc.tabs[tab]?.kind as { variables?: Record<string, string> }).variables?.[name] ?? null) : (doc.variables?.[name] ?? null);
  const uses = variableUses(doc, name, tab);
  const direct = variableTabs(doc, name, tab);
  const reach = [...new Set([...direct, ...downstream(g, direct, FOLLOW)])];
  const kind = new Map(g.nodes.map((n) => [n.id, n.kind]));
  const counts: Partial<Record<RelNodeKind, number>> = {};
  for (const id of reach) {
    const k = kind.get(id);
    if (k) counts[k] = (counts[k] ?? 0) + 1;
  }
  const parts = (Object.keys(WORDS) as RelNodeKind[]).filter((k) => counts[k]).map((k) => `${counts[k]} ${counts[k] === 1 ? WORDS[k]![0] : WORDS[k]![1]}`);
  return { name, ...(tab ? { tab } : {}), expr, uses, direct, reach, counts, summary: parts.length ? `rebuilds ${parts.join(", ")}` : "used nowhere yet" };
}
